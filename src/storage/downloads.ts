import { discard } from '../platform/io';
import { embedded, presentationMime } from '../reader/assets';
import { readNote, type Note } from '../reader/documents';
import { resolveBlob } from '../reader/files';
import { catalog, listing, vaults, type Catalog, type Entry, type Vault } from '../server/catalog';
import { active, check, problem, ReaderError, refusing, type Client } from '../server/client';
import { answers, PATIENCE, type Session } from '../server/session';
import { beginEntryCheck, denyAsset, denyVault } from './access';
import {
  hasAsset, knownVaultIds, markAccountPending, markPending, openSaved, openVerified, putItem, readAsset, rememberVault,
  savedItems, savedVaults, setPending,
  type Account, type SavedItem, type Scope, type StoredAsset,
} from './library';

export { holdAccess, holdNotes } from './access';

export function scopeFor({ base, account }: Account, vault: Vault): Scope {
  return { base, account, vault: vault.id };
}

export async function listVaults(session: Session, signal: AbortSignal) {
  const { credentials } = session;
  if (session.offline) return savedVaults(credentials);
  const items = await vaults(session.client, signal).catch(async error => {
    if (!signal.aborted && refusing(problem(error))) await markAccountPending(credentials);
    throw error;
  });
  // Copies from a vault that is no longer listed wait until it is.
  const gone = (await knownVaultIds(credentials)).filter(id => !items.some(item => item.id === id));
  active(signal);
  await Promise.all(gone.map(vault => markPending({ base: credentials.base, account: credentials.account, vault })));
  return items;
}

export function localCatalog(vault: Vault, items: SavedItem[], home?: string): Catalog {
  const entries = items.filter(item => !item.pending).map(item => item.entry);
  return { vault, entries, home: entries.find(item => item.kind === 'note' && item.id === home) };
}

export async function loadCatalog(session: Session, vault: Vault, signal: AbortSignal) {
  const scope = scopeFor(session.credentials, vault);
  if (session.offline) return localCatalog(vault, await savedItems(scope));
  try { return await catalog(session.client, vault, signal); }
  catch (error) {
    if (!signal.aborted) {
      const reason = problem(error);
      if (reason.confirmed) await denyVault(scope, signal);
      else if (refusing(reason)) await markPending(scope);
    }
    throw error;
  }
}

export interface Access {
  client: Client; data: Catalog; scope: Scope; offline: boolean;
  lease?: AbortSignal;
  takeOpening?: (entry: Entry) => Promise<Note> | undefined;
}
type Rows = Awaited<ReturnType<typeof listing>>;
type Asset = StoredAsset & { handle: string };

export async function authorizedAsset(access: Access, path: string, signal: AbortSignal, presentation = false,
  manifest?: Promise<Rows>, remaining = Infinity): Promise<Asset> {
  const { scope, client, data, offline } = access;
  check(!offline, 'offline');
  if (presentation) presentationMime(path);
  const file = data.entries.find(e => e.kind === 'file' && e.path === path);
  const guard = beginEntryCheck(access.lease ?? signal, file);
  const rows = await (manifest ?? listing(client, 'blobs', scope.vault, signal));
  const { blob, verify } = resolveBlob(data, path, rows, presentation);
  const { kind, digest, limit: size } = verify;
  check(size <= remaining, 'limit');
  active(signal);
  let handle: string | undefined;
  if (await hasAsset(scope, blob, digest, path) && await client.canReuse(blob, signal)) {
    active(signal);
    try { handle = await openVerified(scope, blob, digest, path, kind); }
    catch (error) { if (problem(error).kind !== 'missing') throw error; }
  }
  active(signal);
  handle ??= await client.download(blob, verify, signal);
  try {
    active(signal);
    guard.authorize(blob);
  } catch (error) {
    await discard(handle);
    throw error;
  }
  return { blob, digest, size, path, kind, handle };
}

export async function localFile(scope: Scope, entry: Entry, path: string) {
  try { return await openSaved(scope, entry, path); }
  catch (error) {
    if (problem(error).kind === 'missing') throw new ReaderError('offline');
    throw error;
  }
}

// A missing row alone does not prove revocation. Ask only about a blob previously linked to this selection.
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
    if (reason.confirmed || reason.kind === 'session') throw error;
  }
  return false;
}

