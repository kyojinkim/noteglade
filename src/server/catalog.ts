import { active, check, field, id, problem, record, refusing, type Client, type Listing } from './client';

export interface Vault { id: string; name: string; org?: string }
export interface Entry {
  kind: 'note' | 'file' | 'folder'; id: string; path: string; name: string;
  title?: string; updatedAt?: number;
}
export interface Catalog { vault: Vault; entries: Entry[]; home?: Entry }

// The IDs of the documents that the caller knows. One of them that is not in a list is taken for removed.
type Known = () => Iterable<string> | Promise<Iterable<string>>;

// A list in several pages is no snapshot: a document that moves between two requests can be in none of them.
// So when it lacks a known document, a second reading decides. A document is gone when two readings in a row
// lack it: what only the first one held gets a third reading, and that is the last one.
export async function listing(client: Client, name: Listing, vault: string | undefined, signal: AbortSignal, known?: Known) {
  const first = await read(client, name, vault, signal);
  if (!first.paged || !known) return first.rows;
  // Without the known documents, for example on a phone that cannot read its storage, ask again.
  const expected = await Promise.resolve().then(known).catch(() => undefined);
  if (expected && [...expected].every(id => first.ids.has(id))) return first.rows;
  const again = await read(client, name, vault, signal);
  // One answer holds the whole list, so what it lacks is gone.
  if (!again.paged) return again.rows;
  const within = (earlier: typeof first, later: typeof first) =>
    [...later.rows, ...earlier.rows.filter(row => !later.ids.has(row.id as string))];
  if (first.rows.every(row => again.ids.has(row.id as string))) return again.rows;
  const last = await read(client, name, vault, signal);
  return last.paged ? within(again, last) : last.rows;
}

async function read(client: Client, name: Listing, vault: string | undefined, signal: AbortSignal) {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>(), ids = new Set<string>();
  let after: string | undefined;
  for (let i = 0; i < 1000; i++) {
    active(signal);
    const page = await client.list(name, vault, after, signal);
    const items = page[name];
    check(Array.isArray(items));
    for (const item of items) {
      const row = record(item);
      const scope = row.vaultId ?? row.vault_id;
      check(!vault || scope == null || scope === vault);
      // A list that changed while it was read can name an item twice, and lack another one.
      const key = id(row.id);
      check(!ids.has(key));
      ids.add(key);
      rows.push(row);
    }
    if (page.nextAfter == null) return { rows, ids, paged: i > 0 };
    after = field(page.nextAfter);
    check(!seen.has(after));
    seen.add(after);
  }
  throw new Error('Too many pages');
}

export async function vaults(client: Client, signal: AbortSignal): Promise<Vault[]> {
  return (await listing(client, 'vaults', undefined, signal)).map(row => {
    const org = row.organizationId ?? row.organization_id;
    return { id: id(row.id), name: field(row.name), org: org == null ? undefined : id(org) };
  });
}

export function vaultPath(value: unknown) {
  const path = field(value);
  check(!path.includes('\\') && path.split('/').every(p => p && p !== '.' && p !== '..'));
  return path;
}

export function parent(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

export function entryTime(row: Record<string, unknown>) {
  // Older registries and binary files have only a creation date.
  const stamp = row.last_edited_at ?? row.lastEditedAt ?? row.updated_at ?? row.updatedAt ?? row.created_at ?? row.createdAt;
  const time = typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN;
  return Number.isFinite(time) ? time : undefined;
}

export function entry(kind: Entry['kind'], row: Record<string, unknown>): Entry {
  const path = vaultPath(kind === 'note' ? row.relPath ?? row.rel_path : row.path);
  const entry: Entry = { kind, id: id(row.id), path, name: path.slice(path.lastIndexOf('/') + 1) };
  if (kind === 'note' && typeof row.title === 'string' && row.title.trim()) entry.title = row.title.trim();
  const time = entryTime(row);
  if (time !== undefined) entry.updatedAt = time;
  return entry;
}

// Keep the identity of every entry that did not change, so that an open
// document notices only its own updates.
export function mergeCatalog(old: Catalog, next: Catalog): Catalog {
  const known = new Map(old.entries.map(item => [item.kind + ':' + item.id, item]));
  const entries = next.entries.map(item => {
    const same = known.get(item.kind + ':' + item.id);
    return same && same.path === item.path && same.title === item.title && same.updatedAt === item.updatedAt ? same : item;
  });
  const home = next.home && entries[next.entries.indexOf(next.home)];
  if (home === old.home && entries.length === old.entries.length && entries.every((item, i) => item === old.entries[i])) return old;
  return { ...next, entries, home };
}

// One list can fail while another still brings the refusal of the vault. The refusal counts.
async function together<T extends unknown[]>(...lists: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  try { return await Promise.all(lists); }
  catch (error) {
    const decides = (failure: unknown) => refusing(problem(failure)) || problem(failure).kind === 'session';
    if (decides(error)) throw error;
    throw await new Promise(resolve => {
      for (const list of lists) list.catch(failure => { if (decides(failure)) resolve(failure); });
      void Promise.allSettled(lists).then(() => resolve(error));
    });
  }
}

// Each complete list says which documents this reader may see, also when another list fails.
type Listed = (kind: Entry['kind'], entries: Entry[]) => Promise<void>;

export async function catalog(client: Client, vault: Vault, signal: AbortSignal, listed?: Listed,
  known?: (kind: Entry['kind']) => ReturnType<Known>): Promise<Catalog & { homeKnown: boolean }> {
  async function list(kind: Entry['kind'], name: Listing) {
    const entries = (await listing(client, name, vault.id, signal, known && (() => known(kind)))).map(row => entry(kind, row));
    await listed?.(kind, entries);
    return entries;
  }
  const [folders, notes, files, home] = await together(
    list('folder', 'folders'),
    list('note', 'notes'),
    list('file', 'files'),
    // Without an answer of Baalda the Home is not known. A proxy that answers in its place says nothing about it.
    vault.org ? client.home(vault.org, signal).then(id => ({ id }), error => {
      const reason = problem(error);
      if (!['missing', 'denied'].includes(reason.kind)) throw error;
      return reason.foreign ? undefined : { id: undefined };
    }) : Promise.resolve(undefined),
  );
  const entries = [...folders, ...notes, ...files];
  return { vault, entries, home: entries.find(e => e.kind === 'note' && e.id === home?.id), homeKnown: !!home };
}
