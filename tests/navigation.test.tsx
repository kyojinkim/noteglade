import { Alert } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { Documents } from '../src/screens/Documents';
import * as reader from '../src/viewers/Reader';
import { Client, ReaderError, type Reply } from '../src/server/client';
import { selectedHome, chooseHome } from '../src/storage/secrets';
import { thumbnail } from '../src/platform/io';
import { openSaved, putItem, readSaved, revokeAsset, savedItems, searchSaved, setPending, type SavedItem } from '../src/storage/library';
import { holdAccess } from '../src/storage/access';
import { loadCatalog } from '../src/storage/downloads';
import { Scope } from '../src/server/session';
import { base, data, entry, mockServer, opened, page, response, snapshot, update } from './fixtures';
import {
  choose, go, has, list, names, note, noteText, saved, screenPage, screens, send, tabs, tapHeader, tapNote, vault,
} from './native';

jest.mock('../src/platform/io', () => ({ discard: jest.fn(), thumbnail: jest.fn() }));
jest.mock('../src/storage/secrets', () => ({
  selectedHome: jest.fn(), chooseHome: jest.fn(), downloadsAllowed: async () => true, returnLimit: async () => '8h',
  lastVaultHome: async () => undefined, rememberVaultHome: jest.fn(),
  takePlace: jest.fn(async () => undefined), rememberPlace: jest.fn(async () => {}),
}));
jest.mock('../src/storage/library', () => ({
  savedItems: jest.fn().mockResolvedValue([]), setPending: jest.fn(), putItem: jest.fn().mockResolvedValue(undefined),
  openSaved: jest.fn(), hasAsset: jest.fn(async () => false), revokeAsset: jest.fn(async () => {}),
  readSaved: jest.fn(), searchSaved: jest.fn(), rememberVault: jest.fn(), approvedDashboards: jest.fn(async () => []),
}));

const credentials = { account: 'sample', email: 'example@example.org', token: 'synthetic', base };
const common = { signOut: jest.fn(), expired: jest.fn(), switching: new Scope(), switchVault: jest.fn(), initial: data };

function session(server: ReturnType<typeof mockServer>) {
  return { client: server.client, server: { base, features: ['bootstrap-only'] }, credentials };
}

beforeEach(() => {
  jest.mocked(selectedHome).mockResolvedValue(undefined);
  jest.mocked(chooseHome).mockResolvedValue();
});
afterEach(() => { jest.restoreAllMocks(); });

const shown = (text: string) => waitFor(() => expect(noteText()).toBe(text));
const unavailable = () => waitFor(() => expect(screenPage('status').title).toBe('Home unavailable'));

test('restores folders and layouts between tabs and never bulk loads documents', async () => {
  const api = mockServer();
  await render(<Documents {...common} session={session(api)} />);
  await unavailable();
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  await vault('browse', 'layout');
  expect(list()).toMatchObject({ folder: 'Journée', grid: false });
  await go('gallery');
  expect(list('gallery').count).toBe(3);
  await go('saved');
  expect(saved()).toMatchObject({ total: 0, hidden: 0 });
  await go('browse');
  expect(list()).toMatchObject({ folder: 'Journée', grid: false });
  await go('browse');
  expect(list().folder).toBe('');
  expect(api.requests).toHaveLength(0);
});

test('a personal Home is read instead of the shared page and full screen restores tabs', async () => {
  jest.mocked(selectedHome).mockResolvedValue(entry.id);
  const api = mockServer(response(snapshot), response(page(update('My personal note'))));
  await render(<Documents {...common} session={session(api)} initial={{ ...data, home: data.entries[1] }} />);
  await shown('My personal note');
  await tapNote('full');
  expect(tabs().fullScreen).toBe(true);
  await send('bar', 'done');
  expect(tabs().fullScreen).toBe(false);
  expect(JSON.parse(api.requests[0]!.body!)).toEqual({ only: [entry.id] });
  expect(api.requests).toHaveLength(2);
});

const pendingHome = { entry, checkedAt: 5, bytes: 10, assets: [], partial: false, pending: true };

