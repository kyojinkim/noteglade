import { readNote, readSelection } from '../reader/documents';
import { entry as listedEntry, listing, parent, type Catalog, type Entry } from '../server/catalog';
import { active, check, field, id, PAGE_LIMIT, ReaderError, record, SELECTION_LIMIT, type Client } from '../server/client';
import { filterProperties, METADATA_LIMIT, properties, type Metadata, type PropertyFilter } from './properties';

export class Unsupported extends Error {}
// Keep the affected identities on the host. The page receives only a generic
// failure, and an omitted note is held for revalidation, never erased.
export class AccessChanged extends ReaderError {
  constructor(readonly entries: Entry[]) { super('denied'); }
}
// The server answers and does not give the notes that were asked for.
const withheld = (error: unknown) => error instanceof ReaderError && !error.confirmed && !error.foreign &&
  (error.kind === 'denied' || error.kind === 'missing');
const excluded = new Set(['node_modules', 'dist', 'build', 'target', 'vendor', '__pycache__', 'venv']);

function visiblePath(path: string) {
  return path.length <= 4096 && !/[\\:\x00-\x1f\x7f]/.test(path) &&
    path.split('/').every(part => part && !part.startsWith('.') && !excluded.has(part));
}

function visible(path: string) {
  return visiblePath(path) && /\.(md|markdown|mdx|txt|html|htm|canvas|url|webloc)$/i.test(path);
}

const fold = (path: string) => path.normalize().replace(/[A-Z]/g, c => c.toLowerCase());
const changed = 'The vault listing changed. Refresh before using dashboard results.';

interface FolderQuery {
  kind: 'notes.list'; folder: string; property: PropertyFilter; count: number;
}

function folderQuery(params: unknown, pagePath: string): FolderQuery {
  const input = record(params ?? {});
  const { folder, property, limit = 50, sort = 'path' } = input;
  const base = fold(parent(pagePath));
  const path = typeof folder === 'string' ? fold(folder.replace(/\/+$/, '')) : '';
  if (!base || !visiblePath(path) || !(path === base || path.startsWith(base + '/')) ||
      !property || sort !== 'path' || Object.keys(input).some(k => !['folder', 'property', 'limit', 'sort'].includes(k))) {
    throw new Unsupported('Use a property filter in this dashboard’s folder or a subfolder.');
  }
  const filter = record(property);
  const key = field(filter.key), value = filter.value;
  check(Object.keys(filter).length === 2 && new TextEncoder().encode(key).length <= 256);
  check(value === null || typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)));
  check(typeof limit === 'number' && Number.isFinite(limit) && limit >= 0);
  return { kind: 'notes.list', folder: path, property: { key, value }, count: Math.min(200, Math.floor(limit)) };
}

type Request =
  | { kind: 'notes.read' | 'app.open' | 'notes.backlinks'; byPath: boolean; value: string }
  | { kind: 'notes.search'; query: string; count: number }
  | FolderQuery
  | { kind: 'graph.edges' };

export function query(method: string, params: unknown, pagePath: string): Request {
  switch (method) {
    case 'notes.read':
    case 'app.open':
    case 'notes.backlinks': {
      const key = typeof params === 'string' ? { path: params } : record(params);
      check(Object.keys(key).length === 1);
      const byPath = Object.hasOwn(key, 'path');
      const value = byPath ? field(key.path) : id(key.docId);
      check(!byPath || visible(value));
      // Don't disclose whether the requested path exists before consent.
      return { kind: method, byPath, value };
    }
    case 'notes.search': {
      const { q, limit = 50 } = record(params);
      const text = field(q);
      check(text.length <= 1000 && typeof limit === 'number' && Number.isFinite(limit) && limit >= 0);
      check(Object.keys(record(params)).every(k => k === 'q' || k === 'limit'));
      return { kind: method, query: text, count: Math.min(200, Math.floor(limit)) };
    }
    case 'graph.edges':
      check(params == null || !Object.keys(record(params)).length);
      return { kind: method };
    case 'tags.list':
      throw new Unsupported('Vault-wide tag counts aren’t available on mobile yet.');
    case 'properties.keys':
    case 'properties.values':
      throw new Unsupported('Vault-wide properties aren’t available on mobile yet.');
    case 'vault.stats':
      throw new Unsupported('Vault totals aren’t available on mobile yet.');
    case 'notes.list':
      return folderQuery(params, pagePath);
    case 'notes.meta':
      throw new Unsupported('This server does not provide complete note metadata.');
    default:
      throw new ReaderError('invalid');
  }
}

