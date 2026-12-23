import { act, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { Documents } from '../src/screens/Documents';
import { VaultSwitch } from '../src/screens/VaultSwitch';
import type { Catalog } from '../src/server/catalog';
import { ReaderError, type Reply } from '../src/server/client';
import { useCopies } from '../src/storage/Copies';
import type { SavedItem } from '../src/storage/library';
import { base, data, entry, mockServer, page, response, snapshot, update } from './fixtures';
import { choose, go, list, note, noteText, offline as mockOffline, saved as savedPage, screenPage, send, tabs, tapNote, vault } from './native';

jest.mock('../src/storage/secrets', () => ({
  selectedHome: jest.fn(), downloadsAllowed: async () => true, lastVaultHome: jest.fn(), rememberVaultHome: jest.fn(),
  takePlace: jest.fn(async () => undefined), rememberPlace: jest.fn(async () => {}),
}));

const credentials = { base, account: 'reader', email: 'reader@example.org', token: 'synthetic' };
const common = { expired: jest.fn(), signOut: jest.fn(), switchVault: jest.fn(), initial: data };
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
      case 'vaultIds': return JSON.stringify([data.vault.id]);
      case 'clearVault': saved = []; break;
      case 'pending':
      case 'pendingNotes':
        saved = saved.map(item => (!cmd.entry || cmd.entry.id === item.entry.id) && (!cmd.noteIds || cmd.noteIds.includes(item.entry.id))
          ? { ...item, pending: true } : item);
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
  const view = await render(<VaultSwitch currentId="other" session={online} open={open} close={jest.fn()}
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