test.each(['personal', 'shared'])('a saved %s Home shares the opening read once and refreshes from the server', async kind => {
  const other = data.entries[1]!;
  if (kind === 'personal') jest.mocked(selectedHome).mockResolvedValue(entry.id);
  const initial = { ...data, home: kind === 'personal' ? other : entry };
  jest.mocked(savedItems).mockResolvedValueOnce([{ ...pendingHome, entry: other }, pendingHome]);
  const api = mockServer(
    response(snapshot), response(page(update('Opening snapshot'))),
    response(snapshot), response(page(update('Another download'), other)),
    response(snapshot), response(page(update('Refreshed snapshot'))),
    response(snapshot), response(page(update('Reopened snapshot'))),
  );
  await render(<Documents {...common} initial={initial} session={session(api)} />);
  await shown('Opening snapshot');
  expect(putItem).toHaveBeenCalledWith(expect.anything(), entry, 'Opening snapshot', [], expect.any(Number), false, true);
  expect(api.requests.filter(q => q.body).map(q => JSON.parse(q.body!).only)).toEqual([[entry.id], [other.id]]);
  await tapNote('options');
  await choose('Refresh');
  await shown('Refreshed snapshot');
  await go('browse');
  await go('home');
  await shown('Reopened snapshot');
  expect(api.requests).toHaveLength(8);
});

test('leaving Home before the reader mounts discards its unused opening snapshot', async () => {
  const deferred = jest.spyOn(reader, 'Reader').mockImplementation(() => <></>);
  jest.mocked(savedItems).mockResolvedValueOnce([pendingHome]);
  const api = mockServer(
    response(snapshot), response(page(update('Never opened'))),
    response(snapshot), response(page(update('Live on return'))),
  );
  await render(<Documents {...common} initial={{ ...data, home: entry }} session={session(api)} />);
  await waitFor(() => expect(putItem).toHaveBeenCalledWith(expect.anything(), entry,
    'Never opened', [], expect.any(Number), false, true));
  await go('browse');
  deferred.mockRestore();
  await go('home');
  await shown('Live on return');
  expect(api.requests).toHaveLength(4);
});

test('a failed opening recheck is not replayed on retry', async () => {
  jest.mocked(savedItems).mockResolvedValueOnce([pendingHome]);
  const api = mockServer(response({}, 500), response({}, 500), response(snapshot), response(page(update('Retried live'))));
  await render(<Documents {...common} initial={{ ...data, home: entry }} session={session(api)} />);
  await waitFor(() => expect(note().error).toBeTruthy());
  await tapNote('retry');
  await shown('Retried live');
  // The failed read, the question whether the server is there, and the retry.
  expect(api.requests).toHaveLength(4);
});

test('switching offline cancels the shared read and rejects its late snapshot', async () => {
  let release!: (reply: Reply) => void;
  const delayed = new Promise<Reply>(resolve => { release = resolve; });
  const send = jest.fn(async (r: { body?: string }, _signal: AbortSignal) => r.body ? response(snapshot) : delayed);
  const online = { ...session(mockServer()), client: new Client(base, send, 'synthetic') };
  const initial = { ...data, home: entry };
  jest.mocked(savedItems).mockResolvedValueOnce([pendingHome]).mockResolvedValueOnce([pendingHome]);
  const root = await render(<Documents {...common} initial={initial} session={online} />);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  const signal = send.mock.calls[0]![1];
  await root.rerender(<Documents {...common} initial={initial} session={{ ...session(mockServer()), offline: true }} />);
  await screen.findByText('Offline · Saved items only');
  expect(signal.aborted).toBe(true);
  await act(async () => { release(response(page(update('Obsolete snapshot')))); });
  expect(noteText()).toBe('');
  expect(putItem).not.toHaveBeenCalledWith(expect.anything(), entry, 'Obsolete snapshot',
    expect.anything(), expect.anything(), expect.anything(), expect.anything());
});

test('a missing personal page never silently opens another note, and can be replaced', async () => {
  jest.mocked(selectedHome).mockResolvedValue('no-longer-listed');
  const api = mockServer(response(snapshot), response(page(update('My chosen Home'))));
  await render(<Documents {...common} session={session(api)} initial={{ ...data, home: data.entries[1] }} />);
  await unavailable();
  await send('status', 'choose');
  expect(api.requests).toHaveLength(0);
  await send('home', 'open', 'note:' + entry.id);
  await shown('My chosen Home');
  expect(chooseHome).toHaveBeenCalledWith(credentials, data.vault.id, entry.id);
});

test('refresh from settings preserves the same folder while replacing the authorized catalog', async () => {
  const api = mockServer(response({ folders: [{ path: 'Journée', id: 'folder' }] }),
    response({ notes: [{ id: 'replacement', rel_path: 'Journée/Updated.md' }] }), response({ files: [] }));
  await render(<Documents {...common} session={session(api)} />);
  await unavailable();
  await send('status', 'browse');
  await vault('browse', 'folder', 'Journée');
  await go('settings');
  await send('settings', 'refresh');
  await waitFor(() => expect(screens()).toContain('settings'));
  await go('browse');
  expect(list().folder).toBe('Journée');
  expect(names()).toEqual(['Updated']);
  expect(api.requests).toHaveLength(3);
});

