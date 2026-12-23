import { discard } from '../src/platform/io';
import { embedded, presentationMime } from '../src/reader/assets';
import { ReaderError, type Reply } from '../src/server/client';
import {
  authorizedAsset, cacheFile, holdAccess, listVaults, loadCatalog, pageAssets, recheckSaved, refreshQueue, saveCopy, scopeFor,
} from '../src/storage/downloads';
import {
  clearVault, hasAsset, knownVaultIds, markAccountPending, markPending, openSaved, openVerified, putItem, readAsset, revokeAsset, savedItems, savedVaults, setPending,
  type SavedItem,
} from '../src/storage/library';
import { base, content, data, entry, mockServer, page, response, snapshot, update } from './fixtures';

jest.mock('../src/platform/io', () => ({ discard: jest.fn() }));
jest.mock('../src/storage/library', () => ({
  clearVault: jest.fn(), hasAsset: jest.fn(), openSaved: jest.fn(), openVerified: jest.fn(), putItem: jest.fn(),
  readAsset: jest.fn(), rememberVault: jest.fn(), revokeAsset: jest.fn(), savedItems: jest.fn(),
  savedVaults: jest.fn(), setPending: jest.fn(), markPending: jest.fn(), markAccountPending: jest.fn(), knownVaultIds: jest.fn(async () => []),
}));

const credentials = { base, account: 'one', email: 'reader@example.org', token: 'secret' };
const scope = scopeFor(credentials, data.vault);
const first: SavedItem = { entry, checkedAt: 1, bytes: 10, assets: [], partial: false, pending: false };
const second = { ...first, entry: data.entries[1]! };
const image = { id: 'image', sha256: 'a'.repeat(64), size: 32, relPath: 'attachments/test.png', docId: null };
const note = { content, path: entry.path, checkedAt: 100 };
const access = (server: ReturnType<typeof mockServer>) => ({ data, scope, client: server.client, offline: false });
beforeEach(() => { jest.resetAllMocks(); });

test('a download only follows render assets including local stylesheets, never a linked file, API or SDK', () => {
  expect([...embedded(entry.path, content).paths]).toEqual(['attachments/test.png']);
  const deps = embedded('Travel/View.html', '<script src="/__baalda/sdk.js"></script><img src="./Photo.png">' +
    '<a href="Private.pdf">File</a><link rel="stylesheet" href="css/page.css"><img src="https://x.example/a.jpg">' +
    '<script>baalda.notes.read("Private.md")</script><script src="../tabs.js"></script><img src="data:image/png,xyz">');
  deps.addStylesheet('Travel/css/page.css', '@font-face{src:url("../Font.woff2")}');
  expect([...deps.paths].sort()).toEqual(['Travel/Font.woff2', 'Travel/Photo.png', 'Travel/css/page.css', 'tabs.js']);
  expect(deps.partial).toBe(true);
  for (const path of ['../x.png', '.hidden/x.js', 'note.md', 'app.html', 'bad%2fimage.jpg', 'dir\\a.png']) {
    expect(() => presentationMime(path)).toThrow();
  }
});

test('a missing embedded image saves a searchable partial body and holds any old reference', async () => {
  const old = { blob: image.id, digest: image.sha256, path: image.relPath, size: 32, kind: 'image' as const };
  const server = mockServer(response({ blobs: [] }), response('<html>Gateway login</html>', 403));
  expect(await saveCopy(access(server), entry, server.signal, { ...first, assets: [old] }, note)).toBe(true);
  expect(putItem).toHaveBeenCalledWith(scope, entry, content, [{ ...old, pending: true }], 100, true, true);
  expect(server.requests.map(r => new URL(r.url).pathname)).toEqual([
    '/Personal/api/vaults/personal/blobs', '/Personal/api/blobs/image/url',
  ]);
  expect(revokeAsset).not.toHaveBeenCalled();
});

test('an authorized disk hit must match current blob, digest, scope, path and media kind', async () => {
  jest.mocked(hasAsset).mockResolvedValue(true);
  jest.mocked(openVerified).mockResolvedValue('temporary');
  const server = mockServer(response({ blobs: [image] }), response({ direct: false }));
  expect(await saveCopy(access(server), entry, server.signal, undefined, note)).toBe(false);
  expect(openVerified).toHaveBeenCalledWith(scope, 'image', image.sha256, image.relPath, 'image');
  expect(server.requests).toHaveLength(2);
  expect(server.requests[1]!.url).toContain('/blobs/image/url');
  expect(discard).toHaveBeenCalledWith('temporary');
  const rejected = mockServer(response({ blobs: [image] }), response({}, 403));
  await expect(authorizedAsset(access(rejected), image.relPath, rejected.signal)).rejects.toMatchObject({ kind: 'denied' });
  expect(openVerified).toHaveBeenCalledTimes(1);
});

