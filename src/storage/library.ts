import { requireNativeModule } from 'expo';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { Note } from '../reader/documents';
import type { Entry, Vault } from '../server/catalog';
import { compile } from '../viewers/blocks';
import { searchWords } from '../search/words';
import { id, normalizeServer, ReaderError } from '../server/client';

export type Account = { base: string; account: string };
export type Scope = Account & { vault: string };
export type ApprovedDashboard = { id: string; path: string };
export type DashboardApproval = ApprovedDashboard & { digest: string; scripts: string[] };
export type StoredAsset = {
  path: string; blob: string; digest: string; size: number; kind: 'image' | 'pdf' | 'asset';
  handle?: string; pending?: boolean;
};
export type SavedItem = {
  entry: Entry & { longNoteAssets?: boolean }; checkedAt: number; bytes: number; partial: boolean; pending: boolean; assets: StoredAsset[];
};

interface ReaderIO {
  offline(request: string): Promise<string>;
  readAsset(handle: string): Promise<string>;
}

function native() {
  return requireNativeModule<ReaderIO>('ReaderIO');
}

function storageError(error: unknown) {
  switch ((error as { code?: string })?.code) {
    case 'MISSING': return new ReaderError('missing');
    case 'INTEGRITY': return new ReaderError('integrity');
    case 'LIMIT': return new ReaderError('limit');
    default: return new ReaderError('storage');
  }
}

async function run<T = void>(op: string, account: Account, payload: object = {}): Promise<T> {
  // A caller may pass its full Credentials object. Never serialize its email or session token.
  const base = normalizeServer(account.base);
  const scope = { base, account: id(account.account) };
  try {
    return JSON.parse(await native().offline(JSON.stringify({ ...payload, op, ...scope }))) as T;
  } catch (error) { throw storageError(error); }
}

function scoped<T = void>(op: string, scope: Scope, payload: object = {}) {
  return run<T>(op, scope, { ...payload, vault: id(scope.vault) });
}

const ignored = new Set(['head', 'style', 'script', 'template', 'noscript', 'iframe', 'object', 'svg']);

// Index static text only. Never mount a web view, request a resource or run the page.
function staticText(html: string) {
  // Keep adversarially large markup out of the JS heap. The saved source itself is unchanged.
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html.slice(0, 1024 * 1024))];
  const pieces: string[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if ('value' in node) pieces.push(node.value);
    if (!('childNodes' in node)) continue;
    if ('tagName' in node && (ignored.has(node.tagName) || node.attrs.some(attr => attr.name === 'hidden'))) continue;
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]!);
  }
  return pieces.join(' ').replace(/\s+/g, ' ').trim();
}

export async function putItem(
  scope: Scope, entry: Entry, content: string | null, assets: StoredAsset[], checkedAt: number,
  partial: boolean, pinned: boolean,
) {
  const html = entry.kind === 'note' && /\.html?$/i.test(entry.path);
  const htmlText = html && pinned && content ? staticText(content) : undefined;
  return scoped('put', scope, { entry, content, assets, checkedAt, partial, pinned, htmlText });
}

// Pending records are for reconciliation only. Native read/open/search also enforce access and pin status.
export async function savedItems(scope: Scope) {
  const items = await scoped<SavedItem[]>('items', scope);
  let invalidated = false;
  const entries = items.filter(item => !item.pending).map(item => item.entry);
  for (const item of items) {
    const { entry, checkedAt } = item;
    if (item.pending || item.partial || entry.kind !== 'note' || entry.longNoteAssets !== undefined || /\.html?$/i.test(entry.path)) continue;
    // Check only accessible legacy copies. Online revalidation replaces the
    // manifest and stamps it after the normal permission and integrity checks.
    try {
      const { content } = await scoped<Note>('auditRead', scope, { entry, checkedAt });
      if (content.includes('!')) {
        const paths = item.assets.map(asset => asset.path);
        const note = compile(content, entry.path, entries, paths);
        item.partial = !!note.locations?.legacyPlain &&
          (!!note.outside || !!note.unresolvedImage || note.images.some(path => !paths.includes(path)));
      }
      await scoped('auditResult', scope, { entry, checkedAt, partial: item.partial });
      entry.longNoteAssets = !item.partial;
    } catch (error) {
      // A concurrent refresh, removal or audit invalidates this snapshot.
      if (error instanceof ReaderError && error.kind === 'missing') invalidated = true;
      else item.partial = true;
    }
  }
  return invalidated ? scoped<SavedItem[]>('items', scope) : items;
}
export const savedVaults = (account: Account) => run<Vault[]>('vaults', account);
export const knownVaultIds = (account: Account) => run<string[]>('vaultIds', account);
export const rememberVault = (scope: Scope, name: string) => scoped('remember', scope, { name });
export const readSaved = (scope: Scope, entry: Entry) => scoped<Note>('read', scope, { entry });
export const openSaved = (scope: Scope, entry: Entry, path: string) => scoped<string>('open', scope, { entry, path });
export const searchSaved = (scope: Scope, query: string) => 
  scoped<Entry[]>('search', scope, { words: searchWords(query) });
export const markPending = (scope: Scope) => scoped('pending', scope);
export const setPending = (scope: Scope, entry: Entry) => scoped('pending', scope, { entry });
export const setNotesPending = (scope: Scope, noteIds: string[]) =>
  scoped('pendingNotes', scope, { noteIds: noteIds.map(id) });
export const markAccountPending = (account: Account) => run('pendingAccount', account);
export const removeItem = (scope: Scope, entry: Entry) => scoped('remove', scope, { entry });
export const unpin = (scope: Scope, entry: Entry) => scoped('unpin', scope, { entry });
export const revokeAsset = (scope: Scope, blob: string) => scoped('revokeAsset', scope, { blob: id(blob) });
export const clearAccount = (account: Account) => run('clearAccount', account);
export const clearVault = (scope: Scope) => scoped('clearVault', scope);
export const approvedDashboards = (scope: Scope) => scoped<ApprovedDashboard[]>('dashboards', scope);
export const dashboardApproval = (scope: Scope, dashboard: string) =>
  scoped<DashboardApproval | null>('dashboardApproval', scope, { dashboard: id(dashboard) });
export const approveDashboard = (scope: Scope, approval: DashboardApproval) =>
  scoped('approveDashboard', scope, { approval });
export const revokeDashboard = (scope: Scope, dashboard: string) =>
  scoped('revokeDashboard', scope, { dashboard: id(dashboard) });
export const hasAsset = (scope: Scope, blob: string, digest: string, path?: string) =>
  scoped<boolean>('hasAsset', scope, { blob: id(blob), digest, path });
// Only after a fresh server authorization of this exact binding. Does not unblock an offline copy.
export const openVerified = (scope: Scope, blob: string, digest: string, path: string, kind: StoredAsset['kind']) =>
  scoped<string>('openVerified', scope, { blob: id(blob), digest, path, kind });

export async function readAsset(handle: string) {
  try { return await native().readAsset(handle); }
  catch (error) { throw storageError(error); }
}
