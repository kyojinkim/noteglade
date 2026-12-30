import { discard } from '../platform/io';
import { embedded, presentationMime } from '../reader/assets';
import { readNote, type Note } from '../reader/documents';
import { resolveBlob } from '../reader/files';
import { catalog, listing, vaults, type Catalog, type Entry, type Vault } from '../server/catalog';
import { active, check, closing, limited, problem, ReaderError, refusing, unstored, unusable, type Client } from '../server/client';
import { answers, PATIENCE, type Session } from '../server/session';
import { beginEntryCheck, closeVaults, denyAsset, denyVault, holdAccess, knownDocuments, reconcileSaved, suspendAccount, suspendVault, versionKeys } from './access';
import {
  hasAsset, knownVaultIds, markPending, openSaved, openVerified, putItem, readAsset, rememberVault,
  savedItems, savedVaults,
  type Account, type OpenedAsset, type SavedItem, type Scope, type StoredAsset,
} from './library';
import { lastVaultHome } from './secrets';
import { assetOf, documentAt, imageOf, settle, standsIn, targetOf, type Target } from '../viewers/links';

export { holdAccess, holdNotes } from './access';

export function scopeFor({ base, account }: Account, vault: Vault): Scope {
  return { base, account, vault: vault.id };
}

export async function listVaults(session: Session, signal: AbortSignal) {
  const { credentials } = session;
  if (session.offline) return savedVaults(credentials);
  const items = await vaults(session.client, signal).catch(async error => {
    const reason = problem(error);
    if (!signal.aborted && refusing(reason)) await suspendAccount(credentials, reason.message);
    throw error;
  });
  const unlisted = (id: string) => !items.some(item => item.id === id);
  // Copies from a vault that is no longer listed wait until it is. The answer counts even when
  // nobody waits for the list any more. A vault on the screen does not wait for the storage, which can fail.
  const { base, account } = credentials, suspend = (vault: string) => markPending({ base, account, vault });
  const shown = new Set(closeVaults(credentials, unlisted));
  await Promise.all([...shown].map(suspend));
  await Promise.all((await knownVaultIds(credentials)).filter(id => unlisted(id) && !shown.has(id)).map(suspend));
  active(signal);
  return items;
}

export function localCatalog(vault: Vault, items: SavedItem[], home?: string): Catalog {
  const entries = items.filter(item => !item.pending).map(item => item.entry);
  return { vault, entries, home: entries.find(item => item.kind === 'note' && item.id === home) };
}

export async function loadCatalog(session: Session, vault: Vault, signal: AbortSignal) {
  const scope = scopeFor(session.credentials, vault);
  if (session.offline) return localCatalog(vault, await savedItems(scope));
  try {
    const { homeKnown, ...data } = await catalog(session.client, vault, signal, async (kind, entries) => {
      if (kind !== 'folder') await reconcileSaved(scope, kind, entries, signal);
    }, kind => knownDocuments(scope, kind));
    // A vault that was chosen from the saved ones does not name its organization, so its Home was not asked for.
    // Then, and when no answer came about it, the Home stays the one that this phone remembers.
    const known = homeKnown ? undefined : await lastVaultHome(session.credentials, vault.id).catch(() => undefined);
    active(signal);
    return known ? { ...data, home: data.entries.find(entry => entry.kind === 'note' && entry.id === known) } : data;
  } catch (error) {
    await refusedVault(scope, error, signal);
    throw error;
  }
}

// The refusal of a list is that of its vault: its copies wait for the next check, or go with the membership.
async function refusedVault(scope: Scope, error: unknown, signal: AbortSignal) {
  const reason = problem(error);
  if (signal.aborted || !refusing(reason)) return;
  await Promise.all([reason.confirmed && denyVault(scope, signal), suspendVault(scope, reason.message)]);
}

export interface Access {
  client: Client; data: Catalog; scope: Scope; offline: boolean;
  lease?: AbortSignal;
  takeOpening?: (entry: Entry) => Promise<Note> | undefined;
}
type Rows = Awaited<ReturnType<typeof listing>>;
type Asset = StoredAsset & { handle: string };

// The name of a file decides how it is shown, so the same bytes can be a good file under another name.
const versionOf = ({ kind, blob }: Pick<StoredAsset, 'kind' | 'blob'>) => kind + ':' + blob;