test('an earlier download cannot restore a revoked image while Home is opening', async () => {
  const server = mockServer(response({ blobs: [image] }));
  const current = { ...access(server), lease: server.signal };
  let finish!: (handle: string) => void;
  const started = new Promise<void>(resolve => {
    jest.spyOn(server.client, 'download').mockImplementationOnce(() => new Promise(done => {
      finish = done;
      resolve();
    }));
  });
  const pending = saveCopy(current, entry, server.signal, first, note);
  await started;
  await holdAccess(scope, entry, new ReaderError('denied', 1000, false, image.id), server.signal);
  finish('earlier-image');
  await expect(pending).resolves.toBe(true);
  const asset = { path: image.relPath, blob: image.id, digest: image.sha256, kind: 'image' as const, size: image.size };
  await cacheFile(current, asset);
  expect(revokeAsset).toHaveBeenCalledWith(scope, image.id);
  expect(putItem).toHaveBeenCalledTimes(1);
  expect(putItem).toHaveBeenCalledWith(scope, entry, content, [], 100, true, true);
  expect(discard).toHaveBeenCalledWith('earlier-image');

  const fresh = mockServer(response({ blobs: [image] }));
  jest.spyOn(fresh.client, 'download').mockResolvedValue('new-image');
  await expect(saveCopy(access(fresh), entry, fresh.signal, first, note)).resolves.toBe(false);
  expect(putItem).toHaveBeenLastCalledWith(scope, entry, content, [{ ...asset, handle: 'new-image' }], 100, false, true);
});

test.each(['file', 'blob'])('a verified new PDF download can be saved again after a %s hold', async kind => {
  const file = data.entries[2]!;
  const pdf = { ...image, docId: file.id, relPath: file.path };
  const server = mockServer(response({ blobs: [pdf] }));
  const current = { ...access(server), lease: server.signal };
  const reason = kind === 'file' ? new ReaderError('missing') : new ReaderError('denied', 1000, false, pdf.id);
  await holdAccess(scope, file, reason, server.signal);
  jest.spyOn(server.client, 'download').mockResolvedValue('new-pdf');
  const verified = await authorizedAsset(current, file.path, server.signal);
  await saveCopy(current, file, server.signal, undefined, verified);
  expect(putItem).toHaveBeenCalledWith(scope, file, null, [verified], expect.any(Number), false, true);
});

test('an earlier file transfer cannot be opened or cached after revocation and renewed access', async () => {
  const file = data.entries[2]!;
  const pdf = { ...image, docId: file.id, relPath: file.path };
  const server = mockServer(response({ blobs: [pdf] }), response({ blobs: [pdf] }));
  const current = { ...access(server), lease: server.signal };
  let finish!: (handle: string) => void;
  const started = new Promise<void>(resolve => {
    jest.spyOn(server.client, 'download').mockImplementationOnce(() => new Promise(done => {
      finish = done;
      resolve();
    })).mockResolvedValueOnce('new-pdf');
  });
  const late = authorizedAsset(current, file.path, server.signal);
  await started;
  await holdAccess(scope, file, new ReaderError('denied', 1000, false, pdf.id), server.signal);
  const fresh = await authorizedAsset(current, file.path, server.signal);
  await cacheFile(current, fresh);
  finish('stale-pdf');
  await expect(late).rejects.toMatchObject({ kind: 'pending' });
  expect(discard).toHaveBeenCalledWith('stale-pdf');
  expect(putItem).toHaveBeenCalledTimes(1);
  expect(putItem).toHaveBeenCalledWith(scope, file, null, [fresh], expect.any(Number), false, false);
});

