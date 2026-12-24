import type { Entry } from '../server/catalog';
import { active, check, closing, refusing, type ReaderError } from '../server/client';
import {
  clearVault, markAccountPending, markPending, revokeAsset, savedItems, setPending,
  type Account, type SavedItem, type Scope, type StoredAsset,
} from './library';

// One controller owns the reads, UI and writes for a single vault check.
// Record a denial before enqueueing cleanup on ReaderIO's serial storage queue.
// An older download may still finish, but cannot enqueue a new write after it.
type Refused = (ids: ReadonlySet<string>) => void;
interface Holds {
  revision: number;
  resources: Map<string, { since: number; blocked: boolean }>;
  clearing?: Promise<void>;
  watchers: Set<Refused>;
}
const holds = new WeakMap<AbortSignal, Holds>();
const key = (item: Pick<Entry, 'kind' | 'id'>) => item.kind + ':' + item.id;

function holdsFor(signal: AbortSignal) {
  active(signal);
  let state = holds.get(signal);
  if (!state) {
    state = { revision: 0, resources: new Map(), watchers: new Set() };
    holds.set(signal, state);
  }
  return state;
}

function block(held: Holds, ids: ReadonlySet<string>) {
  const since = ++held.revision;
  for (const id of ids) held.resources.set(id, { since, blocked: true });
  for (const watcher of held.watchers) watcher(ids);
}