export async function authorizedAsset(access: Access, wanted: Target, signal: AbortSignal, presentation = false,
  manifest?: Promise<Rows>, remaining = Infinity, unshown?: Set<string>): Promise<Asset> {
  const { scope, client, data, offline } = access;
  check(!offline, 'offline');
  const file = documentAt(data.entries, wanted), path = file?.path ?? wanted.path;
  if (presentation) presentationMime(path);
  const guard = beginEntryCheck(access.lease ?? signal, file);
  const rows = await (manifest ?? listing(client, 'blobs', scope.vault, signal));
  let target: ReturnType<typeof resolveBlob>;
  try {
    // Another file can have the path of one that is gone.
    check(file || !wanted.id, 'unlisted');
    target = resolveBlob(data, path, rows, presentation);
  } catch (error) {
    if (problem(error).kind === 'unlisted') await askAboutSaved(access, file ? targetOf(file) : wanted, signal);
    throw error;
  }
  const { blob, verify } = target;
  const { kind, digest, limit: size } = verify;
  check(size <= remaining, 'limit');
  active(signal);
  const version = versionOf({ kind, blob }), stored = await hasAsset(scope, blob, digest, path);
  let handle: string | undefined;
  if (stored && await client.canReuse(blob, signal)) {
    active(signal);
    try { handle = await openVerified(scope, blob, digest, path, kind); }
    catch (error) { if (problem(error).kind !== 'missing') throw error; }
  }
  try {
    active(signal);
    if (!handle && unshown?.has(version)) {
      // The bytes of a version stay the same, so only a refusal would be new. An older server cannot tell.
      if (!stored) await client.canReuse(blob, signal);
      throw new ReaderError('media');
    }
    handle ??= await client.download(blob, verify, signal);
    active(signal);
    guard.authorize({ blob });
  } catch (error) {
    if (handle) await discard(handle);
    if (problem(error).kind !== 'media') throw error;
    unshown?.add(version);
    throw new ReaderError('media', undefined, undefined, undefined, undefined, version);
  }
  return { blob, digest, size, path, kind, handle, file: file?.id };
}

export async function localFile({ scope, lease }: Access, entry: Entry, path: string) {
  const guard = beginEntryCheck(lease, entry);
  try {
    const copy = await openSaved(scope, entry, path);
    // A refusal can come while the file is read.
    if (guard.available(copy)) return copy;
    void discard(copy.handle);
  } catch (error) {
    if (problem(error).kind !== 'missing') throw error;
  }
  throw new ReaderError('offline');
}

// A missing row alone does not prove revocation, but it can hide one. Ask about the file that this phone has.
// Each refusal concerns one version of it, and another saved version can still be allowed. If none is, the last
// refusal goes to the caller, like that of any other file.
async function askAboutSaved({ client, scope, lease }: Access, wanted: Target, signal: AbortSignal) {
  const items = await savedItems(scope).catch(() => []);
  const blobs = new Set(items.flatMap(({ entry, assets }) => (entry.kind === 'file' && 'file:' + entry.id === wanted.id ? assets :
    assets.filter(asset => assetOf([asset], wanted))).map(asset => asset.blob)));
  let refused = 0;
  for (const blob of blobs) {
    active(signal);
    try { await client.canReuse(blob, signal); }
    catch (error) {
      active(signal);
      const reason = problem(error);
      if (reason.revokedBlob) {
        if (++refused === blobs.size) throw reason;
        await denyAsset(scope, reason.revokedBlob, lease ?? signal);
      } else if (refusing(reason) || reason.kind === 'session') throw error;
    }
  }
}

// Ask only about a blob previously linked to this selection.
async function checkMissing(access: Access, previous: StoredAsset, signal: AbortSignal) {
  active(signal);
  try { await access.client.canReuse(previous.blob, signal); }
  catch (error) {
    active(signal);
    const reason = problem(error);
    if (reason.revokedBlob) {
      await denyAsset(access.scope, reason.revokedBlob, signal);
      return true;
    }
    if (reason.confirmed) await denyVault(access.scope, signal);
    if (closing(reason) || reason.kind === 'session') throw error;
  }
  return false;
}