test('a page retries a failed listing, reuses a successful listing and never shares it across pages', async () => {
  const file = { ...response(new Uint8Array()), handle: 'temporary' };
  const direct = response({ direct: false });
  const server = mockServer(response({}, 503), response({ blobs: [image] }), direct, file, direct, file, response({ blobs: [] }));
  const session = access(server);
  const load = pageAssets(session, entry);
  jest.mocked(readAsset).mockResolvedValue('AA==');
  jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
  await expect(load(image.relPath, server.signal)).rejects.toMatchObject({ kind: 'busy' });
  await expect(load(image.relPath, server.signal)).resolves.toMatchObject({ mime: 'image/png' });
  await expect(load(image.relPath, server.signal)).resolves.toMatchObject({ mime: 'image/png' });
  await expect(pageAssets(session, entry)(image.relPath, server.signal)).rejects.toMatchObject({ kind: 'missing' });
  expect(server.requests.filter(r => new URL(r.url).pathname.endsWith('/blobs'))).toHaveLength(3);
  expect(discard).toHaveBeenCalledTimes(2);
});

test('a page keeps the file saved with it unless the server refuses it', async () => {
  jest.mocked(readAsset).mockResolvedValue('AA==');
  jest.mocked(openSaved).mockResolvedValue('kept');
  const away = mockServer(response({}, 503));
  await expect(pageAssets(access(away), entry)(image.relPath, away.signal)).resolves.toMatchObject({ base64: 'AA==' });
  expect(openSaved).toHaveBeenCalledWith(scope, entry, image.relPath);
  jest.mocked(openSaved).mockClear();
  const refused = mockServer(response({ blobs: [image] }), response({ error: 'Blob not found' }, 404));
  await expect(pageAssets(access(refused), entry)(image.relPath, refused.signal)).rejects.toMatchObject({ kind: 'denied' });
  expect(openSaved).not.toHaveBeenCalled();
});

test('a page uses the file saved with it while the server is slow', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(readAsset).mockResolvedValue('AA==');
    jest.mocked(openSaved).mockResolvedValue('kept');
    let finish = (_: Reply) => {};
    const server = mockServer(response({ blobs: [image] }), response({ direct: false }), new Promise<Reply>(resolve => { finish = resolve; }));
    const load = pageAssets(access(server), entry)(image.relPath, server.signal);
    await jest.advanceTimersByTimeAsync(5000);
    await expect(load).resolves.toMatchObject({ base64: 'AA==' });
    expect(readAsset).toHaveBeenCalledWith('kept');
    finish({ ...response(new Uint8Array()), handle: 'late' });
    await jest.advanceTimersByTimeAsync(0);
    expect(jest.mocked(discard).mock.calls).toEqual([['kept'], ['late']]);
  } finally { jest.useRealTimers(); }
});

test.each([
  ['a refusal', response({ error: 'Blob not found' }, 404), 'none', true],
  ['the same file', response({ direct: false }), 'same', false],
  ['a newer file', response({ direct: false }), 'newer', true],
])('a page that used its saved file learns about %s', async (_, reply, handle, old) => {
  jest.useFakeTimers();
  try {
    jest.mocked(readAsset).mockImplementation(async handle => handle === 'newer' ? 'BB==' : 'AA==');
    jest.mocked(openSaved).mockResolvedValue('kept');
    let finish = (_: Reply) => {};
    const server = mockServer(response({ blobs: [image] }), new Promise<Reply>(resolve => { finish = resolve; }),
      { ...response(new Uint8Array()), handle });
    const page = { failed: jest.fn(), old: jest.fn() };
    const load = pageAssets(access(server), entry)(image.relPath, server.signal, page);
    await jest.advanceTimersByTimeAsync(5000);
    await expect(load).resolves.toMatchObject({ base64: 'AA==' });
    expect(page.old.mock.calls).toEqual([[image.relPath, true]]);
    finish(reply);
    await jest.advanceTimersByTimeAsync(0);
    expect(page.old.mock.lastCall).toEqual([image.relPath, old]);
    expect(page.failed.mock.calls).toEqual(handle === 'none' ? [[expect.objectContaining({ kind: 'denied', revokedBlob: image.id })]] : []);
  } finally { jest.useRealTimers(); }
});

test('cancelling the first resource does not cancel the shared listing for another resource', async () => {
  const server = mockServer(response({ blobs: [image] }), response({ direct: false }),
    { ...response(new Uint8Array()), handle: 'image-handle' });
  const list = jest.spyOn(server.client, 'list');
  const load = pageAssets(access(server), entry);
  jest.mocked(readAsset).mockResolvedValue('AA==');
  const css = new AbortController();
  const results = Promise.allSettled([load('attachments/theme.css', css.signal), load(image.relPath, server.signal)]);
  css.abort();
  await expect(results).resolves.toMatchObject([
    { status: 'rejected', reason: { kind: 'cancelled' } },
    { status: 'fulfilled', value: { mime: 'image/png', base64: 'AA==' } },
  ]);
  expect(list).toHaveBeenCalledTimes(1);
  expect(discard).toHaveBeenCalledWith('image-handle');
});

