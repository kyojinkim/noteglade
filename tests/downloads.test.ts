import { discard } from '../src/platform/io';
import { embedded, presentationMime } from '../src/reader/assets';
import { ReaderError, type Reply } from '../src/server/client';
import {
  authorizedAsset, behind, cacheFile, holdAccess, lacksSpace, listVaults, loadCatalog, localFile, pageAssets, recheckSaved, refreshQueue, saveCopy, scopeFor,
} from '../src/storage/downloads';
import { beginEntryCheck, reconcileSaved, watchHolds, watchVault } from '../src/storage/access';
import {
  clearVault, hasAsset, knownVaultIds, markAccountPending, markPending, openSaved, openVerified, putItem, readAsset, rememberVault, revokeAsset, savedItems, savedVaults, setPending,
  type SavedItem, type StoredAsset,
} from '../src/storage/library';
import { lastVaultHome } from '../src/storage/secrets';
import type { Entry } from '../src/server/catalog';
import { assetOf, documentAt, standsIn, targetOf } from '../src/viewers/links';
import { base, content, linked, data, entry, mockServer, opened, page, response, snapshot, update } from './fixtures';

jest.mock('../src/platform/io', () => ({ discard: jest.fn() }));
jest.mock('../src/storage/secrets', () => ({ lastVaultHome: jest.fn() }));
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
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(lastVaultHome).mockResolvedValue(undefined);
});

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

test.each([true, false])('an unlisted image leaves its old reference as it was (held: %s) unless the server refuses the file', async pending => {
  const old = { blob: image.id, digest: image.sha256, path: image.relPath, size: 32, kind: 'image' as const };
  const previous = { ...first, pending, assets: [old] };
  jest.mocked(savedItems).mockResolvedValue([previous]);
  jest.mocked(openSaved).mockResolvedValue(opened('last', old.blob, old.digest));
  const server = mockServer(response({ blobs: [] }), response('<html>Gateway login</html>', 403));
  expect(await saveCopy(access(server), entry, server.signal, previous, note)).toBe(pending);
  expect(putItem).toHaveBeenLastCalledWith(scope, { ...entry, wiki: linked }, content, [pending ? { ...old, pending } : { ...old, handle: 'last' }], 100, pending, true);
  expect(server.requests.map(r => new URL(r.url).pathname)).toEqual([
    '/Personal/api/vaults/personal/blobs', '/Personal/api/blobs/image/url',
  ]);
  expect(revokeAsset).not.toHaveBeenCalled();
  const gone = mockServer(response({ blobs: [] }), response({ error: 'Blob not found' }, 404));
  expect(await saveCopy(access(gone), entry, gone.signal, previous, note)).toBe(true);
  expect(putItem).toHaveBeenLastCalledWith(scope, { ...entry, wiki: linked }, content, [], 100, true, true);
  expect(revokeAsset).toHaveBeenCalledWith(scope, old.blob);
});

test('a copy that lacks something is checked again at a return or a pull, whatever kept it away', async () => {
  const copy = { ...first, partial: true };
  expect(refreshQueue([first], true, data)).toEqual([]);
  expect(refreshQueue([copy], true, data)).toEqual([copy]);
  // The user turned the downloads off. Then only what the copy keeps hidden is asked about: it is no new download.
  expect(refreshQueue([copy], false, data)).toEqual([]);
  const hidden = { ...copy, assets: [{ path: image.relPath, blob: image.id, digest: image.sha256, size: 32, kind: 'image' as const, pending: true }] };
  expect(refreshQueue([hidden], false, data)).toEqual([hidden]);
  // The storage says what a check left: no answer, a refusal, a file that is too large, a name that leads nowhere.
  for (const answers of [[response('<html>Gateway login</html>', 403)], [response({ error: 'You do not have access to this attachment' }, 403)]]) {
    const server = mockServer(response({ blobs: [image] }), ...answers);
    expect(await saveCopy(access(server), entry, server.signal, undefined, note)).toBe(true);
    expect(jest.mocked(putItem).mock.calls.at(-1)![5]).toBe(true);
  }
});

test('a file that is briefly missing or twice in the list keeps its copy', async () => {
  const file = data.entries[2]!, listed = { ...image, docId: file.id, relPath: file.path };
  const copy: SavedItem = { ...first, entry: file, assets: [{ path: file.path, blob: 'pdf', digest: image.sha256, size: 32, kind: 'pdf' }] };
  jest.mocked(savedItems).mockResolvedValue([copy]);
  for (const blobs of [[], [listed, { ...listed, id: 'replaced' }], [{ ...listed, status: 'pending' }]]) {
    const server = mockServer(response({ blobs }), response({ direct: false }));
    await recheckSaved(access(server), [copy], server.signal);
    expect(new URL(server.requests[1]!.url).pathname).toBe('/Personal/api/blobs/pdf/url');
  }
  expect(setPending).not.toHaveBeenCalled();
  expect(revokeAsset).not.toHaveBeenCalled();
});

test('a refused version is deleted once', async () => {
  const file = data.entries[2]!;
  const copy: SavedItem = { ...first, entry: file, assets: [{ path: file.path, blob: 'pdf', digest: image.sha256, size: 32, kind: 'pdf' }] };
  jest.mocked(savedItems).mockResolvedValue([copy]);
  const server = mockServer(response({ blobs: [] }), response({ error: 'Blob not found' }, 404));
  await recheckSaved(access(server), [copy], server.signal);
  expect(jest.mocked(revokeAsset).mock.calls).toEqual([[scope, 'pdf']]);
});

test('a file that is opened from the phone after its reader closed is discarded', async () => {
  const reader = new AbortController();
  jest.mocked(hasAsset).mockResolvedValue(true);
  jest.mocked(openVerified).mockImplementation(async () => { reader.abort(); return 'temporary'; });
  const server = mockServer(response({ blobs: [image] }), response({ direct: false }));
  await expect(authorizedAsset(access(server), { path: image.relPath }, reader.signal)).rejects.toMatchObject({ kind: 'cancelled' });
  expect(discard).toHaveBeenCalledWith('temporary');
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
  await expect(authorizedAsset(access(rejected), { path: image.relPath }, rejected.signal)).rejects.toMatchObject({ kind: 'denied' });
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
  expect(putItem).toHaveBeenCalledWith(scope, { ...entry, wiki: linked }, content, [], 100, true, true);
  expect(discard).toHaveBeenCalledWith('earlier-image');

  const fresh = mockServer(response({ blobs: [image] }));
  jest.spyOn(fresh.client, 'download').mockResolvedValue('new-image');
  await expect(saveCopy(access(fresh), entry, fresh.signal, first, note)).resolves.toBe(false);
  expect(putItem).toHaveBeenLastCalledWith(scope, { ...entry, wiki: linked }, content, [{ ...asset, handle: 'new-image' }], 100, false, true);
});

test.each(['file', 'blob'])('a verified new PDF download can be saved again after a %s hold', async kind => {
  const file = data.entries[2]!;
  const pdf = { ...image, docId: file.id, relPath: file.path };
  const server = mockServer(response({ blobs: [pdf] }));
  const current = { ...access(server), lease: server.signal };
  const reason = kind === 'file' ? new ReaderError('missing') : new ReaderError('denied', 1000, false, pdf.id);
  await holdAccess(scope, file, reason, server.signal);
  expect(jest.mocked(setPending).mock.calls).toEqual(kind === 'file' ? [[scope, 'file', [file.id]]] : []);
  jest.spyOn(server.client, 'download').mockResolvedValue('new-pdf');
  const verified = await authorizedAsset(current, targetOf(file), server.signal);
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
  const late = authorizedAsset(current, targetOf(file), server.signal);
  await started;
  await holdAccess(scope, file, new ReaderError('denied', 1000, false, pdf.id), server.signal);
  const fresh = await authorizedAsset(current, targetOf(file), server.signal);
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
  jest.mocked(savedItems).mockResolvedValue([]);
  await expect(load(image.relPath, server.signal)).rejects.toMatchObject({ kind: 'busy' });
  await expect(load(image.relPath, server.signal)).resolves.toMatchObject({ mime: 'image/png' });
  await expect(load(image.relPath, server.signal)).resolves.toMatchObject({ mime: 'image/png' });
  await expect(pageAssets(session, entry)(image.relPath, server.signal)).rejects.toMatchObject({ kind: 'unlisted' });
  expect(server.requests.filter(r => new URL(r.url).pathname.endsWith('/blobs'))).toHaveLength(3);
  expect(discard).toHaveBeenCalledTimes(2);
});

test.each(['the same', 'another'])('a page keeps the file saved with it unless the server refuses %s version', async version => {
  jest.mocked(readAsset).mockResolvedValue('AA==');
  jest.mocked(openSaved).mockResolvedValue(opened('kept', version === 'the same' ? image.id : 'last'));
  const away = mockServer(response({}, 503));
  await expect(pageAssets(access(away), entry)(image.relPath, away.signal)).resolves.toMatchObject({ base64: 'AA==' });
  expect(openSaved).toHaveBeenCalledWith(scope, entry, image.relPath);
  const refused = mockServer(response({ blobs: [image] }), response({ error: 'Blob not found' }, 404));
  const page = { failed: jest.fn(), given: jest.fn(), saved: jest.fn(), confirmed: jest.fn() };
  const load = pageAssets(access(refused), entry)(image.relPath, refused.signal, page);
  if (version === 'the same') {
    await expect(load).rejects.toMatchObject({ kind: 'denied', revokedBlob: image.id });
    expect(page.given).not.toHaveBeenCalled();
    return;
  }
  await (await load).rest;
  expect(page.given.mock.calls).toEqual([[['blob:last']]]);
  expect(page.saved).toHaveBeenCalledWith(image.relPath);
  // The refusal still counts for the version that it is about, once.
  expect(page.failed.mock.calls).toEqual([[expect.objectContaining({ revokedBlob: image.id })]]);
});

test.each([
  ['the same document', 'pic', true], ['another document', 'other', false],
])('a page gets the file saved with it at the path that the file left, when it is %s', async (_, id, stands) => {
  const moved = { kind: 'file' as const, id, path: 'attachments/new.png', name: 'new.png' };
  const copy = { ...first, assets: [{ path: image.relPath, file: 'pic', blob: 'last', digest: image.sha256, size: 32, kind: 'image' as const }] };
  jest.mocked(savedItems).mockResolvedValue([copy]);
  jest.mocked(readAsset).mockResolvedValue('AA==');
  jest.mocked(openSaved).mockImplementation(async (_, __, path) => {
    if (path !== image.relPath) throw new ReaderError('missing');
    return { ...opened('kept'), file: 'pic' } as never;
  });
  const away = mockServer(response({}, 503));
  const load = pageAssets({ ...access(away), data: { ...data, entries: [...data.entries, moved] } }, entry)(moved.path, away.signal);
  if (stands) await expect(load).resolves.toMatchObject({ base64: 'AA==' });
  else await expect(load).rejects.toMatchObject({ kind: 'busy' });
});

test('a page that closes while its saved file is read still tells what the server refused', async () => {
  const leave = new AbortController();
  jest.mocked(openSaved).mockImplementation(async () => { leave.abort(); return opened('kept', image.id); });
  const { client } = mockServer(response({ blobs: [image] }), response({ error: 'Blob not found' }, 404));
  const page = { failed: jest.fn(), given: jest.fn(), saved: jest.fn(), confirmed: jest.fn() };
  await expect(pageAssets({ ...access({ client } as never), client }, entry)(image.relPath, leave.signal, page)).rejects.toBeTruthy();
  expect(page.failed).toHaveBeenCalledWith(expect.objectContaining({ revokedBlob: image.id }));
});

test('a refusal of the page itself does not bring its saved file', async () => {
  jest.mocked(readAsset).mockResolvedValue('AA==');
  jest.mocked(openSaved).mockResolvedValue(opened('kept'));
  const refused = mockServer(response({ error: 'Unknown vault' }, 404));
  await expect(pageAssets(access(refused), entry)(image.relPath, refused.signal)).rejects.toMatchObject({ kind: 'vault' });
  expect(openSaved).not.toHaveBeenCalled();
});