// Tells an open document or a preview about a refusal that another request brought.
// Each ID is the key of an entry, or "blob:" and the ID of an attachment.
export function watchHolds(signal: AbortSignal | undefined, watcher: Refused) {
  if (!signal || signal.aborted) return () => {};
  const { watchers } = holdsFor(signal);
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

// A version of a file. A note keeps the ones it shows, and the refusal of the file counts for them too.
type Version = Pick<StoredAsset, 'blob' | 'file'>;
export const versionKeys = ({ blob, file }: Version) => ['blob:' + blob, ...file ? ['file:' + file] : []];

// The version may only become known after fetching the manifest. Compare
// each resource with the start of the request, even after a later retry
// restores access. An unrelated hold never invalidates this request.
// A hold was already carried out for exactly what the server refused. So a request that ends here is no
// refusal of its own: it must not block or delete anything more.
export function beginEntryCheck(signal: AbortSignal | undefined, entry?: Entry) {
  const start = (signal && holds.get(signal)?.revision) ?? 0;
  function valid(version?: Version, authorize = false) {
    if (!signal) return true;
    const held = holds.get(signal);
    if (signal.aborted || held?.clearing) return false;
    if (!held) return true;
    const found = [...entry ? [key(entry)] : [], ...version ? versionKeys(version) : []].flatMap(id => held.resources.get(id) ?? []);
    if (found.some(item => item.since > start)) return false;
    if (authorize) for (const item of found) item.blocked = false;
    return !found.some(item => item.blocked);
  }
  return {
    available: (version?: Version) => valid(version),
    authorize(version?: Version) {
      if (signal) active(signal);
      check(valid(version, true), 'pending');
    },
    require(version?: Version) {
      if (signal) active(signal);
      check(valid(version), 'pending');
    },
  };
}

// An answer about many documents can be older than the refusal of one of them.
export function refusedSince(signal: AbortSignal | undefined) {
  const held = signal && !signal.aborted ? holdsFor(signal) : undefined, start = held?.revision ?? 0;
  return (entry: Entry) => (held?.resources.get(key(entry))?.since ?? 0) > start;
}

// The vaults on the screen, with the check that each one belongs to. Any request can bring the refusal of
// one, also a request that belongs to another vault. Their own requests end first, or a late answer would
// bring a suspended copy back.
type Closed = (message?: string) => void;
// `listed` gives the documents on the screen. Most of them have no copy on this phone.
interface Opened { scope: Scope; signal: AbortSignal; closed: Closed; listed: () => readonly Entry[] }
const opened = new Set<Opened>();

export function watchVault(scope: Scope, signal: AbortSignal, closed: Closed, listed: Opened['listed'] = () => []) {
  const item = { scope, signal, closed, listed };
  opened.add(item);
  return () => { opened.delete(item); };
}

// Gives the vaults that were on the screen.
export function closeVaults({ base, account }: Account, refused: (vault: string) => boolean, message?: string) {
  const found = [...opened].filter(({ scope }) => scope.base === base && scope.account === account && refused(scope.vault));
  for (const { closed } of found) closed(message);
  return found.map(({ scope }) => scope.vault);
}

export function suspendAccount(account: Account, message?: string) {
  closeVaults(account, () => true, message);
  return markAccountPending(account);
}

// The server refuses the whole vault. Its copies wait until the server gives them again.
export function suspendVault(scope: Scope, message: string) {
  const cleanup = markPending(scope);
  // Last, because this can also abort the signal of the request that brought the refusal.
  closeVaults(scope, id => id === scope.vault, message);
  return cleanup;
}

const openedAt = ({ base, account, vault }: Scope) =>
  [...opened].filter(({ scope }) => scope.base === base && scope.account === account && scope.vault === vault);

// A refusal counts for the whole vault. A list that is loaded to reconnect can bring it while the saved
// copies are still on the screen under a check of their own.
function hold(scope: Scope, ids: string[], signal: AbortSignal) {
  if (!ids.length) return;
  for (const item of new Set([signal, ...openedAt(scope).map(item => item.signal)])) {
    if (!item.aborted) block(holdsFor(item), new Set(ids));
  }
}

export function denyVault(scope: Scope, signal: AbortSignal) {
  const held = holdsFor(signal);
  return held.clearing ??= Promise.resolve(clearVault(scope));
}

export function denyAsset(scope: Scope, blob: string, signal: AbortSignal) {
  active(signal);
  hold(scope, ['blob:' + blob], signal);
  return revokeAsset(scope, blob);
}

export function holdNotes(scope: Scope, ids: string[], signal: AbortSignal) {
  active(signal);
  hold(scope, ids.map(id => 'note:' + id), signal);
  return setPending(scope, 'note', ids);
}

export async function holdAccess(scope: Scope, entry: Entry, error: ReaderError, signal: AbortSignal) {
  if (error.confirmed) return denyVault(scope, signal);
  if (closing(error)) return suspendVault(scope, error.message);
  if (error.revokedBlob) return denyAsset(scope, error.revokedBlob, signal);
  if (!refusing(error)) return;
  active(signal);
  hold(scope, [key(entry)], signal);
  await setPending(scope, entry.kind, [entry.id]);
}

// The documents that these copies hold. A file can be on this phone only as a part of a note.
export const heldBy = (items: readonly SavedItem[]) => items.flatMap(({ entry, assets }) => [entry,
  ...assets.flatMap(({ file, path }): Entry[] => file ? [{ kind: 'file', id: file, path, name: path }] : [])]);

// Only those that can be read. The others are hidden already.
export const shownBy = (items: readonly SavedItem[]) => heldBy(items.filter(item => !item.pending)
  .map(item => ({ ...item, assets: item.assets.filter(asset => !asset.pending) })));

// The documents of one kind that this phone shows or keeps readable.
export async function knownDocuments(scope: Scope, kind: Entry['kind']) {
  const entries = [...openedAt(scope).flatMap(item => item.listed()), ...shownBy(await savedItems(scope))];
  return entries.filter(entry => entry.kind === kind).map(entry => entry.id);
}

// A new list of documents can lack one that is open or saved. An open one closes. A copy stays hidden without
// losing bytes until the server gives the document again. One that only moved is no refusal, so its copy stays
// readable until the check. What the server said counts even when nobody waits for the list any more.
export async function reconcileSaved(scope: Scope, kind: Entry['kind'], listed: readonly Pick<Entry, 'kind' | 'id'>[], signal: AbortSignal) {
  const live = new Set(listed.map(key)), missing = new Map<string, Entry>();
  function miss(entries: readonly Entry[]) {
    const found = entries.filter(entry => entry.kind === kind && !live.has(key(entry)) && !missing.has(key(entry)));
    for (const entry of found) missing.set(key(entry), entry);
    hold(scope, found.map(key), signal);
  }
  // What is on the screen does not wait for the storage, which can fail.
  miss(openedAt(scope).flatMap(item => item.listed()));
  let failure: unknown;
  const items = await savedItems(scope).catch(error => { failure = error; return []; });
  miss(heldBy(items));
  // For every one of them, because a request that began before the hold can have stored it again as readable.
  if (missing.size) await setPending(scope, kind, [...missing.values()].map(entry => entry.id));
  if (failure) throw failure;
}