type Row = Record<string, unknown>;
type Access = Map<string, Entry & { registryTime?: string }>;
interface Projection { metadata: Metadata; updateBytes: number; size: number }
// Moved: the reader may still see these notes, but not where this page knows them.
interface Listing { allowed: Access; moved: ReadonlySet<string>; unknownPaths: string[] }
const searchUnavailable = 'This server can’t provide complete dashboard search results.';

function folderSelection({ allowed, unknownPaths }: Listing, folder: string) {
  const inside = (path: string) => /\.(md|markdown|mdx)$/i.test(path) && fold(path).startsWith(folder + '/');
  if (unknownPaths.some(inside)) throw new Unsupported(changed);
  const items = [...allowed.values()].filter(item => inside(item.path));
  if (items.length > SELECTION_LIMIT) throw new Unsupported('Choose a smaller folder with at most 100 Markdown notes.');
  if (items.some(item => item.updatedAt === undefined)) {
    throw new Unsupported('The server did not provide modification times for this folder.');
  }
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  items.sort((a, b) => compare(fold(a.path), fold(b.path)) || compare(a.id, b.id));
  // Registry updates can precede the editor attribution timestamp.
  const keys = items.map(item => JSON.stringify([item.id, item.path, item.updatedAt, item.registryTime]));
  return { items, keys, version: keys.join('\n') };
}

function searchResults(hits: Row[], allowed: Access, count: number) {
  const rows = [];
  for (const hit of hits) {
    if (rows.length === count) break;
    if (hit.kind === 'file') continue;
    if (hit.kind !== 'note' || typeof hit.docId !== 'string') throw new Unsupported(searchUnavailable);
    const note = allowed.get(hit.docId);
    if (!note) continue;
    // Current servers may rank hits without returning the desktop snippets.
    // A missing snippet cannot be reconstructed without downloading bodies.
    if (hit.relPath !== note.path || typeof hit.title !== 'string' || typeof hit.snippet !== 'string') {
      throw new Unsupported(searchUnavailable);
    }
    rows.push({ id: note.id, path: note.path, title: hit.title, snippet: hit.snippet, kind: 'note', ext: null });
  }
  if (hits.length >= 100 && rows.length < count) throw new Unsupported(searchUnavailable);
  return rows;
}

function graphResults(links: Row[], allowed: Access, backlinks?: Entry) {
  const results = [];
  for (const link of links) {
    if (link.toDocId === null) continue;
    const source = allowed.get(id(link.fromDoc)), target = allowed.get(id(link.toDocId));
    if (!source || !target) continue;
    if (!backlinks) results.push({ source: source.id, target: target.id });
    else if (target.id === backlinks.id) {
      check(typeof link.toTitle === 'string');
      results.push({ id: source.id, path: source.path, title: source.title ?? source.name, linkText: link.toTitle });
    }
  }
  return results;
}

// No cached note body or offline index is an authority for a dashboard.
export class Queries {
  private pending?: { promise: Promise<Listing>; controller: AbortController; users: number; started: boolean };
  private readonly tracked = new Set<string>();
  private readonly notes = new Map<string, Entry>();
  // Every note that the vault listed when this page opened.
  private readonly known: string[];
  private folder?: { version: string; load: Promise<Projection[]> };
  private verified = new Map<string, Projection>();

  constructor(private client: Client, private data: Catalog, private page: Entry,
    private scope: AbortSignal, private open: (path: string) => void,
    private listed?: (notes: string[]) => void) {
    scope.addEventListener('abort', () => this.clearFolder(), { once: true });
    this.known = data.entries.filter(note => note.kind === 'note').map(note => note.id);
    for (const note of data.entries) {
      if (note.kind === 'note' && visible(note.path)) this.notes.set(note.id, note);
    }
  }

