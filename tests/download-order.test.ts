import { ReaderError, type Reply } from '../src/server/client';
import { holdAccess, recheckSaved, scopeFor } from '../src/storage/downloads';
import { putItem, type SavedItem, type StoredAsset } from '../src/storage/library';
import { base, content, linked, data, entry, mockServer, page, response, snapshot, update } from './fixtures';

jest.mock('../src/platform/io', () => ({ discard: jest.fn() }));
jest.mock('../src/storage/library', () => ({
  clearVault: jest.fn(), hasAsset: jest.fn(), putItem: jest.fn(), rememberVault: jest.fn(),
  revokeAsset: jest.fn(), setPending: jest.fn(),
}));

const scope = scopeFor({ base, account: 'one' }, data.vault);
const file = { ...data.entries[2]!, id: entry.id };
const saved: SavedItem = { entry, checkedAt: 1, bytes: 10, assets: [], partial: false, pending: true };
const image = { id: 'photo', sha256: 'a'.repeat(64), size: 32, relPath: 'attachments/test.png', docId: null };
const pdf = { ...image, id: 'pdf', relPath: file.path, docId: file.id };
const access = ({ client }: ReturnType<typeof mockServer>) => ({
  client, scope, offline: false, data: { ...data, entries: [entry, file] },
});

// Wait for a particular request without relying on a timer or a number of microtasks.
function delayedReply<T>() {
  let start!: () => void, finish!: (value: T) => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const reply = new Promise<T>(resolve => { finish = resolve; });
  return {
    request: () => { start(); return reply; },
    wait: (work: Promise<unknown>) => Promise.race([started, work.then(() => { throw new Error('Request was skipped'); })]),
    finish,
  };
}

beforeEach(() => { jest.resetAllMocks(); });

test.each(['missing', 'denied'] as const)('a newer reader %s result blocks the older pin refresh for that note only', async kind => {
  const server = mockServer(response(snapshot), response({ blobs: [pdf] }));
  const delayed = delayedReply<Reply>();
  jest.spyOn(server.client, 'page').mockImplementationOnce(delayed.request);
  jest.spyOn(server.client, 'download').mockResolvedValue('pdf-handle');
  const work = recheckSaved(access(server), [saved, { ...saved, entry: file }], server.signal);
  await delayed.wait(work);
  await holdAccess(scope, entry, new ReaderError(kind), server.signal);
  delayed.finish(response(page(update('stale'))));
  await work;
  expect(jest.mocked(putItem).mock.calls.map(([, item]) => item)).toEqual([file]);

  const fresh = mockServer(response(snapshot), response(page(update('current'))));
  await recheckSaved(access(fresh), [saved], fresh.signal);
  expect(putItem).toHaveBeenLastCalledWith(scope, entry, 'current', [], expect.any(Number), false, true);
});

test('a file hold also rejects a late file transfer and leaves a same-ID note available', async () => {
  const server = mockServer(response({ blobs: [pdf] }), response(snapshot), response(page(update('current'))));
  const delayed = delayedReply<string>();
  jest.spyOn(server.client, 'download').mockImplementationOnce(delayed.request);
  const work = recheckSaved(access(server), [{ ...saved, entry: file }, saved], server.signal);
  await delayed.wait(work);
  await holdAccess(scope, file, new ReaderError('missing'), server.signal);
  delayed.finish('stale-pdf');
  await work;
  expect(jest.mocked(putItem).mock.calls.map(([, item]) => item)).toEqual([entry]);
});

test.each(['complete', 'interrupt'] as const)('a checked pin publishes text before its image check can %s', async outcome => {
  const old: StoredAsset = {
    blob: 'old', digest: 'b'.repeat(64), path: image.relPath, size: 20, kind: 'image', pending: true,
  };
  const server = mockServer(response(snapshot), response(page()));
  const delayed = delayedReply<Record<string, unknown>>();
  jest.spyOn(server.client, 'list').mockImplementationOnce(delayed.request);
  jest.spyOn(server.client, 'download').mockResolvedValue('new-image');
  const controller = new AbortController();
  const changed = jest.fn(async () => {});
  const work = recheckSaved(access(server), [{ ...saved, assets: [old] }], controller.signal, entry, changed);
  await delayed.wait(work);
  const interim = jest.mocked(putItem).mock.calls.slice();
  const published = changed.mock.calls.length;
  if (outcome === 'interrupt') controller.abort();
  delayed.finish({ blobs: [image] });
  if (outcome === 'interrupt') await expect(work).rejects.toMatchObject({ kind: 'cancelled' });
  else await work;

  // The file of this vault has the ID of the note.
  const wiki = { '|Journée/Données.pdf': { ...linked['|Journée/Données.pdf'], id: 'file:doc-1' } };
  expect(interim).toEqual([[scope, { ...entry, wiki }, content, [], expect.any(Number), true, true, true]]);
  expect(published).toBeGreaterThan(0);
  if (outcome === 'interrupt') {
    expect(putItem).toHaveBeenCalledTimes(1);
  } else {
    expect(putItem).toHaveBeenLastCalledWith(scope, { ...entry, wiki }, content,
      [expect.objectContaining({ blob: image.id, handle: 'new-image' })], expect.any(Number), false, true);
    expect(changed.mock.calls.length).toBeGreaterThan(published);
  }
});
