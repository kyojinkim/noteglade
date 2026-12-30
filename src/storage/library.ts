import { requireNativeModule } from 'expo';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { hold, waits } from '../platform/order';
import type { Note } from '../reader/documents';
import type { Entry, Vault } from '../server/catalog';
import { compile } from '../viewers/blocks';
import type { Target } from '../viewers/links';
import { searchWords } from '../search/words';
import { id, normalizeServer, ReaderError, unstored } from '../server/client';
import { conceal, forgive, grants, harmless, owe, owedWithin, owing, recall, refusals, settle, type Command } from './refusals';

export type Account = { base: string; account: string };
export type Scope = Account & { vault: string };
export type ApprovedDashboard = { id: string; path: string };
export type DashboardApproval = ApprovedDashboard & { digest: string; scripts: string[] };
export type StoredAsset = {
  path: string; blob: string; digest: string; size: number; kind: 'image' | 'pdf' | 'asset';
  // The ID of the document that it was at that time. Some attachments have none, and neither does an older copy.
  file?: string;
  handle?: string; pending?: boolean;
};
export type SavedItem = {
  entry: Entry & { longNoteAssets?: boolean; wiki?: Record<string, Target> }; checkedAt: number; bytes: number; partial: boolean; pending: boolean; assets: StoredAsset[];
};

interface ReaderIO {
  offline(request: string): Promise<string>;
  readOwed(): Promise<string>;
  writeOwed(text: string): Promise<void>;
  readAsset(handle: string): Promise<string>;
  discard(handle: string): Promise<void>;
}

function native() {
  return requireNativeModule<ReaderIO>('ReaderIO');
}

function storageError(error: unknown) {
  if (error instanceof ReaderError) return error;
  switch ((error as { code?: string })?.code) {
    case 'MISSING': return new ReaderError('missing');
    case 'INTEGRITY': return new ReaderError('integrity');
    case 'LIMIT': return new ReaderError('limit');
    case 'FULL': return new ReaderError('full');
    default: return new ReaderError('storage');
  }
}

async function send<T>(command: Command): Promise<T> {
  try { return JSON.parse(await native().offline(JSON.stringify(command))) as T; }
  catch (error) { throw storageError(error); }
}

async function run<T = void>(op: string, account: Account, payload: object = {}): Promise<T> {
  // A caller may pass its full Credentials object. Never serialize its email or session token.
  const base = normalizeServer(account.base);
  const command: Command = { ...payload, op, base, account: id(account.account) };
  let answer: T;
  // What the server refused goes first. Nothing new is stored while that fails. The rest stays readable, a new refusal is
  // tried all the same, and a copy can be removed to make room. While it is not even known, nothing is readable. No command overtakes one that waits here, or a refusal
  // that could still fail: done again later, that one would take a copy which was stored after it.
  const refusal = refusals.has(op), last = refusal || op === 'clearAccount';
  const early = owing() || waits(), wait = early || last ? hold() : undefined;
  try {
    if (early) {
      await wait?.turn;
      await recall(native(), command).catch(error => { if (!harmless.has(op)) throw storageError(error); });
      if (op !== 'clearAccount') await settle(native(), send).catch(error => { if (grants.has(op)) throw storageError(error); });
    }
    const reply = send<T>(command);
    if (!last) wait?.sent();
    answer = await reply;
    if (op === 'clearAccount') await forgive(native(), command);
  } catch (error) {
    if (!refusal) throw error;
    // It counts as soon as it is owed. A failure here would take its place, and the caller would miss it.
    await owe(native(), command);
    return undefined as T;
  } finally { wait?.sent(); }
  try { return conceal(command, answer); }
  catch (error) {
    const { handle } = answer as { handle?: string };
    if (handle) void native().discard(handle).catch(() => {});
    throw error;
  }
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

// `checking`: the attachments of this text are not known yet. Those of the older text stay on the phone, hidden,
// until the next write names the ones that count.
export async function putItem(
  scope: Scope, entry: Entry, content: string | null, assets: StoredAsset[], checkedAt: number,
  partial: boolean, pinned: boolean, checking = false,
) {
  const html = entry.kind === 'note' && /\.html?$/i.test(entry.path);
  const htmlText = html && pinned && content ? staticText(content) : undefined;
  return scoped('put', scope, { entry, content, assets, checkedAt, partial, pinned, htmlText, checking });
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
        const { assets } = item, note = compile(content, entry.path, entries, { assets, offline: true });
        item.partial = !!note.locations?.legacyPlain &&
          (!!note.outside || !!note.unresolvedImages || note.images.some(image => !assets.some(asset => asset.path === image.path)));
      }
      // On a full disk this cannot be stored. The list says it all the same, and the next one checks the copy again.
      await scoped('auditResult', scope, { entry, checkedAt, partial: item.partial })
        .catch(error => { if (!(error instanceof ReaderError) || !unstored(error)) throw error; });
      entry.longNoteAssets = !item.partial;
    } catch (error) {
      // A concurrent refresh, removal or audit invalidates this snapshot.
      if (error instanceof ReaderError && error.kind === 'missing') invalidated = true;
      else item.partial = true;
    }
  }
  return invalidated ? scoped<SavedItem[]>('items', scope) : items;
}

