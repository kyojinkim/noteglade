import { act, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { Documents } from '../src/screens/Documents';
import { VaultSwitch } from '../src/screens/VaultSwitch';
import type { Catalog } from '../src/server/catalog';
import { ReaderError, type Reply } from '../src/server/client';
import { suspendAccount, watchHolds } from '../src/storage/access';
import { useCopies } from '../src/storage/Copies';
import type { SavedItem } from '../src/storage/library';
import { loadCatalog } from '../src/storage/downloads';
import { Scope } from '../src/server/session';
import { base, data, entry, mockServer, opened, page, response, snapshot, update } from './fixtures';
import { choose, go, has, list, view, note, noteText, offline as mockOffline, saved as savedPage, screenPage, send, tabs, tapNote, vault } from './native';

jest.mock('../src/platform/io', () => ({ discard: jest.fn(async () => {}), thumbnail: jest.fn(async () => null) }));
jest.mock('../src/storage/secrets', () => ({
  selectedHome: jest.fn(), downloadsAllowed: async () => true, lastVaultHome: async () => undefined, rememberVaultHome: jest.fn(),
  takePlace: jest.fn(async () => undefined), rememberPlace: jest.fn(async () => {}),
  returnLimit: jest.fn(async () => undefined),
}));

const credentials = { base, account: 'reader', email: 'reader@example.org', token: 'synthetic' };
const common = { expired: jest.fn(), signOut: jest.fn(), switching: new Scope(), switchVault: jest.fn(), initial: data };
const session = ({ client }: ReturnType<typeof mockServer>) => ({ credentials, server: { base, features: ['bootstrap-only'] }, client });
const offline = { ...session(mockServer()), offline: true };
const pin: SavedItem = { entry, checkedAt: 100, bytes: 15, assets: [], pending: false, partial: false };
const homeless = () => waitFor(() => expect(screenPage('status').title).toBe('Home unavailable'));
let saved: SavedItem[];

beforeEach(() => {
  saved = [pin];
  // Preserve state across unmounts and reconnects, like ReaderIO.
  mockOffline.mockReset().mockImplementation(async input => {
    const cmd = JSON.parse(input);
    if (cmd.op !== 'vaultIds' && cmd.vault !== data.vault.id) throw new Error('Unexpected vault');
    switch (cmd.op) {
      case 'items': return JSON.stringify(saved);
      // A copy from an older version of the app is looked through once. This one has no images.
      case 'auditRead': return JSON.stringify({ content: '' });
      case 'vaultIds': return JSON.stringify([data.vault.id]);
      case 'clearVault': saved = []; break;
      case 'pending':
        saved = saved.map(item => !cmd.ids || cmd.kind === item.entry.kind && cmd.ids.includes(item.entry.id)
          ? { ...item, pending: true } : item).map(item => cmd.kind !== 'file' || !item.assets.some(asset => cmd.ids.includes(asset.file)) ? item
          : { ...item, partial: true, assets: item.assets.map(asset => cmd.ids.includes(asset.file) ? { ...asset, pending: true } : asset) });
        break;
      case 'put':
        if (cmd.pinned) saved = [...saved.filter(item => item.entry.id !== cmd.entry.id), { ...pin, entry: cmd.entry }];
        break;
    }
    return 'null';
  });
});
afterEach(() => { jest.restoreAllMocks(); });

test.each([
  ['redirect', false], ['invalid', false], ['integrity', false], ['limit', false], ['expired', false], ['storage', false],
  ['denied', true], ['missing', true], ['deviceKey', true], ['version', true],
] as const)('a failed read (%s) blocks its copy only when the server refused it', async (kind, blocked) => {
  const access = { scope: { base, account: 'reader', vault: data.vault.id }, data, client: mockServer().client, offline: false };
  const { result } = await renderHook(() => useCopies({ access, items: saved, allowed: true, controller: new AbortController(),
    checking: false, changed: jest.fn(), denied: jest.fn(), doubt: jest.fn(), expired: jest.fn() }));
  await act(async () => { result.current.failed(entry, new ReaderError(kind)); });
  expect(saved.map(item => item.pending)).toEqual([blocked]);
});

test.each([['missing', true], ['denied', true], ['network', false], ['limit', false]] as const)(
  'a failed read (%s) of a document without a copy tells its preview and the search only about a refusal', async (kind, told) => {
    const access = { scope: { base, account: 'reader', vault: data.vault.id }, data, client: mockServer().client, offline: false };
    const controller = new AbortController(), watcher = jest.fn();
    watchHolds(controller.signal, watcher);
    const { result } = await renderHook(() => useCopies({ access, items: [], allowed: true, controller,
      checking: false, changed: jest.fn(), denied: jest.fn(), doubt: jest.fn(), expired: jest.fn() }));
    await act(async () => { result.current.failed(entry, new ReaderError(kind)); });
    expect(watcher.mock.calls).toEqual(told ? [[new Set(['note:' + entry.id])]] : []);
  });

test('a phone without space for the name of the vault still opens it', async () => {
  const store = mockOffline.getMockImplementation()!;
  mockOffline.mockImplementation(async input => {
    if (JSON.parse(input).op === 'remember') throw new Error('Full');
    return store(input);
  });
  await render(<Documents {...common} session={session(mockServer())} />);
  await homeless();
});

test('a successful online retry can show and cache a previously unavailable saved note', async () => {
  const api = mockServer(response({ ...snapshot, docs: 0 }), response(snapshot), response(page(update('Restored permitted text'))));
  await render(<Documents {...common} initial={{ ...data, home: entry }} session={session(api)} />);
  await waitFor(() => expect(note().error).toBeTruthy());
  await tapNote('retry');
  await waitFor(() => expect(noteText()).toBe('Restored permitted text'));
  const writes = mockOffline.mock.calls.map(([input]) => JSON.parse(input)).filter(cmd => cmd.op === 'put');
  expect(writes).toHaveLength(1);
  await tapNote('options');
  await choose('Save offline');
  await waitFor(() => expect(saved[0]?.pending).toBe(false));
});

test('a search that reports lost membership clears this vault even when an earlier saved read completes later', async () => {
  const other = data.entries[1]!;
  saved.push({ ...pin, entry: other, pending: true });
  // The search route sends no code with this denial.
  const api = mockServer(response(snapshot), response({ error: 'Not a member of this vault' }, 403));
  let finish!: (reply: Reply) => void;
  const delayed = new Promise<Reply>(resolve => { finish = resolve; });
  const read = jest.spyOn(api.client, 'page').mockReturnValueOnce(delayed);
  const view = await render(<Documents {...common} session={session(api)} />);
  await homeless();
  await waitFor(() => expect(read).toHaveBeenCalled());
  await go('search');
  await vault('search', 'query', 'meeting');
  await waitFor(() => expect(api.requests.some(item => item.url.includes('/search?'))).toBe(true));
  await act(async () => { finish(response(page(update('Obsolete'), other))); });
  expect(saved).toEqual([]);
  await view.rerender(<Documents {...common} session={offline} />);
  await waitFor(() => expect(tabs().results && list('results')).toMatchObject({ offline: true, count: 0 }));
  await go('saved');
  expect(savedPage()).toMatchObject({ total: 0, hidden: 0 });
});

test('a proxy 403 while searching never erases downloads', async () => {
  const api = mockServer(response('<html>VPN sign in</html>', 403));
  await render(<Documents {...common} session={session(api)} />);
  await homeless();
  await go('search');
  await vault('search', 'query', 'meeting');
  await waitFor(() => expect(list('results').error).toMatch('Could not reach the server'));
  expect(saved.map(item => item.entry)).toEqual([entry]);
});

test.each(['missing', 'moved'])('switching back holds a %s note until verified and keeps its saved bytes', async state => {
  const notes = state === 'missing' ? [] : [{ id: entry.id, rel_path: 'Renamed.md' }];
  const api = mockServer(response({ vaults: [data.vault] }), response({ folders: [] }), response({ notes }),
    response({ files: [] }), response({ ...snapshot, docs: 0 }));
  const online = session(api);
  const open = jest.fn<void, [Catalog]>();
  const view = await render(<VaultSwitch scope={new Scope()} currentId="other" session={online} open={open} close={jest.fn()}
    expired={common.expired} signOut={common.signOut} />);
  await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
  await send('vaults', 'open', data.vault.id);
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  const initial = open.mock.calls[0]![0];
  await view.rerender(<Documents {...common} initial={initial} session={online} />);
  await homeless();
  await view.rerender(<Documents {...common} initial={initial} session={offline} />);
  await screen.findByText('Offline · Saved items only');
  await go('saved');
  expect(savedPage()).toMatchObject({ hidden: 1, rows: [] });
  expect(saved).toEqual([{ ...pin, pending: true }]);
});

test('a moved note that the server does not answer about keeps its copy', async () => {
  const moved = { ...entry, path: 'Renamed.md', name: 'Renamed.md' }, listed = { ...data, entries: [moved] };
  const view = await render(<Documents {...common} initial={listed} session={session(mockServer(response({ error: 'Internal error' }, 500)))} />);
  await homeless();
  await view.rerender(<Documents {...common} initial={listed} session={offline} />);
  await screen.findByText('Offline · Saved items only');
  await go('saved');
  expect(savedPage()).toMatchObject({ hidden: 0, total: 1 });
});

test('a folder search that finds a note refused suspends its copy', async () => {
  const others = Array.from({ length: 100 }, (_, i) => ({ kind: 'note', docId: 'n' + i, score: 0.9 }));
  const api = mockServer(response({ results: others }), response({ ...snapshot, docs: 0 }));
  await render(<Documents {...common} initial={{ ...data, entries: [entry] }} session={session(api)} />);
  await homeless();
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  await go('search');
  await vault('search', 'query', 'meeting');
  await waitFor(() => expect(saved.map(item => item.pending)).toEqual([true]));
  expect(api.requests).toHaveLength(2);
});

test('the switcher closes the open vault that the server no longer lists, before a late answer can bring its copy back', async () => {
  const other = data.entries[1]!;
  saved.push({ ...pin, entry: other, pending: true });
  let finish!: (reply: Reply) => void;
  const delayed = new Promise<Reply>(resolve => { finish = resolve; });
  const api = mockServer(response(snapshot), response({ vaults: [{ id: 'other', name: 'Other' }] }));
  const read = jest.spyOn(api.client, 'page').mockReturnValueOnce(delayed);
  await render(<Documents {...common} session={session(api)} />);
  await homeless();
  await waitFor(() => expect(read).toHaveBeenCalled());
  await go('settings');
  await send('settings', 'switch');
  await waitFor(() => expect(screenPage('vaults').vaults).toMatchObject([{ id: 'other', name: 'Other' }]));
  await act(async () => { finish(response(page(update('Late'), other))); });
  expect(saved.map(item => item.pending)).toEqual([true, true]);
  // The other vaults stay in reach. Without a choice, the closed vault does not come back.
  await send('vaults', 'back');
  await waitFor(() => expect(screenPage('status')).toMatchObject({ busy: false, title: 'Couldn’t check access' }));
});

test('a refusal of the account also ends a check of the vault that has not finished', async () => {
  const store = mockOffline.getMockImplementation()!;
  let finish = () => {};
  const held = new Promise<void>(resolve => { finish = resolve; });
  mockOffline.mockImplementation(async input => {
    const { op } = JSON.parse(input);
    if (op === 'pendingAccount') return 'null';
    const reply = await store(input);
    if (op === 'items') await held;
    return reply;
  });
  await render(<Documents {...common} session={offline} />);
  await act(async () => { await suspendAccount(credentials, 'Refused'); });
  await act(async () => { finish(); });
  expect(screenPage('status')).toMatchObject({ busy: false, error: 'Refused' });
  expect(screen.queryByText('Offline · Saved items only')).toBeNull();
});

test('a pull that confirms membership loss hides the list and clears saved data', async () => {
  const api = mockServer(response({ error: 'Not a member of this vault' }, 403),
    response({ notes: [] }), response({ files: [] }));
  await render(<Documents {...common} session={session(api)} />);
  await homeless();
  await go('browse');
  await vault('browse', 'refresh', 'revoked');
  await waitFor(() => expect(screenPage('status').title).toBe('Couldn’t check access'));
  expect(tabs().browse).toBe('');
  expect(saved).toEqual([]);
});

test('a list that misses a saved note takes its mark away, also when another list fails', async () => {
  const api = mockServer(response({ folders: [] }), response({ notes: [] }), response({ error: 'Internal error' }, 500));
  await render(<Documents {...common} session={session(api)} />);
  await homeless();
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  const mark = () => (list().rows as { item?: { id: string; saved?: string } }[]).find(row => row.item?.id === 'note:' + entry.id)?.item?.saved;
  expect(mark()).toBeTruthy();
  await vault('browse', 'refresh', 'pull');
  await waitFor(() => expect(saved[0]?.pending).toBe(true));
  await waitFor(() => expect(tabs().refreshDone).toBe('pull'));
  expect(mark()).toBeFalsy();
  await go('saved');
  expect(savedPage()).toMatchObject({ hidden: 1, rows: [] });
});

test('an unknown vault suspends every copy in it, not only the document that was asked for', async () => {
  saved = [entry, data.entries[1]!].map(entry => ({ ...pin, entry }));
  const api = mockServer(response({ error: 'Unknown vault', code: 'unknown_vault' }, 404));
  await render(<Documents {...common} initial={{ ...data, home: entry }} session={session(api)} />);
  await waitFor(() => expect(saved.map(item => item.pending)).toEqual([true, true]));
  expect(screenPage('status')).toMatchObject({ title: 'Couldn’t check access', error: 'This vault is unavailable. Refresh the list and try again.' });
});

test.each([[true, true], [false, true], [true, false]])('a file that the server no longer lists is not shown from the copy of a note (on screen: %s, storage readable: %s)', async (early, readable) => {
  const photo = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Journée/Photo.png' };
  const assets = [{ kind: 'image' as const, blob: 'shared', path: photo.path, size: 10, digest: 'b'.repeat(64), file: photo.id }];
  saved = [{ ...pin, entry: { ...entry, wiki: { 'Photo.png': { path: photo.path, id: 'file:photo' } } }, assets }];
  const store = mockOffline.getMockImplementation()!;
  let held = false, broken = false;
  mockOffline.mockImplementation(async input => {
    const cmd = JSON.parse(input);
    if (cmd.op === 'read') return JSON.stringify({ content: '![[Photo.png]]\n\nSee [[Photo.png|photo]]', path: entry.path, checkedAt: 1, assets, wiki: (saved[0]!.entry as { wiki?: object }).wiki });
    if (cmd.op === 'items' && broken) throw new Error('unreadable');
    // A slow storage still opens what it had.
    if (cmd.op === 'open') return JSON.stringify({ ...opened('kept', 'shared'), file: photo.id });
    if (cmd.op === 'pending' && cmd.ids?.includes(photo.id)) held = true;
    return store(input);
  });
  await render(<Documents {...common} session={offline} />);
  await homeless();
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  await vault('browse', 'open', 'note:' + entry.id);
  await waitFor(() => expect(noteText()).toContain('photo'));
  if (early) {
    await tapNote('load', '0');
    await waitFor(() => expect(note().images[0].handle).toBe('kept'));
  }
  const server = mockServer(response({ folders: [] }), response({ error: 'Internal error' }, 500), response({ files: [] }));
  broken = !readable;
  await act(async () => { await expect(loadCatalog(session(server), data.vault, server.signal)).rejects.toMatchObject({ kind: 'network' }); });
  expect(held).toBe(true);
  expect(saved[0]).toMatchObject({ pending: false, partial: true, assets: [{ pending: true }] });
  if (!early) await tapNote('load', '0');
  await waitFor(() => expect(note().images[0].error).toBeTruthy());
  expect(note().images[0].handle).toBeUndefined();
  expect(noteText()).toContain('photo');
});

test('a refused file takes the full mark from the note that was saved with it, also with a connection', async () => {
  const photo = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Journée/Photo.png' };
  saved = [{ ...pin, entry: { ...entry, longNoteAssets: true }, assets: [{ kind: 'image', blob: 'shared', path: photo.path, size: 10, digest: 'b'.repeat(64), file: photo.id }] }];
  await render(<Documents {...common} initial={{ ...data, entries: [...data.entries, photo] }} session={{ ...session(mockServer()), checked: new Set([data.vault.id]) } as never} />);
  await homeless();
  await go('browse');
  await vault('browse', 'folder', 'Journée');
  const mark = () => (list().rows as { item?: { id: string; saved?: string } }[]).find(row => row.item?.id === 'note:' + entry.id)?.item?.saved;
  expect(mark()).toBe('saved');
  const server = mockServer(response({ folders: [] }), response({ error: 'Internal error' }, 500), response({ files: [] }));
  await act(async () => { await expect(loadCatalog(session(server), data.vault, server.signal)).rejects.toMatchObject({ kind: 'network' }); });
  expect(mark()).toBe('partial');
});

let full = false;
function fillDisk() {
  const store = mockOffline.getMockImplementation()!;
  full = true;
  mockOffline.mockImplementation(async input => {
    if (full && !['items', 'read', 'open', 'search', 'vaultIds'].includes(JSON.parse(input).op)) throw new Error('disk full');
    return JSON.parse(input).op === 'read' ? JSON.stringify({ content: 'Saved text', path: entry.path, checkedAt: 1, assets: [] }) : store(input);
  });
}

test('a note that is gone stays closed offline when the disk is too full to store that', async () => {
  fillDisk();
  const api = mockServer(response({ folders: [] }), response({ notes: [] }), response({ files: [] }));
  const view = await render(<Documents {...common} session={offline} />);
  await homeless();
  await act(async () => { await loadCatalog(session(api), data.vault, new AbortController().signal); });
  await view.unmount();
  await render(<Documents {...common} session={offline} />);
  await homeless();
  await go('saved');
  await waitFor(() => expect(savedPage()).toMatchObject({ hidden: 1, total: 0 }));
  expect(saved).toEqual([pin]);
  full = false;
  await loadCatalog(offline, data.vault, new AbortController().signal);
  expect(saved).toEqual([{ ...pin, pending: true }]);
});

test('a full disk hides only the document that is gone, not the whole vault', async () => {
  const other = data.entries[1]!;
  // A full disk cannot look through a copy of an older version of the app. Such a copy then counts as one that
  // lacks something, so its note is read again: at the start, and after the pull.
  saved = [pin, { ...pin, entry: other }];
  fillDisk();
  const text = [response(snapshot), response(page(update('# Text')))];
  const api = mockServer(...text, response(snapshot), response(page(update('# Text'), other)), response({ folders: [] }), response({ notes: [{ id: entry.id, rel_path: entry.path }] }), response({ files: [] }), ...text);
  await render(<Documents {...common} session={session(api)} />);
  await homeless();
  await go('browse');
  await vault('browse', 'refresh', 'pull');
  await waitFor(() => expect(tabs().refreshDone).toBe('pull'));
  const rows = () => (list().rows as { item?: { id: string } }[]).flatMap(row => row.item?.id ?? []);
  expect(rows()).toEqual([]);
  await vault('browse', 'folder', 'Journée');
  expect(rows()).toEqual(['note:' + entry.id]);
  await go('saved');
  expect(savedPage()).toMatchObject({ hidden: 1, total: 1 });
  full = false;
  await loadCatalog(offline, data.vault, new AbortController().signal);
  expect(saved.map(item => item.pending)).toEqual([false, true]);
});

test('the end of a membership closes the vault also when it comes with a check of one file and the disk is full', async () => {
  const gone = { kind: 'file' as const, id: 'gone', name: 'Gone.pdf', path: 'Gone.pdf' };
  saved = [{ ...pin, entry: gone, assets: [{ kind: 'pdf', blob: 'gone', path: gone.path, size: 1, digest: 'b'.repeat(64), file: gone.id }] }];
  fillDisk();
  let answer!: (reply: Reply) => void;
  const api = mockServer(new Promise<Reply>(resolve => { answer = resolve; }));
  await render(<Documents {...common} session={{ ...session(api), checked: new Set() } as never} />);
  await homeless();
  await waitFor(() => expect(api.requests.map(item => item.url)).toEqual([expect.stringContaining('/blobs/gone/url')]));
  await act(async () => { answer(response({ error: 'Not a member of this vault' }, 403)); });
  expect(screenPage('status').title).toBe('Couldn’t check access');
  full = false;
  await loadCatalog(offline, data.vault, new AbortController().signal);
  expect(saved).toEqual([]);
});

test.each(['note', 'file'] as const)('an open %s that is not saved closes when the server no longer lists it, also when another list fails', async kind => {
  saved = [];
  const pdf = data.entries[2]!, blobs = { blobs: [{ id: 'pdf', docId: pdf.id, relPath: pdf.path, sha256: 'a'.repeat(64), size: 12 }] };
  const failure = response({ error: 'Internal error' }, 500);
  const api = mockServer(...kind === 'note' ? [response(snapshot), response(page(update('Private text')))] : [response(blobs)],
    response({ folders: [] }), kind === 'note' ? response({ notes: [] }) : failure, kind === 'file' ? response({ files: [] }) : failure);
  jest.spyOn(api.client, 'download').mockResolvedValue('open');
  await render(<Documents {...common} initial={kind === 'note' ? { ...data, home: entry } : data} session={session(api)} />);
  if (kind === 'note') await waitFor(() => expect(noteText()).toBe('Private text'));
  else {
    await homeless();
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'file:' + pdf.id);
    await waitFor(() => expect(view('ReaderIO').props.handle).toBe('open'));
  }
  const gone = session(api);
  await act(async () => { await expect(loadCatalog(gone, data.vault, new AbortController().signal)).rejects.toMatchObject({ kind: 'network' }); });
  if (kind === 'note') {
    expect(noteText()).toBe('');
    expect(note().error).toBe('You no longer have access to this item.');
  } else expect(has('ReaderIO')).toBe(false);
  expect(saved).toEqual([]);
});