test('the last cancellation aborts a listing and its late failure cannot evict a replacement', async () => {
  const server = mockServer(response({ blobs: [] }));
  let fail!: (error: Error) => void;
  const list = jest.spyOn(server.client, 'list').mockImplementationOnce(() =>
    new Promise((_, reject) => { fail = reject; }));
  const load = pageAssets(access(server), entry);
  const a = new AbortController(), b = new AbortController();
  const earlier = Promise.allSettled([load('a.css', a.signal), load('b.css', b.signal)]);
  const shared = list.mock.calls[0]![3];
  a.abort();
  const stillRunning = !shared.aborted;
  b.abort();
  const replacement = expect(load('c.css', server.signal)).rejects.toMatchObject({ kind: 'missing' });
  fail(new ReaderError('network'));
  await replacement;
  const cancelled = { status: 'rejected', reason: { kind: 'cancelled' } };
  await expect(earlier).resolves.toMatchObject([cancelled, cancelled]);
  expect(stillRunning).toBe(true);
  expect(shared.aborted).toBe(true);
  await expect(load('d.css', server.signal)).rejects.toMatchObject({ kind: 'missing' });
  expect(list).toHaveBeenCalledTimes(2);
});

test('offline relaunch filters pending copies and only opens assets attached to the selected page', async () => {
  const server = mockServer();
  const session = { ...access(server), credentials, server: { base, features: [] }, offline: true };
  jest.mocked(savedVaults).mockResolvedValue([data.vault]);
  jest.mocked(savedItems).mockResolvedValue([first, { ...second, pending: true }]);
  expect(await listVaults(session, server.signal)).toEqual([data.vault]);
  expect((await loadCatalog(session, data.vault, server.signal)).entries).toEqual([entry]);
  jest.mocked(openSaved).mockResolvedValue('protected');
  jest.mocked(readAsset).mockResolvedValue('AA==');
  const load = pageAssets(session, entry);
  await expect(load('theme.css', server.signal)).resolves.toEqual({ mime: 'text/css', base64: 'AA==' });
  expect(openSaved).toHaveBeenCalledWith(scope, entry, 'theme.css');
  expect(discard).toHaveBeenCalledWith('protected');
  await expect(load('secret.md', server.signal)).rejects.toThrow();
  await expect(saveCopy(session, entry, server.signal)).rejects.toMatchObject({ kind: 'offline' });
  expect(server.requests).toHaveLength(0);
});

test('reconnect prioritizes the open document, preserves a missing ID and rejects proxy denials without erasing', async () => {
  const server = mockServer(response(snapshot), response(page(update('new'), second.entry)), response('<html>', 403));
  await recheckSaved(access(server), [first, second, { ...first, entry: { ...entry, id: 'absent' } }], server.signal, second.entry);
  const ids = server.requests.filter(q => q.body).map(q => JSON.parse(q.body!).only);
  expect(ids).toEqual([['doc-2'], ['doc-1']]);
  expect(putItem).toHaveBeenCalledTimes(1);
  expect(clearVault).not.toHaveBeenCalled();
  await holdAccess(scope, entry, new ReaderError('denied'), server.signal);
  expect(setPending).toHaveBeenCalledWith(scope, entry);
  expect(clearVault).not.toHaveBeenCalled();
  const denied = mockServer(response({ code: 'not_a_member', error: 'Not a member of this vault' }, 403));
  await expect(recheckSaved(access(denied), [first], denied.signal)).rejects.toMatchObject({ confirmed: true });
  expect(clearVault).toHaveBeenCalledWith(scope);
});

test('session failures and interrupted downloads cannot commit or purge a saved selection', async () => {
  const server = mockServer(response({ error: 'Authentication required' }, 401));
  await expect(saveCopy(access(server), entry, server.signal, first, note)).rejects.toMatchObject({ kind: 'session' });
  const controller = new AbortController();
  controller.abort();
  await expect(saveCopy(access(server), entry, controller.signal, first, note)).rejects.toMatchObject({ kind: 'cancelled' });
  expect(putItem).not.toHaveBeenCalled();
  expect(clearVault).not.toHaveBeenCalled();
});