test('the file on screen is saved although the name of its vault could not be stored', async () => {
  const file = data.entries.find(item => item.kind === 'file')!;
  const shown = { path: file.path, blob: 'last', digest: image.sha256, size: 32, kind: 'pdf' as const, handle: 'shown' };
  jest.mocked(rememberVault).mockRejectedValue(new ReaderError('storage'));
  const server = mockServer();
  expect(await saveCopy(access(server), file, server.signal, undefined, shown)).toBe(false);
  expect(putItem).toHaveBeenCalledWith(scope, file, null, [shown], expect.any(Number), false, true);
  jest.mocked(putItem).mockRejectedValue(new ReaderError('storage'));
  await expect(saveCopy(access(server), file, server.signal, undefined, shown)).rejects.toMatchObject({ kind: 'storage' });
});

test.each(['storage', 'full'] as const)('a disk that fails (%s) leaves the copy of a note as it is', async kind => {
  const saved = { ...first, assets: [{ path: image.relPath, blob: 'last', digest: image.sha256, size: 32, kind: 'image' as const }] };
  jest.mocked(openSaved).mockRejectedValue(new ReaderError(kind));
  const server = mockServer(response({ blobs: [image] }), response({ direct: false }), new ReaderError('media'));
  await expect(saveCopy(access(server), entry, server.signal, saved, note)).rejects.toMatchObject({ kind });
  expect(putItem).not.toHaveBeenCalled();
});

test('an attachment that does not fit on the phone leaves the copy of its note as it is', async () => {
  const server = mockServer(response({ blobs: [image] }), new ReaderError('full'));
  await expect(saveCopy(access(server), entry, server.signal, first, note)).rejects.toMatchObject({ kind: 'full' });
  expect(putItem).not.toHaveBeenCalled();
});

test.each([['full', true], ['storage', false]] as const)('a check that cannot store a copy (%s) tells whether space is missing, until one is stored', async (kind, full) => {
  const other = { ...first, entry: { ...entry, id: 'other', path: 'Other.md', name: 'Other.md' } };
  const server = mockServer(), all = { ...access(server), data: { ...data, entries: [...data.entries, other.entry] } };
  const answer = jest.spyOn(server.client, 'snapshot').mockResolvedValue(snapshot);
  jest.spyOn(server.client, 'page').mockImplementation(async () => response(page()));
  const short = () => [first, other].map(item => lacksSpace(all.scope, item));
  jest.mocked(putItem).mockRejectedValueOnce(new ReaderError(kind));
  await recheckSaved(all, [first], server.signal);
  expect(short()).toEqual([full, false]);
  // This check gets no answer about the copy that can be read.
  answer.mockRejectedValueOnce(new ReaderError('invalid'));
  await recheckSaved(all, [first], server.signal).catch(() => {});
  expect(short()).toEqual([full, false]);
  jest.mocked(putItem).mockResolvedValue(undefined);
  await recheckSaved(all, [first, other], server.signal);
  expect(short()).toEqual([false, false]);
});

test.each([
  ['is gone', [], []],
  ['is refused', data.entries, [new ReaderError('denied')]],
  ['is not listed any more', data.entries, [new ReaderError('unlisted')]],
  ['is too large now', data.entries, [new ReaderError('limit')]],
] as const)('space is no longer missing for a document that %s', async (_, entries, answers) => {
  const check = async (entries: readonly Entry[], reply?: Reply | Error) => {
    const server = mockServer();
    jest.spyOn(server.client, 'snapshot').mockResolvedValue(snapshot);
    jest.spyOn(server.client, 'page').mockImplementation(async () => { if (reply instanceof Error || !reply) throw reply; return reply; });
    await recheckSaved({ ...access(server), data: { ...data, entries: [...entries] } }, [first], server.signal);
    return lacksSpace(scope, first);
  };
  jest.mocked(putItem).mockRejectedValueOnce(new ReaderError('full'));
  expect(await check(data.entries, response(page()))).toBe(true);
  expect(await check(entries, ...answers)).toBe(false);
});

describe('a file that cannot be shown, on the server and in a copy from version 0.0.1', () => {
  const asset = { path: image.relPath, blob: image.id, digest: image.sha256, size: 32, kind: 'image' as const };
  const picture = { kind: 'file' as const, id: 'photo', path: image.relPath, name: 'test.png' };
  const listed = { ...data, entries: [...data.entries, picture] };
  // The storage has the bytes and does not open them. Then the file comes again, and cannot be shown either.
  const file = [response({ blobs: [{ ...image, docId: picture.id }] }), response({ direct: false }), response({ direct: false }), new ReaderError('media')];
  beforeEach(() => {
    jest.mocked(hasAsset).mockResolvedValue(true);
    jest.mocked(openVerified).mockRejectedValue(new ReaderError('missing'));
    jest.mocked(putItem).mockResolvedValue(undefined);
  });
  const recheck = (server: ReturnType<typeof mockServer>, copy: SavedItem, catalog = listed, changed?: () => Promise<void>) => {
    jest.mocked(savedItems).mockResolvedValue([copy]);
    return recheckSaved({ ...access(server), data: catalog }, [copy], server.signal, undefined, changed);
  };

  test('leaves its note partly saved, is loaded once in a session, and is replaced when it is repaired', async () => {
    let kept: SavedItem = { ...first, assets: [asset] };
    jest.mocked(hasAsset).mockImplementation(async (_, blob) => blob === asset.blob);
    jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
    jest.mocked(putItem).mockImplementation(async (_, entry, body, assets, checkedAt, partial = false) => {
      kept = { ...kept, entry, assets: [...assets], checkedAt, partial };
    });
    const server = mockServer(), load = jest.spyOn(server.client, 'download').mockRejectedValue(new ReaderError('media'));
    const ask = jest.spyOn(server.client, 'canReuse').mockResolvedValue(true);
    jest.spyOn(server.client, 'snapshot').mockResolvedValue(snapshot);
    jest.spyOn(server.client, 'page').mockImplementation(async () => response(page()));
    // An image that was dropped into a note is no document of its own.
    const list = jest.spyOn(server.client, 'list').mockResolvedValue({ blobs: [image] });
    await recheckSaved(access(server), [kept], server.signal);
    expect(kept).toMatchObject({ partial: true, assets: [{ ...asset, pending: true }] });
    // The next returns to the app, while nothing new is downloaded.
    expect(refreshQueue([kept], false, data)).toEqual([kept]);
    ask.mockClear();
    await recheckSaved(access(server), [kept], server.signal);
    expect(load).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledTimes(1);
    list.mockResolvedValue({ blobs: [{ ...image, id: 'repaired' }] });
    load.mockResolvedValue('handle');
    expect(refreshQueue([kept], false, data)).toEqual([kept]);
    await recheckSaved(access(server), [kept], server.signal);
    expect(kept).toMatchObject({ partial: false, assets: [{ blob: 'repaired' }] });
  });

  test('is not called saved, and the same version is loaded once in a session', async () => {
    jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
    const copy: SavedItem = { ...first, entry: picture, assets: [asset] }, changed = jest.fn(async () => {});
    const server = mockServer(...file, file[0]!, file[1]!, response({ blobs: [{ ...image, id: 'new', docId: picture.id }] }), response({ direct: false }), new ReaderError('media'));
    const load = jest.spyOn(server.client, 'download');
    await recheck(server, copy, listed, changed);
    expect(jest.mocked(putItem).mock.calls).toEqual([[scope, picture, null, [], copy.checkedAt, true, true]]);
    expect(changed).toHaveBeenCalledTimes(1);
    const marked = { ...copy, assets: [], partial: true };
    jest.mocked(hasAsset).mockResolvedValue(false);
    // The server is asked whether it still gives the file. Another version of it is tried.
    for (const count of [1, 2]) {
      await recheck(server, marked, listed, changed);
      expect(load).toHaveBeenCalledTimes(count);
    }
    expect(putItem).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test.each([['an older server that only gives the file', picture.path, 1], ['the right name', 'attachments/test.pdf', 2]])(
    'is loaded again only when that can help: %s', async (_, path, count) => {
      const marked: SavedItem = { ...first, entry: picture, assets: [], partial: true }, live = { ...picture, path };
      jest.mocked(hasAsset).mockResolvedValue(false);
      const missing = response({ error: 'Not found' }, 404);
      const server = mockServer(file[0]!, missing, new ReaderError('media'), file[0]!, missing, { ...response(new Uint8Array()), handle: 'pdf' });
      const load = jest.spyOn(server.client, 'download');
      await recheck(server, marked);
      await recheck(server, marked, { ...data, entries: [...data.entries, live] });
      expect(load).toHaveBeenCalledTimes(count);
      expect(putItem).toHaveBeenCalledTimes(count - 1);
    });

  // Every copy is checked at the start of the app and after a reconnect.
  test.each(['a file', 'a note'])('is marked at the next check of every copy when the phone was full (%s)', async what => {
    let kept: SavedItem = { ...first, entry: what === 'a file' ? picture : entry, assets: [asset] }, full = true;
    jest.mocked(savedItems).mockImplementation(async () => [kept]);
    jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
    jest.mocked(putItem).mockImplementation(async (_, entry, body, assets, checkedAt, partial = false) => {
      if (full) throw new ReaderError('storage');
      kept = { ...kept, entry, assets: [...assets], checkedAt, partial };
    });
    const server = mockServer(), load = jest.spyOn(server.client, 'download').mockRejectedValue(new ReaderError('media'));
    jest.spyOn(server.client, 'canReuse').mockResolvedValue(true);
    jest.spyOn(server.client, 'snapshot').mockResolvedValue(snapshot);
    jest.spyOn(server.client, 'page').mockImplementation(async () => response(page()));
    jest.spyOn(server.client, 'list').mockResolvedValue({ blobs: [{ ...image, docId: picture.id }] });
    const all = { ...access(server), data: listed };
    await recheckSaved(all, [kept], server.signal);
    expect(kept.partial).toBe(false);
    full = false;
    await recheckSaved(all, [kept], server.signal);
    expect(kept.partial).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('is still asked for, so that a refusal counts', async () => {
    const marked: SavedItem = { ...first, entry: picture, assets: [], partial: true };
    jest.mocked(hasAsset).mockResolvedValue(false);
    const server = mockServer(file[0]!, ...file.slice(2), file[0]!, response({ error: 'Blob not found' }, 404));
    await recheck(server, marked);
    await recheck(server, marked);
    expect(revokeAsset).toHaveBeenCalledWith(scope, image.id);
  });

  test('does not come back after the check of a note deleted it', async () => {
    const old = { ...asset, file: picture.id, blob: 'old' }, copy: SavedItem = { ...first, entry: picture, assets: [old] };
    const server = mockServer(response(snapshot), response(page()), response({ blobs: [] }), response({ error: 'Blob not found' }, 404), file[0]!, ...file.slice(2));
    jest.mocked(hasAsset).mockResolvedValue(false);
    jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
    let kept = [copy];
    jest.mocked(savedItems).mockImplementation(async () => kept);
    jest.mocked(revokeAsset).mockImplementationOnce(async () => { kept = []; });
    await recheckSaved({ ...access(server), data: listed }, [{ ...first, assets: [old] }, copy], server.signal, entry);
    expect(revokeAsset).toHaveBeenCalledWith(scope, old.blob);
    expect(server.requests).toHaveLength(7);
    expect(jest.mocked(putItem).mock.calls.map(call => call[1].id)).toEqual([entry.id]);
  });

  test('does not come back after the server refused the saved version', async () => {
    const old = { ...asset, blob: 'old' }, server = mockServer(file[0]!);
    jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
    jest.mocked(hasAsset).mockResolvedValue(false);
    jest.spyOn(server.client, 'download').mockImplementation(async () => {
      await holdAccess(scope, picture, new ReaderError('denied', 1000, false, old.blob), server.signal);
      throw new ReaderError('media');
    });
    await recheck(server, { ...first, entry: picture, assets: [old] });
    expect(revokeAsset).toHaveBeenCalledWith(scope, old.blob);
    expect(putItem).not.toHaveBeenCalled();
  });

  test('is listed again after it was away', async () => {
    const marked: SavedItem = { ...first, entry: picture, assets: [], partial: true, pending: true };
    jest.mocked(savedItems).mockResolvedValue([marked]);
    jest.mocked(hasAsset).mockResolvedValue(false);
    const server = mockServer(file[0]!, ...file.slice(2));
    await reconcileSaved(scope, 'file', [], server.signal);
    expect(refreshQueue([marked], true, listed)).toEqual([marked]);
    // A version that can be shown may come, also while nothing new is downloaded.
    expect(refreshQueue([{ ...marked, pending: false }], false, listed)).toHaveLength(1);
    await recheck(server, marked);
    expect(jest.mocked(putItem).mock.calls).toEqual([[scope, picture, null, [], marked.checkedAt, true, true]]);
  });

  // The same bytes can be a good file under the name that the document had before.
  test.each([['image', 'image', true], ['another version', 'image', false], ['image', 'pdf', false]] as const)('is found also when the copy is hidden (it has: %s, as %s)', async (blob, kind, same) => {
    // An earlier check got no answer, so the storage does not open it for the app.
    const held = { ...asset, blob, kind, pending: true }, broken = new ReaderError('missing');
    jest.mocked(openSaved).mockRejectedValue(broken);
    jest.mocked(hasAsset).mockResolvedValue(same);
    const files = () => same ? file : [file[0]!, ...file.slice(2)];
    const again = mockServer(...files()), copy: SavedItem = { ...first, entry: picture, assets: [held], partial: true, pending: true };
    await recheck(again, copy);
    expect(jest.mocked(putItem).mock.calls).toEqual(same ? [[scope, picture, null, [], copy.checkedAt, true, true]] : []);
  });

  test.each([[false, 'Moved.png', undefined], [true, 'Moved.png', undefined], [true, picture.path, 9]])(
    'follows its document (marked before: %s, %s)', async (partial, path, updatedAt) => {
      const live = { ...picture, path, updatedAt }, next = { ...data, entries: [...data.entries, live] };
      jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
      const copy: SavedItem = { ...first, entry: picture, partial, assets: partial ? [] : [asset] };
      expect(refreshQueue([copy], true, next)).toEqual([copy]);
      jest.mocked(hasAsset).mockResolvedValue(!partial);
      const server = mockServer(...partial ? [file[0]!, ...file.slice(2)] : file);
      await recheck(server, copy, next);
      expect(jest.mocked(putItem).mock.calls).toEqual([[scope, live, null, [], copy.checkedAt, true, true]]);
    });

  test('does not come back after a refusal deleted it', async () => {
    const server = mockServer(...file), copy = { ...first, entry: picture, assets: [asset] };
    jest.mocked(openSaved).mockImplementation(async () => {
      await holdAccess(scope, entry, new ReaderError('denied', 1000, true), server.signal);
      throw new ReaderError('missing');
    });
    await recheck(server, copy).catch(() => {});
    expect(clearVault).toHaveBeenCalledTimes(1);
    expect(putItem).not.toHaveBeenCalled();
  });

  test.each(['opens', 'full'])('leaves the copy as it was when it %s', async state => {
    if (state === 'opens') jest.mocked(openSaved).mockResolvedValue(opened('kept'));
    else {
      jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
      jest.mocked(putItem).mockRejectedValue(new ReaderError('storage'));
    }
    const changed = jest.fn(async () => {}), server = mockServer(...file);
    await recheck(server, { ...first, entry: picture, assets: [asset] }, listed, changed);
    expect(changed).not.toHaveBeenCalled();
    if (state === 'opens') {
      expect(putItem).not.toHaveBeenCalled();
      expect(discard).toHaveBeenCalledWith('kept');
    }
  });
});

test('a page uses the file saved with it while the server is slow', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(readAsset).mockResolvedValue('AA==');
    jest.mocked(openSaved).mockResolvedValue(opened('kept'));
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
    jest.mocked(openSaved).mockResolvedValue(opened('kept'));
    let finish = (_: Reply) => {};
    const server = mockServer(response({ blobs: [image] }), new Promise<Reply>(resolve => { finish = resolve; }),
      { ...response(new Uint8Array()), handle });
    const page = { failed: jest.fn(), given: jest.fn(), saved: jest.fn(), confirmed: jest.fn() };
    const load = pageAssets(access(server), entry)(image.relPath, server.signal, page);
    await jest.advanceTimersByTimeAsync(5000);
    await expect(load).resolves.toMatchObject({ base64: 'AA==' });
    expect(page.saved.mock.calls).toEqual([[image.relPath]]);
    expect(page.given.mock.calls).toEqual([[['blob:last']]]);
    finish(reply);
    await jest.advanceTimersByTimeAsync(0);
    expect(page.confirmed.mock.calls).toEqual(old ? [] : [[image.relPath]]);
    expect(page.failed.mock.calls).toEqual(handle === 'none' ? [[expect.objectContaining({ kind: 'denied', revokedBlob: image.id })]] : []);
  } finally { jest.useRealTimers(); }
});

test('a page waits for the server when its saved file cannot be read', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(readAsset).mockImplementation(async handle => {
      if (handle === 'kept') throw new ReaderError('storage');
      return 'BB==';
    });
    jest.mocked(openSaved).mockResolvedValue(opened('kept'));
    let finish = (_: Reply) => {};
    const server = mockServer(response({ blobs: [image] }), response({ direct: false }), new Promise<Reply>(resolve => { finish = resolve; }));
    const page = { failed: jest.fn(), given: jest.fn(), saved: jest.fn(), confirmed: jest.fn() }, done = jest.fn();
    const load = pageAssets(access(server), entry)(image.relPath, server.signal, page).finally(done);
    await jest.advanceTimersByTimeAsync(5000);
    expect(discard).toHaveBeenCalledWith('kept');
    expect(done).not.toHaveBeenCalled();
    finish({ ...response(new Uint8Array()), handle: 'late' });
    await expect(load).resolves.toEqual({ mime: 'image/png', base64: 'BB==' });
    expect(page.saved).not.toHaveBeenCalled();
    expect(page.given.mock.calls).toEqual([[['blob:' + image.id]]]);
  } finally { jest.useRealTimers(); }
});