  private async permissions(signal: AbortSignal) {
    const rows = (await listing(this.client, 'notes', this.data.vault.id, signal, () => this.known)).map(row => ({ row, listed: listedEntry('note', row) }));
    active(signal);
    active(this.scope);
    // The page only asks about its own notes, but the list also says which others are gone.
    this.listed?.(rows.map(({ listed }) => listed.id));
    const allowed: Access = new Map();
    const unknownPaths = [], moved = new Set<string>(), current = new Map(rows.map(({ listed }) => [listed.id, listed]));
    for (const { row, listed: { id, path, title, updatedAt } } of rows) {
      const note = this.notes.get(id);
      if (note && note.path !== path) moved.add(note.id);
      if (!visible(path)) continue;
      if (!note || note.path !== path) {
        unknownPaths.push(path);
        continue;
      }
      const registryTime = row.updated_at ?? row.updatedAt ?? row.last_edited_at ?? row.lastEditedAt;
      allowed.set(note.id, { ...note, title: title ?? note.title, updatedAt,
        registryTime: typeof registryTime === 'string' && Number.isFinite(Date.parse(registryTime)) ? registryTime : undefined });
    }
    // Track in-flight reads too. One shared listing can invalidate multiple
    // requests and the first rejection closes the whole dashboard.
    // The page itself can be in a folder that its queries leave out.
    const known = [this.page, ...[...this.tracked].filter(key => key !== this.page.id).map(key => this.notes.get(key)!)];
    const lost = known.filter(note => !current.has(note.id));
    if (lost.length) throw new AccessChanged(lost);
    // A new path or version ends consent for this page without revoking a saved copy.
    check(known.every(note => current.get(note.id)?.path === note.path), 'denied');
    check(this.page.updatedAt === undefined || current.get(this.page.id)?.updatedAt === this.page.updatedAt, 'denied');
    return { allowed, moved, unknownPaths };
  }

  private async readable(signal: AbortSignal, verify = false) {
    active(signal);
    // A delayed response cannot be verified by a listing that started before
    // the data arrived. Checks arriving together may still use one request.
    if (!this.pending || this.pending.controller.signal.aborted || (verify && this.pending.started)) {
      const controller = new AbortController();
      const promise = Promise.resolve().then(() => {
        if (this.pending?.controller === controller) this.pending.started = true;
        return this.permissions(controller.signal);
      }).finally(() => {
        if (this.pending?.controller === controller) this.pending = undefined;
      });
      this.pending = { controller, promise, users: 0, started: false };
    }
    const batch = this.pending;
    batch.users++;
    const release = () => { if (--batch.users === 0) batch.controller.abort(); };
    signal.addEventListener('abort', release);
    try {
      const result = await batch.promise;
      active(signal);
      return result;
    } finally {
      signal.removeEventListener('abort', release);
    }
  }

  // Whether the page got something from one of these documents. It can still hold it.
  uses(ids: ReadonlySet<string>) {
    return [...this.tracked].some(id => ids.has('note:' + id));
  }

  private clearFolder() {
    this.folder = undefined;
    this.verified = new Map();
  }

  private async projectFolder(items: Entry[], keys: string[], signal: AbortSignal) {
    const cached = keys.map(key => this.verified.get(key));
    const missing = items.filter((_, index) => !cached[index]);
    const encoder = new TextEncoder();
    const loaded = missing.length ? await readSelection(this.client, this.data, missing, signal, (item, body, updateBytes) => {
      const metadata = properties(item, body);
      const size = metadata ? encoder.encode(JSON.stringify(metadata.row)).length : 0;
      return { metadata, updateBytes, size };
    }).catch(error => {
      // With one note asked for, the answer is about that note. The list that follows can fail and tell nothing.
      if (missing.length === 1 && withheld(error)) throw new AccessChanged(missing.map(item => this.notes.get(item.id) ?? item));
      throw error;
    }) : [];
    let index = 0;
    const rows = cached.map(row => row ?? loaded[index++]!);
    // Fetching only changes must not allow a folder to outgrow the snapshot limit.
    check(rows.reduce((sum, row) => sum + row.updateBytes, 0) <= PAGE_LIMIT, 'limit');
    return rows;
  }