test('offline tabs show only verified items, and one search finds their text without network', async () => {
  const server = mockServer();
  const visible: SavedItem = { entry, checkedAt: 100, partial: false, pending: false, assets: [], bytes: 36 };
  jest.mocked(savedItems).mockResolvedValueOnce([visible, { ...visible, pending: true,
    entry: { ...data.entries[1]!, title: 'Pending note' } }]);
  jest.mocked(searchSaved).mockResolvedValue([entry]);
  jest.mocked(readSaved).mockResolvedValue({ content: 'Genève', path: entry.path, checkedAt: 100 });
  await render(<Documents {...common} session={{ ...session(server), offline: true }} />);
  await screen.findByText('Offline · Saved items only');
  for (const tab of ['browse', 'gallery', 'saved'] as const) {
    await go(tab);
    await go('search');
    await vault('search', 'query', 'Genève');
    await waitFor(() => expect(names('results')).toEqual(['Réunion']));
    expect(tabs().browse + tabs().gallery + tabs().results).not.toContain('Pending note');
  }
  await vault('search', 'open', 'note:' + entry.id);
  await shown('Genève');
  expect(readSaved).toHaveBeenCalledWith({ account: 'sample', base, vault: 'personal' }, entry);
  // The same question about the same items is answered from memory.
  expect(jest.mocked(searchSaved).mock.calls).toEqual([[{ account: 'sample', base, vault: 'personal' }, 'Genève']]);
  expect(server.requests).toHaveLength(0);
});

test('a reconnect hides an open entry that the new list no longer holds', async () => {
  const offline = mockServer(), live = mockServer(response({ folders: [] }), response({ notes: [] }), response({ files: [] }));
  jest.mocked(selectedHome).mockResolvedValue(entry.id);
  const pin = { entry, assets: [], checkedAt: 90, pending: false, partial: false, bytes: 99 };
  jest.mocked(savedItems).mockResolvedValue([pin]);
  jest.mocked(setPending).mockImplementationOnce(async (_, _kind, ids) => {
    expect(ids).toContain(entry.id);
    jest.mocked(savedItems).mockResolvedValue([{ ...pin, pending: true }]);
  });
  jest.mocked(readSaved).mockResolvedValueOnce({ content: 'Offline previously authorized', path: entry.path, checkedAt: 90 });
  const root = await render(<Documents {...common} session={{ ...session(offline), offline: true }} />);
  await shown('Offline previously authorized');
  await root.rerender(<Documents {...common} session={session(live)} initial={await loadCatalog(session(live), data.vault, live.signal)} />);
  await unavailable();
  expect(has('ReaderNoteView')).toBe(false);
  await go('saved');
  expect(saved()).toMatchObject({ hidden: 1, rows: [] });
  expect(offline.requests).toHaveLength(0);
  jest.mocked(savedItems).mockResolvedValue([]);
});

test.each(['browse', 'gallery'] as const)('%s pull keeps rows until the replacement catalog is ready', async tab => {
  let finish!: (result: Reply) => void;
  const pending = new Promise<Reply>(resolve => { finish = resolve; });
  const api = mockServer(response({ folders: [{ path: 'Journée', id: 'folder' }] }), response({ files: [] }));
  const client = new Client(base, (options, signal) =>
    options.url.includes('/api/notes') ? pending : api.send(options, signal), 'test-token');
  await render(<Documents {...common} session={{ ...session(api), client }} />);
  await unavailable();
  await go(tab);
  if (tab === 'browse') await vault(tab, 'folder', 'Journée');
  const before = list(tab);
  await vault(tab, 'refresh', 'pull-1');
  expect(list(tab)).toEqual(before);
  expect(tabs().refreshDone).toBe('');
  await vault(tab, 'refresh');
  expect(api.requests).toHaveLength(2);
  await act(async () => finish(response({ notes: [{ id: 'replacement', rel_path: 'Journée/Updated.md' }] })));
  await waitFor(() => expect(tabs().refreshDone).toBe('pull-1'));
  expect(list(tab).folder).toBe(before.folder);
  expect(names(tab)).toEqual(['Updated']);
});