export async function cacheFile(access: Access, asset: StoredAsset) {
  const file = access.data.entries.find(e => e.kind === 'file' && e.path === asset.path);
  // Unregistered attachments have no document ID. ':' is outside the ID alphabet accepted for server entries.
  const entry: Entry = file ?? { kind: 'file', id: 'attachment:' + asset.blob, path: asset.path,
    name: asset.path.slice(asset.path.lastIndexOf('/') + 1) };
  if (!beginEntryCheck(access.lease, entry).available(asset)) return;
  await putItem(access.scope, entry, null, [asset], Date.now(), false, false);
}

// WebKit cancels resources independently. Only the last waiter may cancel the
// listing, and only a successful listing belongs to the page's cache.
function pageManifest({ client, scope }: Access) {
  let ready: Rows | undefined;
  let pending: { promise: Promise<Rows>; controller: AbortController; waiters: number } | undefined;
  return (signal: AbortSignal) => {
    if (ready) return Promise.resolve(ready);
    if (!pending) {
      const controller = new AbortController();
      const promise = listing(client, 'blobs', scope.vault, controller.signal).then(rows => {
        if (!controller.signal.aborted) ready = rows;
        return rows;
      }).finally(() => {
        if (pending?.controller === controller) pending = undefined;
      });
      pending = { promise, controller, waiters: 0 };
    }
    const batch = pending;
    batch.waiters++;
    return new Promise<Rows>((resolve, reject) => {
      function cancel() {
        if (--batch.waiters === 0 && pending === batch) {
          pending = undefined;
          batch.controller.abort();
        }
        reject(new ReaderError('cancelled'));
      }
      signal.addEventListener('abort', cancel, { once: true });
      batch.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
  };
}

// The file saved with a page stands in for one that is slow or fails. Only a refusal takes it away. That of one
// version leaves another one readable.
async function orSaved<T>(fresh: Promise<T>, saved: (refused?: string) => Promise<T>, signal: AbortSignal,
  failed?: (error: unknown) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<T>(resolve => {
    timer = setTimeout(() => { saved().then(resolve, () => {}); }, PATIENCE);
  });
  try {
    return await Promise.race([fresh, slow]);
  } catch (error) {
    const reason = problem(error);
    if (signal.aborted || (refusing(reason) && !reason.revokedBlob) || reason.kind === 'session') throw error;
    // The page can close while the saved file is read. The refusal counts all the same.
    if (reason.revokedBlob) failed?.(error);
    return await saved(reason.revokedBlob).catch(() => { throw error; });
  } finally { clearTimeout(timer); }
}

export interface PageFiles {
  // The server gave no usable file after the page got the saved one. A refusal still counts.
  failed: (error: unknown) => void;
  // The page gets this version of a file. Each key names what the server can refuse.
  given: (keys: string[]) => void;
  // It is the saved one. The one on the server can differ.
  saved: (path: string) => void;
  // The server has the same version.
  confirmed: (path: string) => void;
}

export interface PageAsset {
  mime: string;
  base64: string;
  // Ends with the request that a saved file stands in for.
  rest?: Promise<void>;
}

// Shared only for one page. Never use an attachment handle as a general vault URL.
export function pageAssets(access: Access, entry: Entry) {
  const manifest = pageManifest(access);
  return async (path: string, signal: AbortSignal, files?: PageFiles): Promise<PageAsset> => {
    const mime = presentationMime(path);
    // One answer is told once.
    let told: unknown;
    const page = files && { ...files, failed(error: unknown) { if (error !== told) files.failed(told = error); } };
    async function content({ handle, blob, file }: OpenedAsset) {
      try {
        active(signal);
        const base64 = await readAsset(handle);
        active(signal);
        return { base64, version: { blob, file } };
      } finally { await discard(handle); }
    }
    // `replaced`: the page is the one from the server, where another file can have this path now.
    // A file can have moved since the page was saved. Its copy stays at the path that it had then.
    async function kept() {
      const copy = (await savedItems(access.scope)).find(item => item.entry.kind === entry.kind && item.entry.id === entry.id);
      return (copy && assetOf(copy.assets, settle({ path }, access.data.entries))?.path) ?? path;
    }
    async function saved(refused?: string, replaced = false) {
      const guard = beginEntryCheck(access.lease, entry), from = replaced ? await kept().catch(() => path) : path;
      const file = await content(await localFile(access, entry, from));
      check(file.version.blob !== refused && guard.available(file.version), 'offline');
      check(!replaced || standsIn(file.version, { path }, access.data.entries), 'offline');
      return file;
    }
    active(signal);
    if (access.offline) {
      const { base64, version } = await saved();
      page?.given(versionKeys(version));
      page?.saved(path);
      return { mime, base64 };
    }
    const guard = beginEntryCheck(access.lease);
    const fresh = authorizedAsset(access, { path }, signal, true, manifest(signal)).then(async asset => {
      if (!signal.aborted) void cacheFile(access, asset).catch(() => {});
      const file = await content(asset);
      guard.require(file.version);
      return file;
    });
    const { base64, version, old } = await orSaved(fresh.then(file => ({ ...file, old: false })),
      async refused => ({ ...await saved(refused, true), old: true }), signal, page?.failed);
    active(signal);
    page?.given(versionKeys(version));
    if (!old) return { mime, base64 };
    page?.saved(path);
    const rest = fresh.then(file => {
      if (file.base64 === base64) page?.confirmed(path);
    }).catch(error => { if (!signal.aborted) page?.failed(error); });
    return { mime, base64, rest };
  };
}

// A failure of one request leaves open whether the server is there at all.
async function present({ client }: Access, reason: ReaderError, signal: AbortSignal) {
  if (['network', 'timeout'].includes(reason.kind) && !await answers(client, signal)) throw reason;
  active(signal);
}

// Version 0.0.1 for Android also kept files that cannot be shown, and the storage does not open them any more. When the
// file on the server cannot be shown either, the copy stays in the list, but it says that the file is not on this
// phone. It follows its document, because one that is behind the list is checked at each return.
async function markUnshowable(scope: Scope, entry: Entry, reason: ReaderError, guard: ReturnType<typeof beginEntryCheck>) {
  if (entry.kind !== 'file') return false;
  const kept = (await savedItems(scope).catch(() => [])).find(({ entry: { kind, id } }) => kind === entry.kind && id === entry.id);
  // Another check can have deleted it since the copies were read.
  if (!kept) return false;
  const { entry: before, assets: [asset], checkedAt, partial, pending } = kept;
  if (!asset) {
    if (!partial || (!pending && entry.path === before.path && entry.updatedAt === before.updatedAt)) return false;
  } else if (pending || asset.pending) {
    // The storage opens no hidden file, so such a one counts only when it is the same version.
    if (reason.unshownVersion !== versionOf(asset)) return false;
  } else {
    const opened = await openSaved(scope, before, asset.path).catch(error => problem(error).kind !== 'missing');
    if (typeof opened === 'object') await discard(opened.handle);
    if (opened) return false;
  }
  // The server lists the file again. A refusal since the check began counts, because it can delete the copy now.
  try { guard.authorize(asset); } catch { return false; }
  // On a full phone the copy stays as it was.
  return putItem(scope, entry, null, [], checkedAt, true, true).then(() => true, () => false);
}

// Copies that this phone had no space to update, since the app started. A new connection does not change that. One is
// taken off when its new version is stored, or when the server has none that this phone could store.
const cramped = new Set<string>();
const nameIn = ({ base, account, vault }: Scope, { kind, id }: Entry) => [base, account, vault, kind, id].join('\n');

export const lacksSpace = (scope: Scope, { entry }: SavedItem) => cramped.has(nameIn(scope, entry));

function outOfSpace(scope: Scope, entry: Entry, full: boolean) {
  if (full) cramped.add(nameIn(scope, entry));
  else cramped.delete(nameIn(scope, entry));
}

// The server answered, and has nothing that would need the space. An open document can also bring this answer.
export function needsNoSpace(scope: Scope, entry: Entry, reason: ReaderError) {
  if (refusing(reason) || reason.kind === 'unlisted' || unusable(reason)) outOfSpace(scope, entry, false);
}

export async function saveCopy(access: Access, entry: Entry, signal: AbortSignal, previous?: SavedItem,
  current?: Note | StoredAsset, publishText?: () => Promise<void>, unshown?: Set<string>) {
  const partial = await store(access, entry, signal, previous, current, publishText, unshown);
  outOfSpace(access.scope, entry, false);
  return partial;
}

// Keep temporary handles until the transaction has verified the complete selection.
async function store(access: Access, entry: Entry, signal: AbortSignal, previous?: SavedItem,
  current?: Note | StoredAsset, publishText?: () => Promise<void>, unshown?: Set<string>) {
  const { client, data, scope, offline } = access;
  check(!offline, 'offline');
  check(data.entries.includes(entry), 'missing');
  const guard = beginEntryCheck(signal, entry);
  guard.require();
  const owned: Asset[] = [];
  if (entry.kind === 'file' && current && 'blob' in current && current.path === entry.path) {
    guard.require(current);
    // The viewer discards its file when it closes. The storage works in order, so nothing may come before this.
    // The name of the vault is also stored at every check of it, so the copy counts without it.
    const [stored] = await Promise.allSettled([putItem(scope, entry, null, [current], Date.now(), false, true), rememberVault(scope, data.vault.name)]);
    if (stored.status === 'rejected') throw stored.reason;
    return false;
  }
  try {
    await rememberVault(scope, data.vault.name);
    active(signal);
    if (entry.kind === 'file') {
      const asset = await authorizedAsset(access, targetOf(entry), signal);
      owned.push(asset);
      guard.require(asset);
      await putItem(scope, entry, null, [asset], Date.now(), false, true);
      return false;
    }
    const note = current && 'content' in current ? current : await readNote(client, data, entry, signal);
    guard.require();
    check(note.path === entry.path, 'missing');
    const deps = embedded(entry.path, note.content, data.entries);
    // Without a connection the other documents are not known, so the copy of a note keeps where its [[links]] lead.
    const stored = deps.wiki ? { ...entry, wiki: Object.fromEntries(deps.wiki) } : entry;
    if (previous?.pending && deps.paths.size) {
      // The text is authorized now. A partial write leaves all previous
      // attachment links pending until individually verified, even on restart.
      await putItem(scope, stored, note.content, [], note.checkedAt, true, true, true);
      guard.require();
      await publishText?.();
    }
    let remaining = (deps.html ? 32 : 128) * 1024 * 1024;
    let partial = false;
    // Hidden: attachments of the copy that the server neither gives nor refuses. They keep their bytes and path, and
    // the next check asks about them again.
    const assets: StoredAsset[] = [], hidden: StoredAsset[] = [];
    let manifest: Promise<Rows> | undefined;
    // The list can have lacked the file before. That hides a version and does not refuse it.
    const decided = new Set<StoredAsset>();
    // One list of versions that fails says the same for every file, so the server is asked once whether it is there.
    const asked = new Map<ReaderError, Promise<void>>();
    let full: ReaderError | undefined;
    const refused = ({ blob }: StoredAsset) => !guard.available({ blob });
    const stillGiven = async (asset: StoredAsset) => !refused(asset) && !await checkMissing(access, asset, signal);
    async function add(asset: Asset) {
      owned.push(asset);
      remaining -= asset.size;
      if (/\.css$/i.test(asset.path)) {
        const bytes = Uint8Array.from(atob(await readAsset(asset.handle)), c => c.charCodeAt(0));
        deps.addStylesheet(asset.path, new TextDecoder().decode(bytes));
      }
      assets.push(asset);
    }
    for (const path of deps.paths) {
      guard.require();
      try {
        if (full) throw full;
        manifest ??= listing(client, 'blobs', scope.vault, signal);
        await add(await authorizedAsset(access, { path }, signal, deps.html, manifest, remaining, unshown));
      } catch (error) {
        const reason = problem(error);
        if (closing(reason) || unstored(reason) || ['session', 'cancelled'].includes(reason.kind)) throw error;
        if (limited(reason)) full = reason;
        // The file can have moved since. Another one that took its path is not a new version of it.
        const old = previous && assetOf(previous.assets, settle({ path }, data.entries));
        if (old) decided.add(old);
        const lost = reason.revokedBlob;
        if (lost) await denyAsset(scope, lost, signal);
        // The refusal of a new version says nothing about the saved one, so ask about that one too.
        const usable = old && (!lost || await stillGiven(old));
        if (previous && !previous.pending && (lost || !refusing(reason))) {
          // Without a server the last copy stays whole. Otherwise the new text
          // is stored, with the attachment as it was saved before.
          if (!asked.has(reason)) asked.set(reason, present(access, reason, signal));
          await asked.get(reason);
          const kept = usable && !old.pending && old.size <= remaining && standsIn(old, { path }, data.entries) ? await openSaved(scope, previous.entry, old.path).catch(error => {
            // A full disk says nothing about the file, so the copy stays as it is.
            if (unstored(problem(error))) throw error;
          }) : undefined;
          if (usable && kept) { await add({ ...old, ...kept, path }); continue; }
        }
        partial = true;
        if (usable) hidden.push(old);
      }
    }
    // The list of files can lack an image for a while. Then the name in the text leads nowhere, and the image
    // stays with the note, hidden, until the file is listed again. One that got another name is not shown any more.
    const unlisted = new Set(deps.unresolved.map(name => previous && imageOf(previous.assets, previous.entry.wiki, name, entry.path)));
    for (const old of unlisted) {
      if (!old || decided.has(old) || (old.file && documentAt(data.entries, { path: old.path, id: `file:${old.file}` }))) continue;
      if (await stillGiven(old)) hidden.push(old);
    }
    guard.require();
    // A file that left the list during this check stays with the note, hidden.
    const verified = assets.filter(asset => !refused(asset)).map(asset => guard.available(asset) ? asset : { ...asset, pending: true });
    partial ||= deps.partial || verified.length !== assets.length || verified.some(asset => asset.pending);
    const paths = new Set(verified.map(asset => asset.path));
    for (const asset of hidden) {
      if (!paths.has(asset.path)) verified.push({ ...asset, pending: true });
      paths.add(asset.path);
    }
    await putItem(scope, stored, note.content, verified, note.checkedAt, partial, true);
    return partial;
  } finally {
    await Promise.all(owned.map(asset => discard(asset.handle)));
  }
}

// An edited or moved document keeps its last copy until the new one is stored.
// A copy that lacks something is asked about again, whatever kept it away at the last check: the file can have come
// to the server since, in another version or at another place. Nothing remembers a check to spare the next one,
// because a wrong note of that kind costs the reader a file. A vault that downloads nothing by itself only gets the
// check of what its copies hide. An unchanged legacy copy can need new attachments without losing access to its
// saved text.
export function refreshQueue(items: SavedItem[], allowed: boolean, data: Catalog) {
  const live = new Map(data.entries.map(entry => [entry.kind + ':' + entry.id, entry]));
  // The server lists a file again that a note keeps, or it is there again after a damaged answer.
  // A copy from an older version of the app does not say which file it is, so its path stands for it.
  const files = new Set(data.entries.filter(entry => entry.kind === 'file').map(entry => entry.path));
  // Another file can also have taken the path of the one that is gone. The text still names that path.
  const back = ({ pending, file, path }: StoredAsset) => pending && ((!!file && live.has('file:' + file)) || files.has(path));
  return items.filter(({ pending, partial, entry, assets }) => {
    const { path, updatedAt } = live.get(entry.kind + ':' + entry.id) ?? {};
    // The reader saved a file on its own. Such a copy lacks the file itself, so it waits for a version that can be shown.
    const lacking = partial && (allowed || entry.kind === 'file' || assets.some(asset => asset.pending));
    const again = lacking || (allowed && entry.longNoteAssets === false);
    return pending || assets.some(back) || again || path !== entry.path || updatedAt !== entry.updatedAt;
  });
}

// The date of a file stays when its content is replaced, so only the list of versions tells that a copy is behind.
// A file that is not listed for the moment is not behind. Without an answer, the next check asks again.
export async function behind({ client, data, scope }: Access, items: SavedItem[], signal: AbortSignal) {
  const kept = items.filter(item => item.assets.some(asset => !asset.pending));
  if (!kept.length) return [];
  const rows = await listing(client, 'blobs', scope.vault, signal).catch(async error => {
    // Only what closes the vault or the session counts here. The caller ends them as after its own lists.
    const reason = problem(error);
    if (signal.aborted || (reason.kind !== 'session' && !closing(reason))) return undefined;
    await refusedVault(scope, error, signal);
    throw error;
  });
  if (!rows) return [];
  const guard = beginEntryCheck(signal);
  const listed = ({ path, kind }: StoredAsset) => {
    try { return resolveBlob(data, path, rows, kind === 'asset').blob; } catch { return undefined; }
  };
  return kept.filter(item => item.assets.some(asset => {
    const now = asset.pending ? undefined : listed(asset);
    // The server refused that version already, and the copy keeps the one before it.
    return now !== undefined && now !== asset.blob && guard.available({ blob: now });
  }));
}

// When the server was last asked about a copy without storing it, in this session. This only sets the order, and
// never leaves a copy out.
const tried = new WeakMap<Client, Map<string, number>>();

// The server can stop a check before its end. So the copy that waits longest comes first, and goes behind the others
// once it got its answer, whatever that was. A copy at which the check stops keeps its place, because others used up
// what the server allows. Only the first one of a check cannot blame others, and must not hold them up again.
// A hidden copy cannot be read until its check, so it does not wait for the readable ones.
function inTurn({ client, scope }: Access, items: readonly SavedItem[]) {
  const times = tried.get(client) ?? new Map<string, number>();
  tried.set(client, times);
  const id = ({ entry }: SavedItem) => nameIn(scope, entry);
  const since = (item: SavedItem) => times.get(id(item)) ?? (item.pending ? 0 : item.checkedAt);
  let begun = false;
  return {
    queue: [...items].sort((a, b) => since(a) - since(b)),
    answered(item: SavedItem, stored = false) {
      begun = true;
      if (stored) times.delete(id(item));
      else times.set(id(item), Date.now());
    },
    stopped(item: SavedItem) { if (!begun) times.set(id(item), Date.now()); },
  };
}

// The versions of files that a check in this session could not show. The next one does not load them again, because
// they can be large. A reader who opens or saves one still loads it.
const unshown = new WeakMap<Client, Set<string>>();

export async function recheckSaved(access: Access, items: SavedItem[], signal: AbortSignal, priority?: Entry,
  changed?: () => Promise<void>, opening?: (entry: Entry, body: Promise<Note>) => void) {
  check(!access.offline, 'offline');
  const first = (item: SavedItem) => Number(item.entry.kind === priority?.kind && item.entry.id === priority.id);
  const rows = new Map(access.data.entries.map(e => [e.kind + ':' + e.id, e]));
  const turn = inTurn(access, items), broken = unshown.get(access.client) ?? new Set<string>();
  unshown.set(access.client, broken);
  for (const item of turn.queue.sort((a, b) => first(b) - first(a))) {
    active(signal);
    const entry = rows.get(item.entry.kind + ':' + item.entry.id), started = beginEntryCheck(signal, item.entry);
    // Whether the server is now asked for the file itself.
    let file = false;
    try {
      if (!entry) {
        outOfSpace(access.scope, item.entry, false);
        const previous = item.entry.kind === 'file' && item.assets[0];
        if (!previous) continue;
        const gone = await checkMissing(access, previous, signal);
        turn.answered(item);
        if (gone) await changed?.();
        continue;
      }
      // This is the access check, so a document that the server gives again is no longer held.
      if (entry.kind === 'file') {
        const manifest = listing(access.client, 'blobs', access.scope.vault, signal).then(rows => { file = true; return rows; });
        const asset = await authorizedAsset(access, targetOf(entry), signal, false, manifest, Infinity, broken);
        try { await saveCopy(access, entry, signal, item, asset); }
        finally { await discard(asset.handle); }
      } else {
        const guard = beginEntryCheck(signal, entry);
        const body = readNote(access.client, access.data, entry, signal).then(note => {
          guard.authorize();
          return note;
        });
        // Hand the first online read to the mounting reader before any storage
        // await. Closing the reader must not cancel the vault's pending recheck.
        if (first(item)) opening?.(entry, body);
        await saveCopy(access, entry, signal, item, await body, changed, broken);
      }
    }
    catch (error) {
      active(signal);
      const reason = problem(error);
      if (reason.kind === 'full') outOfSpace(access.scope, item.entry, true);
      needsNoSpace(access.scope, item.entry, reason);
      turn.stopped(item);
      // An open document and its preview follow this hold.
      await holdAccess(access.scope, item.entry, reason, signal);
      // A busy file host concerns one file. A busy server concerns every document.
      if (closing(reason) || reason.kind === 'session' || (reason.kind === 'busy' && (!file || limited(reason)))) throw error;
      // One document that fails must not keep the others from their check, unless the server is gone.
      await present(access, reason, signal);
      turn.answered(item);
      const marked = reason.kind === 'media' && entry && await markUnshowable(access.scope, entry, reason, started);
      if (marked || refusing(reason) || reason.kind === 'unlisted' || reason.kind === 'pending') await changed?.();
      continue;
    }
    turn.answered(item, true);
    active(signal);
    await changed?.();
  }
}