export async function cacheFile(access: Access, asset: StoredAsset) {
  const file = access.data.entries.find(e => e.kind === 'file' && e.path === asset.path);
  // Unregistered attachments have no document ID. ':' is outside the ID alphabet accepted for server entries.
  const entry: Entry = file ?? { kind: 'file', id: 'attachment:' + asset.blob, path: asset.path,
    name: asset.path.slice(asset.path.lastIndexOf('/') + 1) };
  if (!beginEntryCheck(access.lease, entry).available(asset.blob)) return;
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

// The file saved with a page stands in for one that is slow or fails. Only a refusal takes it away.
async function orSaved(fresh: Promise<string>, saved: () => Promise<string>, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<{ handle: string; old: boolean }>(resolve => {
    timer = setTimeout(() => { saved().then(handle => resolve({ handle, old: true }), () => {}); }, PATIENCE);
  });
  let used: { handle: string; old: boolean } | undefined;
  try {
    return used = await Promise.race([fresh.then(handle => ({ handle, old: false })), slow]);
  } catch (error) {
    if (signal.aborted || refusing(problem(error)) || problem(error).kind === 'session') throw error;
    return used = { handle: await saved().catch(() => { throw error; }), old: true };
  } finally {
    clearTimeout(timer);
    void slow.then(({ handle }) => { if (handle !== used?.handle) void discard(handle); });
  }
}

export interface PageFiles {
  // The server gave no usable file after the page got the saved one. A refusal still counts.
  failed: (error: unknown) => void;
  // Whether the page shows a saved file that can differ from the one on the server.
  old: (path: string, old: boolean) => void;
}

// Shared only for one page. Never use an attachment handle as a general vault URL.
export function pageAssets(access: Access, entry: Entry) {
  const manifest = pageManifest(access);
  return async (path: string, signal: AbortSignal, page?: PageFiles) => {
    const mime = presentationMime(path);
    async function content(handle: string) {
      try {
        active(signal);
        const base64 = await readAsset(handle);
        active(signal);
        return base64;
      } finally { await discard(handle); }
    }
    active(signal);
    if (access.offline) return { mime, base64: await content(await localFile(access.scope, entry, path)) };
    const fresh = authorizedAsset(access, path, signal, true, manifest(signal)).then(asset => {
      if (!signal.aborted) void cacheFile(access, asset).catch(() => {});
      return asset.handle;
    });
    const { handle, old } = await orSaved(fresh, () => localFile(access.scope, entry, path), signal);
    const shown = content(handle);
    if (old) {
      if (!signal.aborted) page?.old(path, true);
      void fresh.then(content).then(async base64 => {
        if (base64 === await shown) page?.old(path, false);
      }).catch(error => { if (!signal.aborted) page?.failed(error); });
    }
    return { mime, base64: await shown };
  };
}

// A failure of one request leaves open whether the server is there at all.
async function present({ client }: Access, reason: ReaderError, signal: AbortSignal) {
  if (['network', 'timeout'].includes(reason.kind) && !await answers(client, signal)) throw reason;
  active(signal);
}

// Keep temporary handles until the transaction has verified the complete selection.
export async function saveCopy(access: Access, entry: Entry, signal: AbortSignal, previous?: SavedItem,
  current?: Note | StoredAsset, publishText?: () => Promise<void>) {
  const { client, data, scope, offline } = access;
  check(!offline, 'offline');
  check(data.entries.includes(entry), 'missing');
  const guard = beginEntryCheck(signal, entry);
  guard.require();
  const owned: Asset[] = [];
  try {
    await rememberVault(scope, data.vault.name);
    active(signal);
    if (entry.kind === 'file') {
      let asset: StoredAsset;
      if (current && 'blob' in current && current.path === entry.path) asset = current;
      else {
        const fresh = await authorizedAsset(access, entry.path, signal);
        owned.push(fresh);
        asset = fresh;
      }
      guard.require(asset.blob);
      await putItem(scope, entry, null, [asset], Date.now(), false, true);
      return false;
    }
    const note = current && 'content' in current ? current : await readNote(client, data, entry, signal);
    guard.require();
    check(note.path === entry.path, 'missing');
    const deps = embedded(entry.path, note.content, data.entries);
    if (previous?.pending && deps.paths.size) {
      // The text is authorized now. A partial write leaves all previous
      // attachment links pending until individually verified, even on restart.
      await putItem(scope, entry, note.content, [], note.checkedAt, true, true);
      guard.require();
      await publishText?.();
    }
    let remaining = (deps.html ? 32 : 128) * 1024 * 1024;
    let partial = false;
    const assets: StoredAsset[] = [];
    let manifest: Promise<Rows> | undefined;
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
        manifest ??= listing(client, 'blobs', scope.vault, signal);
        await add(await authorizedAsset(access, path, signal, deps.html, manifest, remaining));
      } catch (error) {
        const reason = problem(error);
        if (reason.confirmed || ['session', 'cancelled', 'storage', 'version', 'deviceKey'].includes(reason.kind)) throw error;
        const old = previous?.assets.find(a => a.path === path);
        if (previous && !previous.pending && !refusing(reason)) {
          // Without a server the last copy stays whole. Otherwise the new text
          // is stored, with the attachment as it was saved before.
          await present(access, reason, signal);
          const handle = old && !old.pending && old.size <= remaining ? await openSaved(scope, entry, path).catch(() => undefined) : undefined;
          if (old && handle) { await add({ ...old, handle }); continue; }
        }
        partial = true;
        if (reason.revokedBlob) {
          await denyAsset(scope, reason.revokedBlob, signal);
          continue;
        }
        if (old && reason.kind === 'missing' && await checkMissing(access, old, signal)) continue;
        if (old) assets.push({ ...old, pending: true });
      }
    }
    guard.require();
    const verified = assets.filter(asset => guard.available(asset.blob));
    partial ||= deps.partial || verified.length !== assets.length;
    await putItem(scope, entry, note.content, verified, note.checkedAt, partial, true);
    return partial;
  } finally {
    await Promise.all(owned.map(asset => discard(asset.handle)));
  }
}