test.each([['another', 'new', 1], ['the same', 'old', 0]] as const)(
  'a pull finds a file that has %s version at its path, although its date did not change', async (_, listed, saves) => {
  const file = data.entries[2]!, digest = 'a'.repeat(64);
  const copy: SavedItem = { entry: file, checkedAt: 1, bytes: 9, partial: false, pending: false,
    assets: [{ path: file.path, blob: 'old', digest, size: 9, kind: 'pdf', file: file.id }] };
  jest.mocked(savedItems).mockResolvedValue([copy]);
  jest.mocked(putItem).mockClear();
  const asked: string[] = [];
  const client = new Client(base, async ({ url }) => {
    const route = url.slice(base.length).split('?')[0]!;
    asked.push(route);
    switch (route) {
      case '/api/folders': return response({ folders: [{ path: 'Journée', id: 'folder' }] });
      case '/api/notes': return response({ notes: [] });
      case '/api/files': return response({ files: [{ id: file.id, path: file.path }] });
      case '/api/vaults/personal/blobs': return response({ blobs: [{ id: listed, docId: file.id, sha256: digest, size: 9, relPath: file.path }] });
      case '/api/blobs/new/url': return response({ direct: false });
      case '/api/blobs/new': return { ...response(''), handle: 'fresh' };
      default: throw new Error('Unexpected request ' + route);
    }
  }, 'test-token');
  await render(<Documents {...common} session={{ ...session(mockServer()), client }} />);
  await unavailable();
  await go('browse');
  expect(asked).toEqual([]);
  await vault('browse', 'refresh', 'pull');
  await waitFor(() => expect(tabs().refreshDone).toBe('pull'));
  await waitFor(() => expect(putItem).toHaveBeenCalledTimes(saves));
  if (saves) expect(jest.mocked(putItem).mock.calls[0]![3]).toEqual([expect.objectContaining({ blob: 'new', handle: 'fresh' })]);
  expect(asked.filter(route => route === '/api/vaults/personal/blobs')).toHaveLength(1 + saves);
  jest.mocked(savedItems).mockResolvedValue([]);
});

test('a temporary pull failure keeps the gallery and reports the error', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const api = mockServer(response({}, 503), response({ notes: [] }), response({ files: [] }));
  await render(<Documents {...common} session={session(api)} />);
  await unavailable();
  await go('gallery');
  const before = list('gallery');
  await vault('gallery', 'refresh', 'failed');
  await waitFor(() => expect(tabs().refreshDone).toBe('failed'));
  expect(alert).toHaveBeenCalledWith('Couldn’t refresh', expect.any(String));
  expect(list('gallery')).toEqual(before);
});

test('the refusal of an image that is saved only with a note takes its preview away', async () => {
  const photo = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Journée/Photo.png' };
  const asset = { path: photo.path, blob: 'last', kind: 'image' as const, digest: 'a'.repeat(64), size: 33 };
  const copy: SavedItem = { ...pendingHome, pending: false, assets: [asset] };
  const text = response(page(update('![x](Photo.png)')));
  jest.mocked(savedItems).mockResolvedValue([copy]);
  jest.mocked(openSaved).mockImplementation(async (_, holder) => {
    if (holder.id !== entry.id) throw new Error();
    return { ...opened('kept'), file: photo.id };
  });
  jest.mocked(thumbnail).mockResolvedValue('PREVIEW');
  let finish!: (reply: Reply) => void;
  const api = mockServer(response(snapshot), text, response({ blobs: [{ id: asset.blob, docId: photo.id, size: asset.size, sha256: asset.digest }] }),
    new Promise<Reply>(resolve => { finish = resolve; }), response(snapshot), text, response({ error: 'Internal error' }, 500));
  await render(<Documents {...common} session={{ ...session(api), checked: new Set() }} initial={{ ...data, entries: [entry, photo] }} />);
  await waitFor(() => expect(api.requests).toHaveLength(4));
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  await vault('browse', 'open', 'note:' + entry.id);
  await waitFor(() => expect(note().images).toHaveLength(1));
  await tapNote('load', '0');
  await waitFor(() => expect(note().images[0].handle).toBe('kept'));
  await tapNote('image', '0');
  await tapHeader('back');
  await tapNote('back');
  await go('gallery');
  await waitFor(() => expect(tabs().gallery).toContain('PREVIEW'));
  jest.mocked(savedItems).mockResolvedValue([{ ...copy, partial: true, assets: [] }]);
  await act(async () => { finish(response({ error: 'Blob not found' }, 404)); });
  expect(revokeAsset).toHaveBeenCalled();
  expect(tabs().gallery).not.toContain('PREVIEW');
});