test('a page does not get a saved file that the server refuses while it is read', async () => {
  const lease = new AbortController();
  jest.mocked(openSaved).mockResolvedValue(opened('kept'));
  jest.mocked(readAsset).mockImplementation(async () => {
    await holdAccess(scope, entry, new ReaderError('denied', 1000, false, 'last'), lease.signal);
    return 'AA==';
  });
  const server = mockServer(response({}, 503));
  await expect(pageAssets({ ...access(server), lease: lease.signal }, entry)(image.relPath, server.signal)).rejects.toThrow();
  expect(discard).toHaveBeenCalledWith('kept');
});

test.each([['a document', false], ['no document', true]])(
  'a saved file from an older version of the app, without the ID of its document, stands in on a page from the server where its path names %s: %s', async (_, stands) => {
    jest.mocked(readAsset).mockResolvedValue('AA==');
    jest.mocked(openSaved).mockResolvedValue(opened('kept'));
    const file = { ...data.entries[2]!, id: 'new', path: image.relPath };
    const server = mockServer(response({}, 502));
    const load = pageAssets({ ...access(server), data: { ...data, entries: stands ? [entry] : [entry, file] } }, entry)(image.relPath, server.signal);
    await (stands ? expect(load).resolves.toMatchObject({ base64: 'AA==' }) : expect(load).rejects.toMatchObject({ kind: 'network' }));
  });

test.each([['the file that was saved', 'photo', true], ['another file', 'new', false], ['no document', undefined, false]])(
  'a page from the server gets the saved file only if its path still names %s', async (_, now, stands) => {
    jest.mocked(readAsset).mockResolvedValue('AA==');
    jest.mocked(openSaved).mockResolvedValue({ ...opened('kept'), file: 'photo' } as never);
    const file = { ...data.entries[2]!, id: String(now), path: image.relPath };
    const session = (server: ReturnType<typeof mockServer>) => ({ ...access(server), data: { ...data, entries: now ? [entry, file] : [entry] } });
    const away = mockServer(response({}, 502));
    const load = pageAssets(session(away), entry)(image.relPath, away.signal);
    await (stands ? expect(load).resolves.toMatchObject({ base64: 'AA==' }) : expect(load).rejects.toMatchObject({ kind: 'network' }));
    // The saved page keeps the files that were saved with it.
    const offline = mockServer();
    await expect(pageAssets({ ...session(offline), offline: true }, entry)(image.relPath, offline.signal)).resolves.toMatchObject({ base64: 'AA==' });
  });

test.each([new ReaderError('denied', 1000, false, image.id), new ReaderError('missing')])('a page does not get a file from the server that another request finds refused while it is read (%s)', async reason => {
  const file = { ...data.entries[2]!, id: 'photo', path: image.relPath };
  const lease = new AbortController();
  jest.mocked(readAsset).mockImplementation(async () => {
    await holdAccess(scope, file, reason, lease.signal);
    return 'AA==';
  });
  const server = mockServer(response({ blobs: [{ ...image, docId: file.id }] }), response({ direct: false }), { ...response(new Uint8Array()), handle: 'fresh' });
  const page = { failed: jest.fn(), given: jest.fn(), saved: jest.fn(), confirmed: jest.fn() };
  await expect(pageAssets({ ...access(server), data: { ...data, entries: [entry, file] }, lease: lease.signal }, entry)(image.relPath, server.signal, page))
    // Only the request that brought the refusal deletes the version.
    .rejects.toMatchObject({ kind: 'pending', revokedBlob: undefined });
  expect(page.given).not.toHaveBeenCalled();
  expect(discard).toHaveBeenCalledWith('fresh');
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
  jest.mocked(savedItems).mockResolvedValue([]);
  jest.mocked(openSaved).mockRejectedValue(new ReaderError('missing'));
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
  const replacement = expect(load('c.css', server.signal)).rejects.toMatchObject({ kind: 'unlisted' });
  fail(new ReaderError('network'));
  await replacement;
  const cancelled = { status: 'rejected', reason: { kind: 'cancelled' } };
  await expect(earlier).resolves.toMatchObject([cancelled, cancelled]);
  expect(stillRunning).toBe(true);
  expect(shared.aborted).toBe(true);
  await expect(load('d.css', server.signal)).rejects.toMatchObject({ kind: 'unlisted' });
  expect(list).toHaveBeenCalledTimes(2);
});

test('offline relaunch filters pending copies and only opens assets attached to the selected page', async () => {
  const server = mockServer();
  const session = { ...access(server), credentials, server: { base, features: [] }, offline: true };
  jest.mocked(savedVaults).mockResolvedValue([data.vault]);
  jest.mocked(savedItems).mockResolvedValue([first, { ...second, pending: true }]);
  expect(await listVaults(session, server.signal)).toEqual([data.vault]);
  expect((await loadCatalog(session, data.vault, server.signal)).entries).toEqual([entry]);
  jest.mocked(openSaved).mockResolvedValue(opened('protected'));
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
  expect(setPending).toHaveBeenCalledWith(scope, 'note', [entry.id]);
  expect(clearVault).not.toHaveBeenCalled();
  const denied = mockServer(response({ code: 'not_a_member', error: 'Not a member of this vault' }, 403));
  await expect(recheckSaved(access(denied), [first], denied.signal)).rejects.toMatchObject({ confirmed: true });
  expect(clearVault).toHaveBeenCalledWith(scope);
});

test('a hidden file of a copy is asked for again when another file has its path now', () => {
  const asset = { path: image.relPath, file: 'old', blob: 'last', digest: image.sha256, size: 32, kind: 'image' as const, pending: true };
  // The rule for a copy that lacks something would bring it anyway. This is the file alone.
  const copy = { ...first, assets: [asset] };
  const at = (id: string, path: string) => ({ ...data, entries: [...data.entries, { kind: 'file' as const, id, path, name: 'x.png' }] });
  expect(refreshQueue([copy], false, data)).toEqual([]);
  expect(refreshQueue([copy], false, at('new', 'attachments/elsewhere.png'))).toEqual([]);
  expect(refreshQueue([copy], false, at('new', image.relPath))).toEqual([copy]);
  expect(refreshQueue([copy], false, at('old', 'attachments/elsewhere.png'))).toEqual([copy]);
  expect(refreshQueue([{ ...copy, assets: [{ ...asset, pending: false }] }], false, at('new', image.relPath))).toEqual([]);
});