test('a vault denial blocks new writes from that check, including a late ordinary cache write', async () => {
  const server = mockServer();
  const current = { ...access(server), lease: server.signal };
  await holdAccess(scope, entry, new ReaderError('denied', 1000, true), server.signal);
  await cacheFile(current, { blob: image.id, digest: image.sha256, path: image.relPath, size: 32, kind: 'image' });
  await expect(saveCopy(current, entry, server.signal, undefined, { ...note, content: 'late' }))
    .rejects.toMatchObject({ kind: 'denied' });
  expect(putItem).not.toHaveBeenCalled();
  expect(clearVault).toHaveBeenCalledTimes(1);
});

test('a vault denial during the fallback check of a listed PDF invalidates the whole vault', async () => {
  const file = data.entries[2]!;
  const pdf: SavedItem = { ...first, entry: file, pending: true,
    assets: [{ path: file.path, blob: 'pdf', digest: image.sha256, size: 32, kind: 'pdf' }] };
  const server = mockServer(response({ blobs: [] }), response({ error: 'Not a member of this vault' }, 403));
  await expect(recheckSaved(access(server), [pdf], server.signal)).rejects.toMatchObject({ confirmed: true });
  expect(clearVault).toHaveBeenCalledWith(scope);
  expect(clearVault).toHaveBeenCalledTimes(1);
});

test.each([
  [403, { error: 'You do not have access to this attachment' }, true],
  [404, { error: 'Blob not found' }, true],
  [404, { error: 'Not found' }, false],
  [403, '<html>VPN sign in</html>', false],
] as const)('a missing PDF uses authenticated blob authorization before removal (%i, %j)', async (status, error, purge) => {
  const file = data.entries[2]!;
  const pdf: SavedItem = { ...first, entry: file, pending: true,
    assets: [{ path: file.path, blob: 'pdf', digest: image.sha256, size: 32, kind: 'pdf' }] };
  const server = mockServer(response(error, status));
  await recheckSaved({ ...access(server), data: { ...data, entries: [] } }, [pdf], server.signal);
  expect(server.requests[0]!.url).toContain('/api/blobs/pdf/url');
  expect(revokeAsset).toHaveBeenCalledTimes(purge ? 1 : 0);
  expect(clearVault).not.toHaveBeenCalled();
});

test('legacy repairs respect download preferences and unresolved images stay partial after retry', () => {
  const repair = { ...first, entry: { ...entry, longNoteAssets: false }, partial: true };
  const pending = { ...first, pending: true };
  expect(refreshQueue([first, pending, repair], false, data)).toEqual([pending]);
  expect(refreshQueue([first, pending, repair], true, data)).toEqual([pending, repair]);
  const edited = { ...data, entries: [{ ...entry, updatedAt: 9 }] };
  expect(refreshQueue([first], false, edited)).toEqual([first]);
  expect(embedded('a.md', '- [ ] task\n'.repeat(1100) + '\n![[missing.png]]').partial).toBe(true);
});

test('a lost connection keeps the last complete copy, and only a refusal suspends it', async () => {
  const old = { blob: image.id, digest: image.sha256, path: image.relPath, size: 32, kind: 'image' as const };
  const copy = { ...first, assets: [old] };
  const lost = mockServer(response({ blobs: [image] }), response({}, 502), response({}, 502));
  await expect(saveCopy(access(lost), entry, lost.signal, copy, note)).rejects.toMatchObject({ kind: 'network' });
  const gone = mockServer(response({}, 502), response({}, 502));
  await expect(recheckSaved(access(gone), [copy], gone.signal)).rejects.toMatchObject({ kind: 'network' });
  expect(putItem).not.toHaveBeenCalled();
  expect(setPending).not.toHaveBeenCalled();
  const refusal = mockServer(response({ ...snapshot, docs: 0 }));
  await recheckSaved(access(refusal), [copy], refusal.signal);
  expect(setPending).toHaveBeenCalledWith(scope, entry);
});

const healthy = [response({ ok: true, features: ['bootstrap-only'] }), response({ user: { id: 'reader' } })];