test.each([['list', false], ['note', false], ['list', true]])('the refusal of a version takes away the preview of an image that is not saved (opened from the %s, older one saved: %s)', async (from, older) => {
  const photo = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Journée/Photo.png' };
  jest.mocked(savedItems).mockResolvedValue(older ? [{ ...pendingHome, pending: false, entry: { ...entry, longNoteAssets: true },
    assets: [{ path: photo.path, blob: 'other', file: photo.id, kind: 'image', digest: 'b'.repeat(64), size: 30 }] }] : []);
  jest.mocked(thumbnail).mockResolvedValue('PREVIEW');
  jest.mocked(openSaved).mockRejectedValue(new Error());
  const text = [response(snapshot), response(page(update('![x](Photo.png)')))];
  const api = mockServer(...from === 'note' ? text : [], response({ blobs: [{ id: 'live', docId: photo.id, size: 33, sha256: 'a'.repeat(64) }] }));
  jest.spyOn(api.client, 'download').mockResolvedValue('open');
  const current = { ...session(api), checked: new Set([data.vault.id]) }, scope = { base, account: credentials.account, vault: data.vault.id };
  await render(<Documents {...common} session={current} initial={{ ...data, entries: [entry, photo] }} />);
  await unavailable();
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  if (from === 'note') {
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(note().images).toHaveLength(1));
    await tapNote('load', '0');
    await waitFor(() => expect(note().images[0].handle).toBe('open'));
    await tapNote('image', '0');
  } else await vault('browse', 'open', 'file:' + photo.id);
  await waitFor(() => expect(thumbnail).toHaveBeenCalledWith('open'));
  await tapHeader('back');
  if (from === 'note') await tapNote('back');
  await go('gallery');
  await waitFor(() => expect(tabs().gallery).toContain('PREVIEW'));
  const refuse = (blob: string) => act(() => holdAccess(scope, entry, new ReaderError('denied', undefined, false, blob), new AbortController().signal));
  await refuse('other');
  expect(tabs().gallery).toContain('PREVIEW');
  await refuse('live');
  expect(tabs().gallery).not.toContain('PREVIEW');
});

test.each(['denied', undefined] as const)('a picture that is ready only after the refusal of its file stays out of the Gallery (%s)', async refusal => {
  const photo = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Journée/Photo.png' };
  let finish!: (jpeg: string) => void;
  jest.mocked(savedItems).mockResolvedValue([]);
  jest.mocked(thumbnail).mockReset().mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(null);
  const api = mockServer(response({ blobs: [{ id: 'live', docId: photo.id, size: 33, sha256: 'a'.repeat(64) }] }));
  jest.spyOn(api.client, 'download').mockResolvedValue('open');
  const current = { ...session(api), checked: new Set([data.vault.id]) }, scope = { base, account: credentials.account, vault: data.vault.id };
  await render(<Documents {...common} session={current} initial={{ ...data, entries: [entry, photo] }} />);
  await unavailable();
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  await vault('browse', 'open', 'file:' + photo.id);
  await waitFor(() => expect(thumbnail).toHaveBeenCalledWith('open'));
  await act(async () => {
    // The image is still on the screen when the picture arrives.
    if (refusal) void holdAccess(scope, entry, new ReaderError(refusal, undefined, false, 'live'), new AbortController().signal);
    finish('PREVIEW');
  });
  await tapHeader('back');
  await go('gallery');
  if (refusal) expect(tabs().gallery).not.toContain('PREVIEW');
  else expect(tabs().gallery).toContain('PREVIEW');
});

test('the refusal of a newer version that a note asks for leaves the preview of the version that was open', async () => {
  const photo = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Journée/Photo.png' };
  const listed = (id: string) => response({ blobs: [{ id, docId: photo.id, size: 33, sha256: 'a'.repeat(64) }] });
  jest.mocked(savedItems).mockResolvedValue([]);
  jest.mocked(thumbnail).mockResolvedValue('PREVIEW');
  jest.mocked(openSaved).mockRejectedValue(new Error());
  const api = mockServer(listed('live'), response(snapshot), response(page(update('![x](Photo.png)'))), listed('newer'));
  jest.spyOn(api.client, 'download').mockResolvedValueOnce('open').mockRejectedValue(new ReaderError('denied', undefined, false, 'newer'));
  await render(<Documents {...common} session={session(api)} initial={{ ...data, entries: [entry, photo] }} />);
  await unavailable();
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  await vault('browse', 'open', 'file:' + photo.id);
  await waitFor(() => expect(thumbnail).toHaveBeenCalledWith('open'));
  await tapHeader('back');
  await vault('browse', 'open', 'note:' + entry.id);
  await waitFor(() => expect(note().images).toHaveLength(1));
  await tapNote('load', '0');
  await waitFor(() => expect(note().images[0].error).toBeTruthy());
  expect(revokeAsset).toHaveBeenLastCalledWith(expect.anything(), 'newer');
  await tapNote('back');
  await go('gallery');
  expect(tabs().gallery).toContain('PREVIEW');
});