  private async list(request: FolderQuery, before: Listing, signal: AbortSignal, cached?: Map<string, Projection>) {
    if (!request.count) return [];
    const { items, keys, version } = folderSelection(before, request.folder);
    if (!items.length) return [];
    for (const item of items) this.tracked.add(item.id);
    // The live listing was requested after these rows were verified. If every
    // revision still matches, there is no asynchronous work left to recheck.
    if (cached && cached === this.verified && keys.every(key => cached.has(key))) {
      return filterProperties(keys.map(key => cached.get(key)!.metadata), request.property, request.count);
    }
    // Share an in-flight download. Each query still verifies the entire selection.
    let batch = this.folder;
    if (!batch || batch.version !== version) {
      const load = this.projectFolder(items, keys, signal);
      batch = this.folder = { version, load };
    }
    try {
      const rows = await batch.load;
      active(signal);
      const after = await this.readable(signal, true);
      active(signal);
      if (folderSelection(after, request.folder).version !== version) throw new Unsupported(changed);
      const result = filterProperties(rows.map(row => row.metadata), request.property, request.count);
      // Only the latest verified selection can replace this page's memory cache.
      // Entries with only a creation date cannot prove that their content is current.
      if (this.folder === batch) {
        this.clearFolder();
        let remaining = METADATA_LIMIT;
        rows.forEach((row, index) => {
          if (!items[index]!.registryTime || row.size > remaining) return;
          this.verified.set(keys[index]!, row);
          remaining -= row.size;
        });
      }
      return result;
    } catch (error) {
      if (this.folder === batch) this.clearFolder();
      if (error instanceof ReaderError && error.kind === 'missing') {
        // A selective snapshot can silently omit an ID after access is lost.
        await this.readable(signal, true);
      }
      if (error instanceof ReaderError && error.kind !== 'invalid') throw error;
      if (error instanceof Unsupported) throw error;
      throw new Unsupported('Couldn’t verify all note properties in this folder.');
    }
  }

  async run(request: Request, signal: AbortSignal) {
    const cached = request.kind === 'notes.list' && this.verified.size ? this.verified : undefined;
    const current = await this.readable(signal, !!cached);
    active(signal);
    if (request.kind === 'notes.list') return this.list(request, current, signal, cached);
    const before = current.allowed;
    let backlinks: Entry | undefined;
    if ('value' in request) {
      const matches = this.data.entries.filter(e => e.kind === 'note' && (request.byPath ? e.path : e.id) === request.value);
      const target = matches[0];
      check(matches.length === 1 && target && this.notes.has(target.id), 'missing');
      if (current.moved.has(target.id)) throw new Unsupported(changed);
      if (!before.has(target.id)) throw new AccessChanged([target]);
      if (request.kind === 'app.open') {
        this.open(target.path);
        return null;
      }
      if (request.kind === 'notes.read') {
        this.tracked.add(target.id);
        const note = await readNote(this.client, this.data, target, signal).catch(error => {
          if (withheld(error)) throw new AccessChanged([target]);
          throw error;
        });
        await this.readable(signal, true);
        active(signal);
        return note.content;
      }
      backlinks = target;
    }
    if (current.unknownPaths.length) throw new Unsupported(changed);
    const vault = this.data.vault.id;
    for (const key of before.keys()) this.tracked.add(key);
    const rows = await (request.kind === 'notes.search'
      ? this.client.search(vault, request.query, signal)
      : this.client.graph(vault, signal)).catch(error => {
      // An older server does not know the request. The page can go on without it.
      if (error instanceof ReaderError && error.foreign && error.kind === 'missing') {
        throw new Unsupported('This server doesn’t offer this to dashboards.');
      }
      throw error;
    });
    const { allowed: after, unknownPaths } = await this.readable(signal, true);
    active(signal);
    // Counts and results computed across an access change must not survive.
    if (unknownPaths.length || before.size !== after.size) throw new Unsupported(changed);
    return request.kind === 'notes.search' ? searchResults(rows, after, request.count)
      : graphResults(rows, after, backlinks);
  }
}
