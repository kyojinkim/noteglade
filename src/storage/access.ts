import type { Catalog, Entry } from '../server/catalog';
import { active, check, type ReaderError } from '../server/client';
import {
  clearVault, revokeAsset, setNotesPending, setPending, type SavedItem, type Scope,
} from './library';

// One controller owns the reads, UI and writes for a single vault check.
// Record a denial before enqueueing cleanup on ReaderIO's serial storage queue.
// An older download may still finish, but cannot enqueue a new write after it.
interface Holds {
  revision: number;
  resources: Map<string, { since: number; blocked: boolean }>;
  clearing?: Promise<void>;
}
const holds = new WeakMap<AbortSignal, Holds>();
const key = (item: Entry) => item.kind + ':' + item.id;

function holdsFor(signal: AbortSignal) {
  active(signal);
  let state = holds.get(signal);
  if (!state) {
    state = { revision: 0, resources: new Map() };
    holds.set(signal, state);
  }
  return state;
}

function block(held: Holds, id: string) {
  held.resources.set(id, { since: ++held.revision, blocked: true });
}

// The blob ID may only become known after fetching the manifest. Compare
// each resource with the start of the request, even after a later retry
// restores access. An unrelated hold never invalidates this request.
export function beginEntryCheck(signal: AbortSignal | undefined, entry?: Entry) {
  const start = (signal && holds.get(signal)?.revision) ?? 0;
  function valid(blob?: string, authorize = false) {
    if (!signal) return true;
    const held = holds.get(signal);
    if (signal.aborted || held?.clearing) return false;
    if (!held) return true;
    const item = entry && held.resources.get(key(entry));
    const asset = blob ? held.resources.get('blob:' + blob) : undefined;
    if ((item && item.since > start) || (asset && asset.since > start)) return false;
    if (authorize) {
      if (item) item.blocked = false;
      if (asset) asset.blocked = false;
    }
    return !item?.blocked && !asset?.blocked;
  }
  return {
    available: (blob?: string) => valid(blob),
    authorize(blob?: string) {
      if (signal) active(signal);
      check(valid(blob, true), 'pending');
    },
    require(blob?: string) {
      if (signal) active(signal);
      check(valid(blob), 'denied');
    },
  };
}

export function denyVault(scope: Scope, signal: AbortSignal) {
  const held = holdsFor(signal);
  return held.clearing ??= Promise.resolve(clearVault(scope));
}

export function denyAsset(scope: Scope, blob: string, signal: AbortSignal) {
  block(holdsFor(signal), 'blob:' + blob);
  return revokeAsset(scope, blob);
}

export function holdNotes(scope: Scope, ids: string[], signal: AbortSignal) {
  const held = holdsFor(signal);
  for (const id of ids) block(held, 'note:' + id);
  return setNotesPending(scope, ids);
}

export async function holdAccess(scope: Scope, entry: Entry, error: ReaderError, signal: AbortSignal) {
  if (error.confirmed) return denyVault(scope, signal);
  if (error.revokedBlob) return denyAsset(scope, error.revokedBlob, signal);
  const held = holdsFor(signal);
  if (['denied', 'missing', 'deviceKey', 'version'].includes(error.kind)) {
    block(held, key(entry));
  }
  await setPending(scope, entry);
}

// Returning to a vault may produce a new catalog without a reconnect event.
// Suspend outdated bindings before showing Saved. A move can be revalidated
// against the new path, while an absent ID stays hidden without losing bytes.
export async function reconcileSaved(scope: Scope, data: Catalog, items: SavedItem[], signal: AbortSignal) {
  active(signal);
  if (items.every(item => item.pending)) return items;
  const live = new Map(data.entries.map(entry => [key(entry), entry]));
  const notes: string[] = [];
  const files: Entry[] = [];
  const next = items.map(item => {
    if (item.pending) return item;
    const entry = item.entry;
    const current = live.get(key(entry));
    if (current?.path === entry.path && current.updatedAt === entry.updatedAt) return item;
    if (entry.kind === 'note') notes.push(entry.id);
    else files.push(entry);
    return { ...item, pending: true };
  });
  await Promise.all([
    ...(notes.length ? [setNotesPending(scope, notes)] : []),
    ...files.map(entry => setPending(scope, entry)),
  ]);
  active(signal);
  return next;
}