// An edited document keeps its last copy until the new one is stored.
// An unchanged legacy copy can need new attachments without losing access
// to its saved text. Respect the vault's download preference for this repair.
export function refreshQueue(items: SavedItem[], allowed: boolean, data: Catalog) {
  const edits = new Map(data.entries.map(entry => [entry.kind + ':' + entry.id, entry.updatedAt]));
  return items.filter(({ pending, entry }) => pending || (allowed && entry.longNoteAssets === false) ||
    edits.get(entry.kind + ':' + entry.id) !== entry.updatedAt);
}

export async function recheckSaved(access: Access, items: SavedItem[], signal: AbortSignal, priority?: Entry,
  changed?: () => Promise<void>, opening?: (entry: Entry, body: Promise<Note>) => void) {
  check(!access.offline, 'offline');
  const first = (item: SavedItem) => Number(item.entry.kind === priority?.kind && item.entry.id === priority.id);
  const rows = new Map(access.data.entries.map(e => [e.kind + ':' + e.id, e]));
  for (const item of [...items].sort((a, b) => first(b) - first(a))) {
    active(signal);
    const entry = rows.get(item.entry.kind + ':' + item.entry.id);
    try {
      if (!entry) {
        const previous = item.entry.kind === 'file' && item.assets[0];
        if (previous && await checkMissing(access, previous, signal)) await changed?.();
        continue;
      }
      // Hand the first online read to the mounting reader before any storage
      // await. Closing the reader must not cancel the vault's pending recheck.
      let current: Note | undefined;
      if (opening && entry.kind === 'note' && first(item)) {
        const guard = beginEntryCheck(signal, entry);
        const body = readNote(access.client, access.data, entry, signal).then(note => {
          guard.require();
          return note;
        });
        opening(entry, body);
        current = await body;
      }
      await saveCopy(access, entry, signal, item, current, changed);
    }
    catch (error) {
      active(signal);
      const reason = problem(error);
      if (reason.confirmed) await denyVault(access.scope, signal);
      if (reason.revokedBlob) {
        await denyAsset(access.scope, reason.revokedBlob, signal);
        await changed?.();
      }
      if (reason.kind === 'missing' && entry?.kind === 'file' && item.assets[0] &&
          await checkMissing(access, item.assets[0], signal)) await changed?.();
      // A busy file host concerns one file. A busy server concerns every document.
      if (reason.confirmed || reason.kind === 'session' || (reason.kind === 'busy' && entry?.kind !== 'file')) throw error;
      // One document that fails must not keep the others from their check, unless the server is gone.
      await present(access, reason, signal);
      if (!reason.revokedBlob && refusing(reason)) {
        await setPending(access.scope, item.entry);
        await changed?.();
      }
      continue;
    }
    active(signal);
    await changed?.();
  }
}