test('a document that fails does not keep the others from their check while the server answers', async () => {
  const file = { ...first, entry: data.entries[2]! };
  const blobs = response({ blobs: [{ ...image, docId: file.entry.id, relPath: file.entry.path }] });
  const server = mockServer(response({}, 500), ...healthy, blobs, response({ direct: false }), response({ error: 'Storage is away' }, 503),
    response(snapshot), response(page(update('second'), second.entry)));
  await recheckSaved(access(server), [first, file, second], server.signal);
  expect(jest.mocked(putItem).mock.calls.map(([, item, body]) => [item.id, body])).toEqual([[second.entry.id, 'second']]);
  expect(setPending).not.toHaveBeenCalled();
});

test('a full phone ends neither the check of the other copies nor the use of the old ones', async () => {
  jest.mocked(putItem).mockRejectedValueOnce(new ReaderError('storage'));
  const server = mockServer(response(snapshot), response(page(update('one'))), response(snapshot), response(page(update('two'), second.entry)));
  await recheckSaved(access(server), [first, second], server.signal);
  expect(putItem).toHaveBeenCalledTimes(2);
  expect(setPending).not.toHaveBeenCalled();
});

test.each([
  ['a vault without the plan', [response({ error: 'Needs a plan' }, 402)]],
  ['a file host that lost it', [response({ direct: true, url: 'https://files.example.org/x' }), response('', 404)]],
  ['a server error', [response({}, 500), ...healthy]],
  ['a page in place of the file', [response({ direct: true, url: 'https://files.example.org/x' }), new ReaderError('integrity')]],
])('new text is saved with the last copy of an attachment that fails (%s)', async (_, replies) => {
  const old = { blob: image.id, digest: image.sha256, path: image.relPath, size: 32, kind: 'image' as const };
  jest.mocked(openSaved).mockResolvedValue('last');
  const server = mockServer(response({ blobs: [image] }), ...replies);
  expect(await saveCopy(access(server), entry, server.signal, { ...first, assets: [old] }, note)).toBe(false);
  expect(openSaved).toHaveBeenCalledWith(scope, entry, old.path);
  expect(putItem).toHaveBeenCalledWith(scope, entry, content, [{ ...old, handle: 'last' }], 100, false, true);
  expect(discard).toHaveBeenCalledWith('last');
  // Without a last copy of the file, the text is still saved.
  const none = mockServer(response({ blobs: [image] }), ...replies);
  expect(await saveCopy(access(none), entry, none.signal, first, note)).toBe(true);
  expect(putItem).toHaveBeenLastCalledWith(scope, entry, content, [], 100, true, true);
});

test('a file host that does not deliver blocks no copy', async () => {
  const file = data.entries[2]!;
  const server = mockServer(response({ blobs: [{ ...image, docId: file.id, relPath: file.path }] }),
    response({ direct: true, url: 'https://files.example.org/x' }), response({}, 503));
  await recheckSaved(access(server), [{ ...first, entry: file }], server.signal);
  expect(server.requests).toHaveLength(3);
  expect(setPending).not.toHaveBeenCalled();
});

test.each([
  ['<html>Sign in</html>', 403, false], ['<html>Upgrade</html>', 426, false], ['<html>Not here</html>', 404, false], [{}, 502, false], ['', 302, false],
  [{ error: 'Unknown vault' }, 404, true], [{ error: 'No access' }, 403, true], [{ error: 'Update' }, 426, true],
])('only Baalda itself can suspend the copies of a vault or an account (%j, HTTP %d)', async (body, status, blocks) => {
  const session = (server: ReturnType<typeof mockServer>) => ({ credentials, client: server.client, server: { base, features: [] } });
  const vault = mockServer(...Array.from({ length: 3 }, () => response(body, status)));
  await expect(loadCatalog(session(vault), data.vault, vault.signal)).rejects.toThrow();
  expect(markPending).toHaveBeenCalledTimes(Number(blocks));
  const account = mockServer(response(body, status));
  await expect(listVaults(session(account), account.signal)).rejects.toThrow();
  expect(markAccountPending).toHaveBeenCalledTimes(Number(blocks));
});

test('copies from a vault that the server no longer lists are suspended', async () => {
  jest.mocked(knownVaultIds).mockResolvedValue([data.vault.id, 'removed']);
  const server = mockServer(response({ vaults: [data.vault] }));
  await listVaults({ credentials, client: server.client, server: { base, features: [] } }, server.signal);
  expect(jest.mocked(markPending).mock.calls).toEqual([[{ base, account: 'one', vault: 'removed' }]]);
});