test('the look for newer versions of the files passes on the end of the membership or session, and nothing else', async () => {
  const kept = { ...first, assets: [{ path: image.relPath, blob: 'last', digest: image.sha256, size: 32, kind: 'image' as const }] };
  const ask = (reply: Reply) => { const server = mockServer(reply); return behind(access(server), [kept], server.signal); };
  await expect(ask(response({}, 503))).resolves.toEqual([]);
  await expect(ask(response('<html>Gateway login</html>', 403))).resolves.toEqual([]);
  expect(clearVault).not.toHaveBeenCalled();
  expect(markPending).not.toHaveBeenCalled();
  await expect(ask(response({ error: 'Authentication required' }, 401))).rejects.toMatchObject({ kind: 'session' });
  expect(clearVault).not.toHaveBeenCalled();
  await expect(ask(response({ code: 'not_a_member', error: 'Not a member of this vault' }, 403))).rejects.toMatchObject({ confirmed: true });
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

test('the refusal of a newer version during the check of a file leaves the saved version readable', async () => {
  const file = data.entries[2]!;
  const pdf: SavedItem = { ...first, entry: file, assets: [{ path: file.path, blob: 'old', digest: 'b'.repeat(64), size: 32, kind: 'pdf' }] };
  const server = mockServer(response({ blobs: [{ ...image, docId: file.id, relPath: file.path }] }));
  // Another request brings it while the file is on its way.
  jest.spyOn(server.client, 'download').mockImplementation(async () => {
    await holdAccess(scope, file, new ReaderError('denied', 1000, false, image.id), server.signal);
    return 'new-pdf';
  });
  const changed = jest.fn(async () => {});
  await recheckSaved(access(server), [pdf], server.signal, undefined, changed);
  expect(revokeAsset).toHaveBeenCalledTimes(1);
  expect(revokeAsset).toHaveBeenCalledWith(scope, image.id);
  expect(setPending).not.toHaveBeenCalled();
  expect(putItem).not.toHaveBeenCalled();
  expect(changed).toHaveBeenCalledTimes(1);
});

test('a vault denial blocks new writes from that check, including a late ordinary cache write', async () => {
  const server = mockServer();
  const current = { ...access(server), lease: server.signal };
  await holdAccess(scope, entry, new ReaderError('denied', 1000, true), server.signal);
  await cacheFile(current, { blob: image.id, digest: image.sha256, path: image.relPath, size: 32, kind: 'image' });
  await expect(saveCopy(current, entry, server.signal, undefined, { ...note, content: 'late' }))
    .rejects.toMatchObject({ kind: 'pending' });
  expect(putItem).not.toHaveBeenCalled();
  expect(clearVault).toHaveBeenCalledTimes(1);
});

test('a vault denial during the fallback check of a listed PDF invalidates the whole vault', async () => {
  const file = data.entries[2]!;
  const pdf: SavedItem = { ...first, entry: file, pending: true,
    assets: [{ path: file.path, blob: 'pdf', digest: image.sha256, size: 32, kind: 'pdf' }] };
  jest.mocked(savedItems).mockResolvedValue([pdf]);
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
  expect(setPending).toHaveBeenCalledWith(scope, 'note', [entry.id]);
});

test('a note that moved keeps the image saved with it when the server does not give the image', async () => {
  const old = { blob: 'last', digest: image.sha256, path: image.relPath, size: 32, kind: 'image' as const };
  const before = { ...entry, path: 'Before/Réunion.md' };
  jest.mocked(openSaved).mockImplementation(async (_, holder) => {
    if (holder.path !== before.path) throw new ReaderError('missing');
    return opened('kept');
  });
  const server = mockServer(response({ blobs: [image] }), response({ error: 'Internal error' }, 500), ...healthy);
  expect(await saveCopy(access(server), entry, server.signal, { ...first, entry: before, assets: [old] }, note)).toBe(false);
  expect(jest.mocked(putItem).mock.calls[0]![3]).toMatchObject([{ blob: 'last', path: old.path }]);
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
  jest.mocked(openSaved).mockResolvedValue(opened('last', old.blob, old.digest));
  const server = mockServer(response({ blobs: [image] }), ...replies);
  expect(await saveCopy(access(server), entry, server.signal, { ...first, assets: [old] }, note)).toBe(false);
  expect(openSaved).toHaveBeenCalledWith(scope, entry, old.path);
  expect(putItem).toHaveBeenCalledWith(scope, { ...entry, wiki: linked }, content, [{ ...old, ...opened('last', old.blob, old.digest) }], 100, false, true);
  expect(discard).toHaveBeenCalledWith('last');
  // Without a last copy of the file, the text is still saved.
  const none = mockServer(response({ blobs: [image] }), ...replies);
  expect(await saveCopy(access(none), entry, none.signal, first, note)).toBe(true);
  expect(putItem).toHaveBeenLastCalledWith(scope, { ...entry, wiki: linked }, content, [], 100, true, true);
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
  [{ error: 'Unknown vault' }, 404, true], [{ error: 'not_member' }, 403, true], [{ error: 'Update', code: 'client_outdated' }, 426, true], [{ error: 'Upgrade required' }, 426, false],
  [{ error: 'Sign in to gateway' }, 403, false], [{ error: 'Sign in to gateway' }, 404, false], [{ error: 'Sign in to gateway' }, 401, false],
])('only Baalda itself can suspend the copies of a vault or an account (%j, HTTP %d)', async (body, status, blocks) => {
  const session = (server: ReturnType<typeof mockServer>) => ({ credentials, client: server.client, server: { base, features: [] } });
  const vault = mockServer(...Array.from({ length: 6 }, () => response(body, status)));
  const closed = jest.fn(), release = watchVault(scope, new AbortController().signal, closed);
  await expect(loadCatalog(session(vault), data.vault, vault.signal)).rejects.toThrow();
  expect(markPending).toHaveBeenCalledTimes(Number(blocks));
  // The vault can be open with another session.
  expect(closed).toHaveBeenCalledTimes(Number(blocks));
  release();
  const account = mockServer(response(body, status), response(body, status));
  await expect(listVaults(session(account), account.signal)).rejects.toThrow();
  expect(markAccountPending).toHaveBeenCalledTimes(Number(blocks));
});

test.each([
  ['a list without it', { vaults: [{ id: 'other', name: 'Other' }] }, 200, true, 0], ['a list with it', { vaults: [data.vault] }, 200, false, 0],
  ['a refusal of the account', { error: 'Update', code: 'client_outdated' }, 426, true, 1], ['no answer', {}, 502, false, 0],
])('%s ends the work of the open vault before its copies are suspended', async (_, body, status, ends, account) => {
  const order: string[] = [];
  jest.mocked(knownVaultIds).mockResolvedValue([data.vault.id]);
  jest.mocked(markPending).mockImplementation(async () => { order.push('suspended'); return null as never; });
  jest.mocked(markAccountPending).mockImplementation(async () => { order.push('suspended'); return null as never; });
  const closed = jest.fn(() => { order.push('closed'); }), stranger = jest.fn();
  const release = [watchVault(scope, new AbortController().signal, closed), watchVault({ ...scope, account: 'two' }, new AbortController().signal, stranger)];
  const server = mockServer(response(body, status), response(body, status));
  await listVaults({ credentials, client: server.client, server: { base, features: [] } }, server.signal).catch(() => {});
  expect(order).toEqual(ends ? ['closed', 'suspended'] : []);
  expect(markAccountPending).toHaveBeenCalledTimes(account);
  expect(stranger).not.toHaveBeenCalled();
  for (const end of release) end();
});

test('what the server said about a vault or a document counts also when nobody waits for the list any more', async () => {
  const leave = new AbortController();
  jest.mocked(knownVaultIds).mockImplementation(async () => { leave.abort(); return ['removed']; });
  const list = mockServer(response({ vaults: [data.vault] }));
  const session = (server: ReturnType<typeof mockServer>) => ({ credentials, client: server.client, server: { base, features: [] } });
  await expect(listVaults(session(list), leave.signal)).rejects.toMatchObject({ kind: 'cancelled' });
  expect(markPending).toHaveBeenCalledWith({ ...scope, vault: 'removed' });
  const close = new AbortController();
  jest.mocked(savedItems).mockImplementation(async () => { close.abort(); return [first, second]; });
  const documents = mockServer(response({ folders: [] }), response({ notes: [{ id: second.entry.id, rel_path: second.entry.path }] }), response({ files: [] }));
  await expect(loadCatalog(session(documents), data.vault, close.signal)).rejects.toMatchObject({ kind: 'cancelled' });
  expect(setPending).toHaveBeenCalledWith(scope, 'note', [entry.id]);
});

test('a late answer cannot bring back the copy of a document that a newer list no longer holds', async () => {
  jest.mocked(savedItems).mockResolvedValue([first, second]);
  const server = mockServer(response({ folders: [] }), response({ notes: [{ id: second.entry.id, rel_path: second.entry.path }] }), response({ files: [] }));
  const gone = beginEntryCheck(server.signal, entry), listed = beginEntryCheck(server.signal, second.entry);
  await loadCatalog({ credentials, client: server.client, server: { base, features: [] } }, data.vault, server.signal);
  expect([gone.available(), listed.available()]).toEqual([false, true]);
});

test.each(['notes', 'files'])('a complete list of %s counts although another one fails', async kind => {
  const file = { ...first, entry: data.entries[2]! };
  jest.mocked(savedItems).mockResolvedValue([first, file]);
  const failure = response({ error: 'Internal error' }, 502);
  const { client, signal } = mockServer(response({ folders: [] }), kind === 'notes' ? response({ notes: [] }) : failure,
    kind === 'files' ? response({ files: [] }) : failure);
  await expect(loadCatalog({ credentials, client, server: { base, features: [] } }, data.vault, signal)).rejects.toMatchObject({ kind: 'network' });
  expect(jest.mocked(setPending).mock.calls).toEqual([kind === 'notes' ? [scope, 'note', [entry.id]] : [scope, 'file', [file.entry.id]]]);
});

test('the refusal of the organization is that of its vault, also when the lists fail', async () => {
  const failure = response({ error: 'Internal error' }, 502);
  const load = ({ client, signal }: ReturnType<typeof mockServer>) =>
    loadCatalog({ credentials, client, server: { base, features: [] } }, { ...data.vault, org: 'org' }, signal);
  await expect(load(mockServer(failure, failure, failure, response({ error: 'Not Found' }, 404)))).rejects.toMatchObject({ kind: 'network' });
  expect(markPending).not.toHaveBeenCalled();
  await expect(load(mockServer(failure, failure, failure, response({ error: 'not_member' }, 404)))).rejects.toMatchObject({ kind: 'vault' });
  expect(markPending).toHaveBeenCalledWith(scope);
});

test('a list that names a vault twice suspends no other vault', async () => {
  jest.mocked(knownVaultIds).mockResolvedValue(['removed']);
  const closed = jest.fn(), end = watchVault({ ...scope, vault: 'removed' }, new AbortController().signal, closed, () => []);
  const { client, signal } = mockServer(response({ vaults: [data.vault], nextAfter: 'next' }), response({ vaults: [data.vault] }));
  await expect(listVaults({ credentials, client, server: { base, features: [] } }, signal)).rejects.toMatchObject({ kind: 'invalid' });
  end();
  expect(closed).not.toHaveBeenCalled();
  expect(markPending).not.toHaveBeenCalled();
});

test('a list that names a document twice says nothing about the others', async () => {
  jest.mocked(savedItems).mockResolvedValue([first]);
  const twice = { id: second.entry.id, rel_path: second.entry.path };
  const { client, signal } = mockServer(response({ folders: [] }), response({ notes: [twice, twice] }), response({ files: [] }));
  await expect(loadCatalog({ credentials, client, server: { base, features: [] } }, data.vault, signal)).rejects.toMatchObject({ kind: 'invalid' });
  expect(setPending).not.toHaveBeenCalled();
});

test.each([
  ['moved while the list was read', true, 0], ['is gone', false, 1], ['is there', true, 0],
])('a list in several pages is read again before a saved document that %s counts as removed', async (how, found, held) => {
  jest.mocked(savedItems).mockResolvedValue([first]);
  const row = (id: string, path: string) => ({ id, rel_path: path }), kept = row(entry.id, 'A/Plan.md');
  const pages = (start: object[]) => [response({ notes: [...start, row('a', 'M/0999.md')], nextAfter: 'M/0999.md' }), response({ notes: [row('z', 'Z/Last.md')] })];
  const [one, two] = pages(how === 'is there' ? [kept] : []), again = how === 'is there' ? [] : pages(found ? [kept] : []);
  const { client, signal, requests } = mockServer(response({ folders: [] }), one!, response({ files: [] }), two!, ...again);
  const listed = await loadCatalog({ credentials, client, server: { base, features: [] } }, data.vault, signal);
  expect(requests).toHaveLength(4 + again.length);
  expect(jest.mocked(setPending).mock.calls).toHaveLength(held);
  expect(listed.entries.map(item => item.id).sort()).toEqual(found ? ['a', entry.id, 'z'] : ['a', 'z']);
  expect(listed.entries.find(item => item.id === entry.id)?.path).toBe(found ? 'A/Plan.md' : undefined);
});

test('a second reading in one answer is the whole list', async () => {
  jest.mocked(savedItems).mockResolvedValue([first, second]);
  const row = (id: string, path: string) => ({ id, rel_path: path }), other = row(second.entry.id, 'B/Other.md');
  // The first document is gone. The other one is removed before the second reading, which fits in one answer.
  const { client, signal } = mockServer(response({ folders: [] }), response({ notes: [other, row('a', 'M/0999.md')], nextAfter: 'M/0999.md' }),
    response({ files: [] }), response({ notes: [row('z', 'Z/Last.md')] }), response({ notes: [row('a', 'M/0999.md'), row('z', 'Z/Last.md')] }));
  const listed = await loadCatalog({ credentials, client, server: { base, features: [] } }, data.vault, signal);
  expect(listed.entries.map(item => item.id).sort()).toEqual(['a', 'z']);
});

test.each([
  ['is gone', false], ['moved while the second list was read', true],
])('a document that only the first of two lists in several pages holds gets a third reading (%s)', async (_, found) => {
  jest.mocked(savedItems).mockResolvedValue([first, second]);
  const row = (id: string, path: string) => ({ id, rel_path: path }), other = row(second.entry.id, 'B/Other.md');
  const pages = (start: object[]) => [response({ notes: [...start, row('a', 'M/0999.md')], nextAfter: 'M/0999.md' }), response({ notes: [row('z', 'Z/Last.md')] })];
  // The first document is gone, so the list is read again. The second reading lacks the other one.
  const [one, two] = pages([other]);
  const { client, signal, requests } = mockServer(response({ folders: [] }), one!, response({ files: [] }), two!, ...pages([]), ...pages(found ? [other] : []));
  const listed = await loadCatalog({ credentials, client, server: { base, features: [] } }, data.vault, signal);
  expect(requests).toHaveLength(8);
  expect(listed.entries.map(item => item.id).sort()).toEqual(found ? ['a', second.entry.id, 'z'].sort() : ['a', 'z']);
});

test('a vault that was chosen from the saved ones keeps the Home that this phone knows', async () => {
  jest.mocked(savedItems).mockResolvedValue([]);
  jest.mocked(lastVaultHome).mockResolvedValue(entry.id);
  const lists = () => [response({ folders: [] }), response({ notes: [{ id: entry.id, rel_path: entry.path }] }), response({ files: [] })];
  const load = (vault: typeof data.vault & { org?: string }, ...more: Reply[]) => {
    const { client, signal } = mockServer(...lists(), ...more);
    return loadCatalog({ credentials, client, server: { base, features: [] } }, vault, signal);
  };
  expect((await load(data.vault)).home?.id).toBe(entry.id);
  // The server says that there is none.
  const org = { ...data.vault, org: 'org' };
  expect((await load(org, response({ settings: {} }))).home).toBeUndefined();
  // A proxy answers in its place, or the server does not know the request. That says nothing about the Home.
  for (const answer of [response('<html>Blocked</html>', 403), response({ error: 'Not found' }, 404)]) {
    expect((await load(org, answer)).home?.id).toBe(entry.id);
  }
  expect(await load(org, response({ settings: {} }))).not.toHaveProperty('homeKnown');
});

test('a file from the viewer is stored before anything else, because the viewer discards it when it closes', async () => {
  const file = data.entries[2]!, order: string[] = [], server = mockServer();
  jest.mocked(rememberVault).mockImplementationOnce(async () => { order.push('name'); });
  jest.mocked(putItem).mockImplementationOnce(async () => { order.push('file'); });
  const saving = saveCopy(access(server), file, server.signal, undefined, { path: file.path, blob: 'pdf', digest: image.sha256, size: 32, kind: 'pdf', handle: 'shown' } as StoredAsset);
  // Both commands are on their way before this task waits for anything.
  expect(order).toEqual(['file', 'name']);
  expect(await saving).toBe(false);
});

test('a document that moved is checked again, and stays readable until then', async () => {
  const moved = { ...entry, path: 'Moved.md', name: 'Moved.md' };
  jest.mocked(savedItems).mockResolvedValue([first]);
  const { client, signal } = mockServer(response({ folders: [] }), response({ notes: [{ id: moved.id, rel_path: moved.path }] }), response({ files: [] }));
  const listed = await loadCatalog({ credentials, client, server: { base, features: [] } }, data.vault, signal);
  expect(setPending).not.toHaveBeenCalled();
  expect(beginEntryCheck(signal, moved).available()).toBe(true);
  expect(refreshQueue([first], false, listed)).toEqual([first]);
  expect(refreshQueue([{ ...first, entry: moved }], false, listed)).toEqual([]);
});

test('a refusal reaches every check of the same vault that is open', async () => {
  const [own, open, ended, other] = Array.from({ length: 4 }, () => new AbortController());
  const release = [watchVault(scope, open!.signal, jest.fn()), watchVault(scope, ended!.signal, jest.fn()),
    watchVault({ ...scope, account: 'two' }, other!.signal, jest.fn())];
  const checks = [own, open, other].map(item => beginEntryCheck(item!.signal, entry));
  ended!.abort();
  await holdAccess(scope, entry, new ReaderError('missing'), own!.signal);
  expect(checks.map(check => check.available())).toEqual([false, false, true]);
  for (const end of release) end();
});

test('the copy of a note keeps where its [[links]] lead', async () => {
  const text = '[[' + second.entry.path.replace(/\.md$/, '') + '|There]] and [[Nowhere]]';
  await saveCopy(access(mockServer()), entry, new AbortController().signal, undefined, { ...note, content: text });
  expect(jest.mocked(putItem).mock.calls[0]![1]).toEqual({ ...entry, wiki: {
    [second.entry.path.replace(/\.md$/, '')]: { path: second.entry.path, id: 'note:' + second.entry.id } } });
});

test('copies from a vault that the server no longer lists are suspended', async () => {
  jest.mocked(knownVaultIds).mockResolvedValue([data.vault.id, 'removed']);
  const server = mockServer(response({ vaults: [data.vault] }));
  await listVaults({ credentials, client: server.client, server: { base, features: [] } }, server.signal);
  expect(jest.mocked(markPending).mock.calls).toEqual([[{ base, account: 'one', vault: 'removed' }]]);
});

test('a vault on the screen that is no longer listed is suspended also when the storage cannot be read', async () => {
  jest.mocked(knownVaultIds).mockRejectedValueOnce(new ReaderError('storage'));
  const list = () => mockServer(response({ vaults: [{ id: 'other', name: 'Other' }] }));
  const session = ({ client }: ReturnType<typeof mockServer>) => ({ credentials, client, server: { base, features: [] } });
  const end = watchVault(scope, new AbortController().signal, jest.fn());
  await expect(listVaults(session(list()), new AbortController().signal)).rejects.toMatchObject({ kind: 'storage' });
  expect(jest.mocked(markPending).mock.calls).toEqual([[scope]]);
  jest.mocked(knownVaultIds).mockResolvedValueOnce([scope.vault, 'removed', 'other']);
  await listVaults(session(list()), new AbortController().signal);
  end();
  expect(jest.mocked(markPending).mock.calls.slice(1)).toEqual([[scope], [{ ...scope, vault: 'removed' }]]);
});

test.each([entry, { ...entry, path: 'Journée/View.html' }])('another file that took the path of a saved one is not replaced by it ($path)', async holder => {
  const now = { kind: 'file' as const, id: 'new', name: 'Photo.png', path: 'Journée/Photo.png' };
  const old = { path: now.path, blob: 'old', digest: image.sha256, size: 32, kind: 'image' as const, file: 'old' };
  const row = { ...image, docId: now.id, relPath: now.path }, text = { ...note, path: holder.path, content: holder === entry ? '![x](Photo.png)' : '<img src="Photo.png">' };
  jest.mocked(openSaved).mockImplementation(async () => ({ ...opened('kept', 'old', image.sha256) }));
  const copy = async (asset: StoredAsset) => {
    const server = mockServer(response({ blobs: [row] }), response({}, 502), ...healthy);
    const partial = await saveCopy({ ...access(server), data: { ...data, entries: [holder, now] } }, holder, server.signal, { ...first, entry: holder, assets: [asset] }, text);
    return [partial, jest.mocked(putItem).mock.calls.at(-1)![3].map(asset => asset.blob)];
  };
  expect(await copy(old)).toEqual([true, []]);
  expect(await copy({ ...old, file: now.id })).toEqual([false, ['old']]);
  // An older version of the app did not store which file it was. The file stays, hidden, until the server gives it.
  expect(await copy({ ...old, file: undefined })).toEqual([true, ['old']]);
  expect(jest.mocked(putItem).mock.calls.at(-1)![3]).toMatchObject([{ blob: 'old', pending: true }]);
});

describe('a refusal of the whole vault', () => {
  const unknown = response({ error: 'Unknown vault' }, 404), attached = { ...first, assets: [{ path: image.relPath, blob: image.id, digest: image.sha256, size: 32, kind: 'image' as const }] };

  test.each([
    ['of a text', [first, second], [unknown]],
    ['of an image in a note', [attached, second], [response(snapshot), response(page(update(content))), response({ blobs: [image] }), unknown]],
    ['of a file that is not listed', [{ ...attached, entry: { ...data.entries[2]!, id: 'gone' } }, second], [unknown]],
  ])('ends the check of the other copies (%s)', async (_, items, replies) => {
    const server = mockServer(...replies);
    await expect(recheckSaved(access(server), items, server.signal)).rejects.toMatchObject({ kind: 'vault' });
    expect(server.requests).toHaveLength(replies.length);
    expect(jest.mocked(putItem).mock.calls.filter(([, item]) => item.id === second.entry.id)).toEqual([]);
  });

  test.each(['vault', 'deviceKey', 'version'] as const)('suspends its copies, and not only the one that was asked for (%s)', async kind => {
    const { signal } = mockServer();
    await holdAccess(scope, entry, new ReaderError(kind), signal);
    expect(markPending).toHaveBeenCalledWith(scope);
    expect(setPending).not.toHaveBeenCalled();
    expect(clearVault).not.toHaveBeenCalled();
  });
});

test('the file of a note is found by its ID before its path, and the one to read before a hidden one', () => {
  const asset = (path: string, blob: string, more: object = {}) => ({ path, blob, digest: image.sha256, size: 32, kind: 'image' as const, ...more });
  // A file that is no document had the path that a document has now.
  const swapped = [asset('attachments/a.png', 'free'), asset('z.png', 'correct', { file: 'doc' })];
  expect(assetOf(swapped, { path: 'attachments/a.png', id: 'file:doc' })?.blob).toBe('correct');
  expect(assetOf(swapped, { path: 'attachments/a.png' })?.blob).toBe('free');
  // A document that moved stays at its old path, hidden, when the text still names that path.
  const moved = [asset('attachments/a.png', 'old', { file: 'doc', pending: true }), asset('z.png', 'new', { file: 'doc' })];
  expect(assetOf(moved, { path: 'z.png', id: 'file:doc' })?.blob).toBe('new');
  expect(assetOf([moved[0]!], { path: 'z.png', id: 'file:doc' })?.blob).toBe('old');
  // The copy from an older version of the app has only paths.
  expect(assetOf([asset('z.png', 'last')], { path: 'z.png', id: 'file:doc' })?.blob).toBe('last');
  expect(assetOf([asset('z.png', 'other', { file: 'other' })], { path: 'z.png', id: 'file:doc' })).toBeUndefined();
  // No ID is not an ID.
  expect(standsIn({}, { path: 'z.png', id: 'file:undefined' }, [])).toBe(false);
});

test('a hidden file without the ID of its document is asked for again when a file is at its path', () => {
  const file = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Photo.png' };
  const hidden = { ...first, assets: [{ path: file.path, blob: 'last', digest: image.sha256, size: 32, kind: 'image' as const, pending: true }] };
  expect(refreshQueue([hidden], false, { ...data, entries: [entry, file] })).toEqual([hidden]);
  expect(refreshQueue([hidden], false, { ...data, entries: [entry] })).toEqual([]);
});

describe('a file that is saved with a note', () => {
  const photo = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Photo.png' }, listed = { ...data, entries: [entry, photo] };
  const shown: StoredAsset = { path: photo.path, blob: 'image', digest: image.sha256, size: 32, kind: 'image', file: photo.id };
  const holder: SavedItem = { ...first, assets: [shown, { ...shown, path: 'attachments/a.png', blob: 'free', file: undefined }] };
  const row = { ...image, docId: photo.id, relPath: photo.path }, text = { ...note, content: '![[Photo.png]]' };
  const catalogOf = (files: object[]) => {
    const { client, signal } = mockServer(response({ folders: [] }), response({ notes: [{ id: entry.id, rel_path: entry.path }] }), response({ files }));
    return loadCatalog({ credentials, client, server: { base, features: [] } }, data.vault, signal);
  };

  test('is suspended when the list of files misses it, once, and only that file', async () => {
    jest.mocked(savedItems).mockResolvedValue([holder, { ...first, entry: photo, assets: [shown] }, { ...second, assets: [{ ...shown, pending: true }] }]);
    await catalogOf([]);
    expect(jest.mocked(setPending).mock.calls.filter(([, kind]) => kind === 'file')).toEqual([[scope, 'file', [photo.id]]]);
    jest.mocked(setPending).mockClear();
    jest.mocked(savedItems).mockResolvedValue([holder]);
    await catalogOf([]);
    expect(jest.mocked(setPending).mock.calls).toEqual([[scope, 'file', [photo.id]]]);
    jest.mocked(setPending).mockClear();
    await catalogOf([{ id: photo.id, path: 'Moved.png' }]);
    expect(setPending).not.toHaveBeenCalled();
  });

  test('closes on the screen also when the storage cannot be read', async () => {
    const lease = new AbortController().signal, held = jest.fn();
    const end = watchVault(scope, lease, jest.fn(), () => [entry, photo]);
    watchHolds(lease, held);
    jest.mocked(savedItems).mockRejectedValue(new ReaderError('storage'));
    await expect(reconcileSaved(scope, 'file', [], lease)).rejects.toMatchObject({ kind: 'storage' });
    end();
    expect(held.mock.calls).toEqual([[new Set(['file:photo'])]]);
    expect(jest.mocked(setPending).mock.calls).toEqual([[scope, 'file', ['photo']]]);
  });

  test('is suspended together with all others that are gone', async () => {
    const files = [photo, { ...photo, id: 'second' }];
    jest.mocked(savedItems).mockResolvedValue(files.map(entry => ({ ...first, entry })));
    await catalogOf([]);
    // One command, because each one writes the whole library.
    expect(jest.mocked(setPending).mock.calls).toEqual([[scope, 'file', ['photo', 'second']]]);
  });

  // An earlier request can store it again as readable, just before the list comes.
  test.each(['saved', 'saved and open', 'pending', 'not saved yet'])('a note that is gone from the list stays suspended on the phone (%s before)', async before => {
    const lease = new AbortController().signal, order: string[] = [];
    const end = watchVault(scope, lease, jest.fn(), () => ['saved and open', 'not saved yet'].includes(before) ? [entry] : []);
    const held = jest.fn(() => { order.push('hold'); });
    watchHolds(lease, held);
    jest.mocked(savedItems).mockResolvedValue(before === 'not saved yet' ? [] : [{ ...first, pending: before === 'pending' }]);
    jest.mocked(setPending).mockImplementationOnce(async () => { order.push('store'); });
    await reconcileSaved(scope, 'note', [], lease);
    end();
    expect(order).toEqual(['hold', 'store']);
    expect(setPending).toHaveBeenCalledWith(scope, 'note', [entry.id]);
  });

  test('is checked again as soon as the server lists it again', () => {
    const held = { ...holder, partial: false, assets: holder.assets.map(asset => ({ ...asset, pending: true })) };
    expect(refreshQueue([held], false, listed)).toEqual([held]);
    expect(refreshQueue([held], false, { ...data, entries: [entry] })).toEqual([]);
    expect(refreshQueue([holder], false, listed)).toEqual([]);
  });

  test('is stored with its ID, and an earlier check cannot open it after a refusal', async () => {
    const server = mockServer(response({ blobs: [row] }));
    jest.spyOn(server.client, 'download').mockResolvedValue('fresh');
    expect(await saveCopy({ ...access(server), data: listed }, entry, server.signal, undefined, text)).toBe(false);
    expect(jest.mocked(putItem).mock.calls[0]![3]).toEqual([{ ...shown, handle: 'fresh' }]);
    jest.mocked(openSaved).mockResolvedValue({ ...opened('kept', 'image'), file: photo.id });
    const local = { ...access(server), lease: server.signal };
    await expect(localFile(local, entry, photo.path)).resolves.toMatchObject({ handle: 'kept' });
    await holdAccess(scope, photo, new ReaderError('missing'), server.signal);
    await expect(localFile(local, entry, photo.path)).rejects.toMatchObject({ kind: 'offline' });
  });

  test('gives its path to another file that the text shows now', async () => {
    const other = { ...photo, id: 'other' }, moved = { ...photo, path: 'Trip/Photo.png' };
    const server = mockServer(response({ blobs: [{ ...row, id: 'new', docId: other.id }, row] }), response({}, 502), ...healthy);
    jest.spyOn(server.client, 'download').mockResolvedValueOnce('new').mockRejectedValue(new ReaderError('integrity'));
    const known = { ...holder, pending: true, assets: [shown] };
    await saveCopy({ ...access(server), data: { ...data, entries: [entry, other, moved] } }, entry, server.signal, known,
      { ...note, content: '![](../Photo.png)\n\n![](../Trip/Photo.png)' });
    expect(jest.mocked(putItem).mock.calls.at(-1)![3]).toEqual([expect.objectContaining({ blob: 'new', path: photo.path })]);
  });

  test('is found by its ID while two files have its path', () => {
    const other = { ...photo, id: 'other' }, entries = [photo, other];
    expect(documentAt(entries, { path: photo.path })).toBeUndefined();
    expect(documentAt(entries, targetOf(other))).toBe(other);
  });

  test('stays with the note when it moved and the server does not deliver it', async () => {
    const moved = { ...photo, path: 'Trip/Photo.png' };
    jest.mocked(openSaved).mockResolvedValue({ ...opened('kept', 'image', image.sha256), file: photo.id });
    const server = mockServer(response({ blobs: [{ ...row, relPath: moved.path }] }), response({}, 502), ...healthy);
    expect(await saveCopy({ ...access(server), data: { ...data, entries: [entry, moved] } }, entry, server.signal, holder, text)).toBe(false);
    expect(openSaved).toHaveBeenCalledWith(scope, entry, photo.path);
    expect(jest.mocked(putItem).mock.calls[0]![3]).toEqual([{ ...shown, path: moved.path, handle: 'kept' }]);
    // In a copy that waits for its check, the image stays hidden at the path that it was saved with.
    const held = mockServer(response({ blobs: [{ ...row, relPath: moved.path }] }), response({}, 502), ...healthy);
    expect(await saveCopy({ ...access(held), data: { ...data, entries: [entry, moved] } }, entry, held.signal, { ...holder, pending: true }, text)).toBe(true);
    expect(jest.mocked(putItem).mock.calls.at(-1)![3]).toEqual([{ ...shown, pending: true }]);
  });

  test.each([[false, true, false, { ...shown, handle: 'kept' }], [true, true, false, { ...shown, pending: true }], [false, false, false, undefined],
    [true, true, true, { ...shown, pending: true }], [true, false, true, undefined]])(
    'stays when the server refuses only a newer version (waits for its check: %s, still allowed: %s, was not listed before: %s)', async (pending, allowed, unlisted, left) => {
      jest.mocked(openSaved).mockResolvedValue({ ...opened('kept', 'image', image.sha256), file: photo.id });
      const refused = response({ error: 'Blob not found' }, 404);
      const server = mockServer(response({ blobs: [{ ...row, id: 'newer' }] }), refused, allowed ? response({ direct: false }) : refused);
      if (unlisted) await holdAccess(scope, photo, new ReaderError('missing'), server.signal);
      expect(await saveCopy({ ...access(server), data: listed }, entry, server.signal, { ...holder, pending, assets: [shown] }, text)).toBe(pending || !allowed);
      expect(jest.mocked(putItem).mock.calls.at(-1)![3]).toEqual(left ? [left] : []);
      expect(jest.mocked(revokeAsset).mock.calls.map(([, blob]) => blob)).toEqual(allowed ? ['newer'] : ['newer', 'image']);
    });

  test('stays the one that the text showed, not another image of that name', async () => {
    const near = { ...shown, path: 'Journée/Photo.png', blob: 'near', file: 'near', pending: true };
    const known = { ...holder, partial: true, entry: { ...entry, wiki: { 'Photo.png': { path: near.path, id: 'file:near' as const } } },
      assets: [{ ...shown, pending: true }, near] };
    const server = mockServer(response({ direct: false }));
    expect(await saveCopy({ ...access(server), data: { ...data, entries: [entry] } }, entry, server.signal, known, text)).toBe(true);
    expect(jest.mocked(putItem).mock.calls.at(-1)![3]).toEqual([near]);
  });

  test.each([[undefined, true], ['image', false]])('stays hidden with the note when its file leaves the list during the check, unless its version is refused (%s)', async (version, stays) => {
    const server = mockServer(response({ blobs: [row, { ...row, id: 'b', docId: null, relPath: 'attachments/b.png' }] }));
    jest.spyOn(server.client, 'download').mockResolvedValueOnce('fresh').mockImplementationOnce(async () => {
      await holdAccess(scope, photo, new ReaderError('missing', undefined, false, version), server.signal);
      return 'second';
    });
    expect(await saveCopy({ ...access(server), data: listed }, entry, server.signal, undefined, { ...note, content: '![[Photo.png]] ![](../attachments/b.png)' })).toBe(true);
    expect(jest.mocked(putItem).mock.calls[0]![3]).toEqual([...stays ? [{ ...shown, handle: 'fresh', pending: true }] : [], expect.objectContaining({ handle: 'second' })]);
  });

  test.each([true, false])('is asked about once when the text shows it several times (refused: %s)', async refused => {
    const server = mockServer(refused ? response({ error: 'Blob not found' }, 404) : response({ direct: false }));
    const known = { ...holder, partial: true, assets: [{ ...shown, pending: true }] };
    await saveCopy({ ...access(server), data: { ...data, entries: [entry] } }, entry, server.signal, known, { ...note, content: '![[Photo.png]] ![[Photo.png|again]] ![[photo.png]]' });
    expect(server.requests).toHaveLength(1);
    expect(revokeAsset).toHaveBeenCalledTimes(Number(refused));
    // Also when one use has the name and another one the path.
    jest.mocked(savedItems).mockResolvedValue([known]);
    jest.mocked(revokeAsset).mockClear();
    const mixed = mockServer(response({ blobs: [] }), refused ? response({ error: 'Blob not found' }, 404) : response({ direct: false }));
    await saveCopy({ ...access(mixed), data: { ...data, entries: [entry] } }, entry, mixed.signal, known, { ...note, content: '![[Photo.png]]\n\n![again](../Photo.png)' });
    expect(mixed.requests).toHaveLength(2);
    expect(revokeAsset).toHaveBeenCalledTimes(Number(refused));
    expect(jest.mocked(putItem).mock.calls.at(-1)![3]).toEqual(refused ? [] : [{ ...shown, pending: true }]);
  });

  test.each([
    ['its name leads nowhere', [entry], undefined, true], ['the file has another name now', [entry, { ...photo, path: 'Other.png', name: 'Other.png' }], undefined, false],
    ['the server deleted it', [entry], { error: 'Blob not found' }, false], ['an older copy', [entry], undefined, true, false],
  ])('stays hidden with the note while the list misses it (%s)', async (_, entries, refusal, stays, linked = true) => {
    const known = { ...holder, partial: true, entry: linked ? { ...entry, wiki: { 'Photo.png': targetOf(photo) } } : entry,
      assets: [{ ...shown, pending: true }] };
    const server = mockServer(refusal ? response(refusal, 404) : response({ direct: false }));
    await holdAccess(scope, photo, new ReaderError('missing'), server.signal);
    expect(await saveCopy({ ...access(server), data: { ...data, entries } }, entry, server.signal, known, text)).toBe(true);
    const { assets } = { assets: jest.mocked(putItem).mock.calls.at(-1)![3] };
    expect(assets).toEqual(stays ? [{ ...shown, pending: true }] : []);
    expect(refreshQueue([{ ...known, assets }], false, listed)).toHaveLength(Number(stays));
  });
});

// A copy that shows the file of an older version, after the server did not give the new one.
test.each([
  ['refuses', [response({ error: 'Blob not found' }, 404)], false],
  ['fails to give', [response({}, 500), ...healthy], true],
  ['is too busy to give', [response({}, 503)], true],
])('a new version that the server %s: the same list of versions brings its check again: %s', async (_, replies, again) => {
  const old = { path: image.relPath, blob: 'older', digest: image.sha256, kind: 'image' as const, size: 32 };
  jest.mocked(openSaved).mockResolvedValue(opened('old', 'older', image.sha256));
  const previous = { ...first, assets: [old] };
  const server = mockServer(response({ blobs: [image] }), ...replies, response({ direct: false }));
  expect(await saveCopy(access(server), entry, server.signal, previous, note)).toBe(false);
  const copy = { ...previous, assets: jest.mocked(putItem).mock.calls.at(-1)![3] };
  expect(copy.assets[0]!.blob).toBe('older');
  const same = mockServer(response({ blobs: [image] }));
  expect(await behind(access(same), [copy], server.signal)).toEqual(again ? [copy] : []);
  // Another version after that one is worth a check.
  const next = mockServer(response({ blobs: [{ ...image, id: 'b'.repeat(image.id.length) }] }));
  expect(await behind(access(next), [copy], server.signal)).toEqual([copy]);
});

test('a copy gets the picture that replaced the one saved with it', async () => {
  const next = { ...image, id: 'next', sha256: 'b'.repeat(64) };
  const copy = { ...first, assets: [{ path: image.relPath, blob: image.id, digest: image.sha256, kind: 'image' as const, size: 32 }] };
  const probe = response({ ok: true, features: ['bootstrap-only', 'blob-batch'] }), list = response({ blobs: [image, next] });
  const server = mockServer(probe, list, list, response({ direct: false }), { ...response(new Uint8Array()), handle: 'new' });
  await server.client.probe(server.signal);
  expect(await behind(access(server), [copy], server.signal)).toEqual([copy]);
  expect(await saveCopy(access(server), entry, server.signal, copy, note)).toBe(false);
  expect(jest.mocked(putItem).mock.calls.at(-1)![3]).toMatchObject([{ path: image.relPath, blob: next.id, digest: next.sha256 }]);
});

// What a copy lacks comes back at a return or a pull, whatever kept it away at the last check.
describe('a copy that lacks a file is checked again',()=>{
 const photo={kind:'file' as const,id:'photo',name:'Photo.png',path:'Photo.png'};
 const row={...image,docId:photo.id,relPath:photo.path};
 const shown={path:photo.path,blob:image.id,digest:image.sha256,size:32,kind:'image' as const,file:photo.id};
 const text={...note,content:'![[Photo.png]]'};
 const holder={...first,assets:[{...shown,pending:true}],partial:true};
 const catalog=(file=photo)=>({...data,entries:[entry,file]});
 async function selected(copy:SavedItem,file=photo,blob=row){
  const server=mockServer(response({blobs:[blob]})),data=catalog(file);
  return refreshQueue([copy],true,data).length || (await behind({...access(server),data},[copy],server.signal)).length;
 }
 async function hidden(file=photo,previous:SavedItem|undefined=holder){
  const server=mockServer(response({blobs:[{...row,relPath:file.path,status:'pending'}]}),response({direct:false}));
  jest.mocked(savedItems).mockResolvedValue([previous]);
  await saveCopy({...access(server),data:catalog(file)},entry,server.signal,previous,text);
  return {...holder,assets:jest.mocked(putItem).mock.calls.at(-1)![3]};
 }
 test('a moved image that was on its way to the server is ready at its new path',async()=>{
  const moved={...photo,path:'Trip/Photo.png'};
  const copy=await hidden(moved);
  expect(copy.assets[0]!.path).toBe(photo.path);
  expect(await selected(copy,moved,{...row,relPath:moved.path})).toBe(1);
 });
 test('an image of a first copy was on its way to the server and is ready',async()=>{
  const copy=await hidden(photo,first);
  expect(copy.assets).toEqual([]);
  expect(await selected(copy)).toBe(1);
 });
 test('an image that was hidden, shown, and hidden again is listed again',async()=>{
  const old=await hidden();
  expect(await selected(old)).toBe(1);
  const server=mockServer(response({blobs:[row]}));
  jest.spyOn(server.client,'download').mockResolvedValue('h');
  expect(await saveCopy({...access(server),data:catalog()},entry,server.signal,old,text)).toBe(false);
  jest.mocked(savedItems).mockResolvedValue([{...first,assets:[shown]}]);
  await reconcileSaved(scope,'file',[],server.signal);
  expect(setPending).toHaveBeenCalledWith(scope,'file',[photo.id]);
  expect(await selected(holder)).toBe(1);
 });
 test('a refusal of its file came while the copy was stored',async()=>{
  const server=mockServer(response({blobs:[row,{...image,id:'b',relPath:'attachments/b.png'}]}));
  jest.spyOn(server.client,'download').mockResolvedValueOnce('h').mockImplementationOnce(async()=>{
    await holdAccess(scope,photo,new ReaderError('missing'),server.signal);return 'b';
  });
  await saveCopy({...access(server),data:catalog()},entry,server.signal,undefined,{...text,content:text.content+' ![](../attachments/b.png)'});
  const assets=jest.mocked(putItem).mock.calls.at(-1)![3];
  expect(assets[0]!.pending).toBe(true);
  expect(await selected({...holder,assets})).toBe(1);
 });
});
test('a new version of a saved file that the server refuses does not bring the same check again and again',async()=>{
 const file=data.entries[2]!;
 const pdf={...first,entry:file,assets:[{path:file.path,blob:'old',digest:image.sha256,size:32,kind:'pdf' as const,file:file.id}]};
 const manifest=response({blobs:[{...image,docId:file.id,relPath:file.path}]});
 const server=mockServer(manifest,response({error:'Blob not found'},404),manifest);
 await recheckSaved(access(server),[pdf],server.signal);
 expect(revokeAsset).toHaveBeenCalledWith(scope,image.id);
 expect(await behind(access(server),[pdf],server.signal)).toEqual([]);
});
test('a check that ends after the text was stored and before the files is made again',async()=>{
 const a=mockServer(response({blobs:[image]}));
 jest.spyOn(a.client,'download').mockResolvedValue('h');
 await saveCopy(access(a),entry,a.signal,undefined,note);
 const pending={...first,pending:true,assets:[{path:image.relPath,blob:image.id,digest:image.sha256,size:32,kind:'image' as const,pending:true}]};
 const b=mockServer(response({blobs:[image]}));
 jest.spyOn(b.client,'download').mockResolvedValue('h');
 jest.mocked(putItem).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ReaderError('storage'));
 await expect(saveCopy(access(b),entry,b.signal,pending,note)).rejects.toMatchObject({kind:'storage'});
 expect(jest.mocked(putItem).mock.calls.at(-2)![7]).toBe(true);
 const copy={...pending,pending:false,partial:true};
 const c=mockServer(response({blobs:[image]}));
 expect([...refreshQueue([copy],true,data),...await behind(access(c),[copy],c.signal)]).toHaveLength(1);
});
test('a script of a first copy of a page was on its way to the server and is ready',async()=>{
 const html={...entry,id:'page38',path:'page.html'};
 const file={kind:'file' as const,id:'script38',name:'a.js',path:'a.js'};
 const catalog={...data,entries:[html,file]},row={...image,docId:file.id,relPath:file.path};
 const a=mockServer(response({blobs:[{...row,status:'pending'}]}));
 jest.mocked(savedItems).mockResolvedValue([]);
 expect(await saveCopy({...access(a),data:catalog},html,a.signal,undefined,{...note,path:html.path,content:'<script src="a.js"></script>'})).toBe(true);
 const copy={...first,entry:html,assets:jest.mocked(putItem).mock.calls.at(-1)![3],partial:true};
 const b=mockServer(response({blobs:[row]}));
 expect([...refreshQueue([copy],true,catalog),...await behind({...access(b),data:catalog},[copy],b.signal)]).toHaveLength(1);
});

// Whatever kept a file away from a copy, the copy is asked about again when the file can be there.
describe('a copy that lacks a file is checked again, also',()=>{
 const photo={kind:'file' as const,id:'photo39',name:'Photo.png',path:'Trip/Photo.png'};
 const row={...image,docId:photo.id,relPath:photo.path};
 const catalog={...data,entries:[...data.entries,photo]};
 async function attempts(copy:SavedItem,entries=catalog,blob=row){
  const server=mockServer(response({blobs:[blob]}));
  return refreshQueue([copy],true,entries).length || (await behind({...access(server),data:entries},[copy],server.signal)).length;
 }
 test('the name of an image led nowhere at the first copy and leads to a file now',async()=>{
  const server=mockServer();
  const e={...entry,id:'wiki39'};
  const before={...data,entries:[e]};
  expect(await saveCopy({...access(server),data:before},e,server.signal,undefined,{...note,content:'![[Photo.png]]'})).toBe(true);
  const copy={...first,entry:e,partial:true,assets:jest.mocked(putItem).mock.calls.at(-1)![3]};
  expect(copy.assets).toEqual([]);
  const after={...before,entries:[e,photo]};
  expect([...embedded(e.path,'![[Photo.png]]',after.entries).paths]).toEqual([photo.path]);
  expect(await attempts(copy,after)).toBe(1);
 });
 test('the first check after a start could not read the note',async()=>{
  const copy={...first,entry:{...entry,id:'restart39'},partial:true};
  const cat={...catalog,entries:[copy.entry,photo]};
  const server=mockServer(response({},500),...healthy);
  await recheckSaved({...access(server),data:cat},[copy],server.signal);
  expect(server.requests).toHaveLength(3);
  expect(putItem).not.toHaveBeenCalled();
  expect(await attempts(copy,cat)).toBe(1);
 });
 test('the server deleted the old version before the new one was ready',async()=>{
  const e={...entry,id:'gap39'};
  const cat={...catalog,entries:[e,photo]};
  const old={...first,entry:e,assets:[{path:photo.path,file:photo.id,blob:'old',size:32,digest:image.sha256,kind:'image' as const}]};
  jest.mocked(savedItems).mockResolvedValue([old]);
  const server=mockServer(response({blobs:[]}),response({error:'Blob not found'},404));
  expect(await saveCopy({...access(server),data:cat},e,server.signal,old,{...note,content:'![[Photo.png]]'})).toBe(true);
  expect(revokeAsset).toHaveBeenCalledWith(scope,'old');
  const copy={...old,partial:true,assets:jest.mocked(putItem).mock.calls.at(-1)![3]};
  expect(copy.assets).toEqual([]);
  expect(await attempts(copy,cat)).toBe(1);
 });
});
test('one list of versions that fails asks once whether the server is there, however many files the note has',async()=>{
 const server=mockServer(response({},500),...Array(64).fill(healthy).flat());
 const body=Array.from({length:64},(_,i)=>'![](../attachments/'+i+'.png)').join('\n\n');
 await saveCopy(access(server),entry,server.signal,first,{...note,content:body});
 expect(server.requests.filter(r=>r.url.includes('/health'))).toHaveLength(1);
 expect(server.requests.length).toBe(3);
});
test.each(['integrity','limit'])('a file that could not be used is replaced by one that can (%s)',async kind=>{
 const e={...entry,id:'bad39'+kind}, cat={...data,entries:[e]};
 const a=mockServer(response({blobs:[kind==='limit'?{...image,size:129*1024*1024}:image]}),response({direct:true,url:'https://files.example.org/x'}),new ReaderError('integrity'));
 expect(await saveCopy({...access(a),data:cat},e,a.signal,undefined,note)).toBe(true);
 const copy={...first,entry:e,partial:true,assets:jest.mocked(putItem).mock.calls.at(-1)![3]};
 expect(copy.assets).toEqual([]);
 const b=mockServer(response({blobs:[{...image,id:'smaller'}]}));
 expect([...refreshQueue([copy],true,cat),...await behind({...access(b),data:cat},[copy],b.signal)]).toHaveLength(1);
});
test('a version that the server refused is not looked for again until the server gives it, or after a new connection',async()=>{
 const old={...first,assets:[{path:image.relPath,blob:'old',size:32,digest:image.sha256,kind:'image' as const}]};
 const c=mockServer(response({blobs:[image]}),response({blobs:[image]}),response({blobs:[image]}));
 await holdAccess(scope,entry,new ReaderError('denied',1000,false,image.id),c.signal);
 expect(await behind(access(c),[old],c.signal)).toEqual([]);
 expect(await behind(access(c),[old],new AbortController().signal)).toEqual([old]);
 beginEntryCheck(c.signal).authorize({blob:image.id});
 expect(await behind(access(c),[old],c.signal)).toEqual([old]);
});
test('a file of a page that the server deleted is replaced by a new one',async()=>{
 const e={...entry,id:'html39',path:'index.html'};
 const cat={...data,entries:[e]};
 const old={...first,entry:e,assets:[{path:image.relPath,blob:'old',size:32,digest:image.sha256,kind:'asset' as const}]};
 jest.mocked(savedItems).mockResolvedValue([old]);
 const server=mockServer(response({blobs:[]}),response({error:'Blob not found'},404),response({blobs:[image]}));
 await saveCopy({...access(server),data:cat},e,server.signal,old,{...note,path:e.path,content:'<img src="attachments/test.png">'});
 const copy={...old,partial:true,assets:jest.mocked(putItem).mock.calls.at(-1)![3]};
 expect(copy.assets).toEqual([]);
 expect([...refreshQueue([copy],true,cat),...await behind({...access(server),data:cat},[copy],server.signal)]).toHaveLength(1);
});

// The server can stop a check at any point. What it stops must not be the same copies each time.
describe('the check of many copies', () => {
  const third = { ...first, entry: { ...entry, id: 'third', path: 'Third.md' } };
  // The storage keeps what a check stored, and gives the latest first.
  function store(saved: SavedItem[]) {
    for (const [, item, , assets, checkedAt, partial] of jest.mocked(putItem).mock.calls) {
      saved = saved.map(old => old.entry.id === item.id ? { ...old, assets, checkedAt, partial, pending: false } : old);
    }
    return saved.sort((a, b) => b.checkedAt - a.checkedAt);
  }

  // Each round the server gives some notes and then counts too many requests, or one note never gets an answer.
  async function rounds(saved: SavedItem[], count: number, allowed: number, never?: string, broken: string[] = []) {
    const next = { ...data, entries: saved.map(item => item.entry) }, { client } = mockServer();
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const done: string[][] = [];
    for (let round = 1; round <= count; round++) {
      let clock = round * 1000;
      now.mockImplementation(() => clock++);
      const answered: string[] = [];
      jest.spyOn(client, 'snapshot').mockImplementation(async (_, [id]) => {
        if (answered.length === allowed || id === never) throw new ReaderError('busy', Infinity);
        answered.push(id!);
        if (broken.includes(id!)) throw new ReaderError('invalid');
        const server = mockServer(response(snapshot), response(page(update('![[missing.png]]'), next.entries.find(item => item.id === id)!)));
        jest.spyOn(client, 'page').mockImplementation((...args) => server.client.page(...args));
        return server.client.snapshot(next.vault.id, [id!], server.signal);
      });
      jest.mocked(putItem).mockClear();
      const { signal } = mockServer();
      await recheckSaved({ scope, client, data: next, offline: false }, refreshQueue(saved, true, next), signal).catch(() => {});
      saved = store(saved);
      done.push(answered);
    }
    now.mockRestore();
    return { done, saved };
  }
  const lacking = [{ ...first, partial: true, checkedAt: 3 }, { ...second, partial: true, checkedAt: 2 }];

  test('starts with the hidden copy, before those that lack a file for good', async () => {
    const { done, saved } = await rounds([...lacking, { ...third, pending: true, checkedAt: 9 }], 1, 1);
    expect(done).toEqual([[third.entry.id]]);
    expect(saved.some(item => item.pending)).toBe(false);
  });

  test.each([[2, 1], [3, 1], [3, 2]])('reaches each of %i copies when the server allows %i a time', async (count, allowed) => {
    const { done } = await rounds([...lacking, { ...third, partial: true, checkedAt: 1 }].slice(0, count), 6, allowed);
    const seen = done.flat();
    for (const item of [first, second, third].slice(0, count)) {
      expect(seen.filter(id => id === item.entry.id).length).toBeGreaterThanOrEqual(Math.floor(6 * allowed / count));
    }
  });

  test('is not held up by copies whose answers cannot be used', async () => {
    const { done } = await rounds([...lacking, { ...third, partial: true, checkedAt: 1 }], 2, 2, undefined, [third.entry.id, second.entry.id]);
    expect(done).toEqual([[third.entry.id, second.entry.id], [entry.id, third.entry.id]]);
  });

  test('is not held up by a copy that never gets an answer', async () => {
    const { done } = await rounds([...lacking, { ...third, pending: true }], 6, 5, third.entry.id);
    expect(done.filter(ids => ids.includes(entry.id) && ids.includes(second.entry.id)).length).toBeGreaterThanOrEqual(2);
  });

  test.each([['too many requests', 429], ['a server that is busy', 503]])('ends at the list of versions, which every file needs (%s)', async (_, status) => {
    const files = Array.from({ length: 5 }, (_, i) => ({ ...data.entries[2]!, id: 'doc' + i, path: i + '.pdf' }));
    const server = mockServer(...files.map(() => response({}, status)));
    const items = files.map(entry => ({ ...first, entry, pending: true }));
    await expect(recheckSaved({ ...access(server), data: { ...data, entries: files } }, items, server.signal)).rejects.toMatchObject({ kind: 'busy' });
    expect(server.requests).toHaveLength(1);
  });

  test('asks for no more files of a note after the server counted too many requests', async () => {
    const images = Array.from({ length: 5 }, (_, i) => ({ ...image, id: 'b' + i, relPath: `attachments/${i}.png` }));
    const server = mockServer(response({ blobs: images }), response({}, 429));
    const body = images.map(({ relPath }) => `![](../${relPath})`).join('\n\n');
    expect(await saveCopy(access(server), entry, server.signal, undefined, { ...note, content: body })).toBe(true);
    expect(server.requests).toHaveLength(2);
  });
});

test('every address of a srcset is a file of the page, also next to a picture in the text itself', async () => {
  const paths = (srcset: string) => [...embedded('View.html', `<img srcset="${srcset}">`).paths];
  expect(paths('data:image/gif;base64,R0lGOD= 1x, photo.png 2x')).toEqual(['photo.png']);
  expect(paths('a.png 1x,b.png 2x')).toEqual(['a.png', 'b.png']);
  expect(paths('a.png, data:image/png;base64,AA, b.png 200w ')).toEqual(['a.png', 'b.png']);
  expect(paths('data:image/png;base64,AA 1x')).toEqual([]);
  // The page is not whole while that file is missing.
  const html = { ...entry, path: 'index.html' };
  const server = mockServer(response({ blobs: [] }));
  const content = '<img srcset="data:image/gif;base64,R0lGOD= 1x, photo.png 2x">';
  expect(await saveCopy({ ...access(server), data: { ...data, entries: [html] } }, html, server.signal, undefined, { ...note, path: html.path, content })).toBe(true);
});

test.each([
  ['a picture in an SVG', '<svg><image href="photo.png"/><image xlink:href="old.png"/></svg>', ['photo.png', 'old.png']],
  ['a script in an SVG', '<svg><script href="chart.js"></script></svg>', ['chart.js']],
  ['a picture for each resolution', `<style>a { background: image-set("a.png" 1x, 'b.png' type("image/png"), url(c.png) 3x) }</style>`, ['a.png', 'b.png', 'c.png']],
  ['a picture with an address for old browsers', '<svg><image xlink:href="old.png" href="new.png"/></svg>', ['new.png']],
  ['a picture without a resolution', `<style>a { background: -webkit-image-set("a.png", "b.png" 2x) }</style>`, ['a.png', 'b.png']],
  ['comments between the parts of a style', `<style>@import /* "x.css" */ "a.css"; b { background: url("b.png" /* url(y.png) */) }</style>`, ['a.css', 'b.png']],
  ['escapes in a style', String.raw`<style>a { background: url("a\"b.png"), url(c\ d.png), url('\65 .png') }</style>`, ['a"b.png', 'c d.png', 'e.png']],
  ['a space that is written as a code', String.raw`<style>a { background: url(photo\20 one.png) } b { background: url("photo\20 two.png") }</style>`, ['photo one.png', 'photo two.png']],
  ['names that are written as codes', String.raw`<style>@\69 mport "a.css"; b { background: u\72 l(b.png), \55\52\4c("c.png"), image\2dset("d.png" 1x) }</style>`, ['a.css', 'b.png', 'c.png', 'd.png']],
  ['a text in a style with a quote in it', String.raw`<style>a::after { content: "\"url(no.png)" } b { background: url(a.png) }</style>`, ['a.png']],
  ['a name that looks like an address', '<style>@namespace svg url(http://www.w3.org/2000/svg); a { background: url(a.png) }</style>', ['a.png']],
  ['a style that ends early', '<style>a { background: url(a.png</style>', ['a.png']],
  ['a button with a picture', '<input type="image" src="photo.png"><input type="text" src="no.png">', ['photo.png']],
  ['a style sheet that is loaded early', '<link rel="preload stylesheet" as="style" href="theme.css"><link rel="preload" href="no.css">', ['theme.css']],
  ['the picture of a video, which itself never opens', '<video poster="photo.png" src="a.mp4"><source src="b.mp4"></video>', ['photo.png']],
  ['an old background', '<body background="photo.png">', ['photo.png']],
  ['a comment in a style', '<style>/* a { background: url(old.png) } */ b { color: red }</style><p>Hello</p>', []],
  ['text in a style', `<style>a::after { content: "url(old.png)" } b { background: url( 'photo.png' ) }</style>`, ['photo.png']],
  ['each way to import a style', `<style>@import url("a.css"); @import 'b.css' screen; @import url(c.css);</style>`, ['a.css', 'b.css', 'c.css']],
])('a page is whole only with every file that it can load: %s', (_, html, files) => {
  const deps = embedded('View.html', html);
  expect([...deps.paths].sort()).toEqual([...files].sort());
  expect(deps.partial).toBe(false);
});

test('a srcset with only space is read at once', () => {
  const start = Date.now();
  expect(embedded('View.html', `<img srcset="${' '.repeat(100_000)}">`).paths.size).toBe(0);
  expect(Date.now() - start).toBeLessThan(1000);
});

test.each([
  ['a srcset with many brackets', `<img srcset="${'( '.repeat(100_000)}">`],
  ['a srcset with many commas', `<img srcset="a${','.repeat(100_000)}b">`],
  ['a page with deep nesting', '<div>'.repeat(100_000)],
  ['a page with many different format tags', Array.from({ length: 50_000 }, (_, i) => `<b a=${i}>`).join('')],
  ['an address of codes that does not end', `<style>a { background: url(${'\\aa'.repeat(26)}" }</style>`],
])('a damaged page is read at once: %s', (_, html) => {
  const start = Date.now();
  embedded('View.html', html);
  expect(Date.now() - start).toBeLessThan(1000);
});

test('a style sheet can have the line ends of Windows', () => {
  const deps = embedded('View.html', '<link rel="stylesheet" href="css/theme.css">');
  deps.addStylesheet('css/theme.css', 'a { background: url(photo\\20\r\none.png) }');
  expect([...deps.paths]).toEqual(['css/theme.css', 'css/photo one.png']);
});