// The storage names the vaults with a readable document, and the documents that match a search. A refusal that is
// still owed is known only to the list of copies, so both follow that list for its vault.
async function left(scope: Scope) {
  if (!owedWithin(normalizeServer(scope.base), id(scope.account), id(scope.vault))) return;
  const items = await scoped<SavedItem[]>('items', scope);
  return new Set(items.filter(item => !item.pending).map(item => item.entry.kind + ':' + item.entry.id));
}
export async function savedVaults(account: Account) {
  const vaults = await run<Vault[]>('vaults', account), { base } = account;
  const empty = await Promise.all(vaults.map(async vault => (await left({ base, account: account.account, vault: vault.id }))?.size === 0));
  return vaults.filter((_, index) => !empty[index]);
}
export const knownVaultIds = (account: Account) => run<string[]>('vaultIds', account);
export const rememberVault = (scope: Scope, name: string) => scoped('remember', scope, { name });
// The text comes with its files, but without their versions. A refusal of a version that is still owed is known
// only to the list of copies, so the files follow that list.
export async function readSaved(scope: Scope, entry: Entry) {
  const note = await scoped<Note>('read', scope, { entry });
  if (!note.assets?.length || !owedWithin(normalizeServer(scope.base), id(scope.account), id(scope.vault))) return note;
  const copy = (await scoped<SavedItem[]>('items', scope)).find(item => item.entry.kind === entry.kind && item.entry.id === entry.id);
  const held = new Set(copy?.assets.filter(asset => asset.pending).map(asset => asset.path));
  return { ...note, assets: note.assets.map(asset => held.has(asset.path) ? { ...asset, pending: true } : asset) };
}
// The version that was opened. A newer one can take its place in the copy at any time.
export type OpenedAsset = Pick<StoredAsset, 'blob' | 'digest' | 'file'> & { handle: string };
export const openSaved = (scope: Scope, entry: Entry, path: string) => scoped<OpenedAsset>('open', scope, { entry, path });
export async function searchSaved(scope: Scope, query: string) {
  const found = await scoped<Entry[]>('search', scope, { words: searchWords(query) });
  const readable = found.length ? await left(scope) : undefined;
  return readable ? found.filter(entry => readable.has(entry.kind + ':' + entry.id)) : found;
}
export const markPending = (scope: Scope) => scoped('pending', scope);
export const setPending = (scope: Scope, kind: Entry['kind'], ids: string[]) =>
  scoped('pending', scope, { kind, ids: ids.map(id) });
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
