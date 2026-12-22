import { active, check, field, id, problem, record, type Client, type Listing } from './client';

export interface Vault { id: string; name: string; org?: string }
export interface Entry {
  kind: 'note' | 'file' | 'folder'; id: string; path: string; name: string;
  title?: string; updatedAt?: number;
}
export interface Catalog { vault: Vault; entries: Entry[]; home?: Entry }

export async function listing(client: Client, name: Listing, vault: string | undefined, signal: AbortSignal) {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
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
      rows.push(row);
    }
    if (page.nextAfter == null) return rows;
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

function entry(kind: Entry['kind'], row: Record<string, unknown>): Entry {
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

export async function catalog(client: Client, vault: Vault, signal: AbortSignal): Promise<Catalog> {
  const [folders, notes, files, home] = await Promise.all([
    listing(client, 'folders', vault.id, signal),
    listing(client, 'notes', vault.id, signal),
    listing(client, 'files', vault.id, signal),
    vault.org ? client.home(vault.org, signal).catch(error => {
      if (['missing', 'denied'].includes(problem(error).kind)) return undefined;
      throw error;
    }) : undefined,
  ]);
  const entries = [
    ...folders.map(row => entry('folder', row)),
    ...notes.map(row => entry('note', row)),
    ...files.map(row => entry('file', row)),
  ];
  const keys = new Set(entries.map(row => row.kind + ':' + row.id));
  check(keys.size === entries.length);
  return { vault, entries, home: entries.find(e => e.kind === 'note' && e.id === home) };
}
