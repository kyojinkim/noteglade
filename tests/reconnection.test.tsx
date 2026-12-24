import { Alert, AppState, Platform } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import * as Network from 'expo-network';
import App from '../App';
import { expo } from '../app.json';
import { transfer } from '../src/platform/io';
import { ReaderError, type Reply } from '../src/server/client';
import {
  clearVault, markAccountPending, markPending, readSaved, savedItems, savedVaults, setPending,
} from '../src/storage/library';
import { lastVault, rememberLastVault, savedSession, selectedHome, takePlace } from '../src/storage/secrets';
import { base, data, entry, page, response, snapshot, update } from './fixtures';
import { follow, go, names, note, noteText, saved, screenPage, screens, send, tabs, tapNote, tapSaved, vault } from './native';

jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaProvider: View, SafeAreaView: View, SafeAreaInsetsContext: jest.requireActual('react').createContext(null) };
});
jest.mock('expo-network', () => ({
  NetworkStateType: { NONE: 'NONE', UNKNOWN: 'UNKNOWN' },
  addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })), getNetworkStateAsync: jest.fn(),
}));
jest.mock('../src/platform/io', () => ({ clearMedia: jest.fn(), transfer: jest.fn() }));
jest.mock('../src/storage/secrets', () => ({
  remember: jest.fn(async () => {}), savedSession: jest.fn(), lastVault: jest.fn(), rememberLastVault: jest.fn(async () => {}),
  selectedHome: jest.fn(), lastVaultHome: async () => undefined, rememberVaultHome: jest.fn(),
  takePlace: jest.fn(async () => undefined), rememberPlace: jest.fn(async () => {}), downloadsAllowed: async () => true, forget: jest.fn(async () => {}),
  clearPreferences: jest.fn(async () => {}), returnLimit: jest.fn(async () => undefined),
}));
jest.mock('../src/storage/library', () => ({
  savedVaults: jest.fn(), savedItems: jest.fn(), rememberVault: jest.fn(), clearVault: jest.fn(async () => {}),
  markAccountPending: jest.fn(), markPending: jest.fn(), setPending: jest.fn(),
  knownVaultIds: jest.fn(async () => []), clearAccount: jest.fn(async () => {}), approvedDashboards: jest.fn(async () => []), readSaved: jest.fn(), putItem: jest.fn(async () => {}),
}));

const credentials = { base, email: 'reader@example.org', token: 'test-only', account: 'reader' };
const copy = { entry, checkedAt: 1, bytes: 10, assets: [], partial: false, pending: false };
const offline = 'Offline · Saved items only';
const health = response({ ok: true, features: ['bootstrap-only'] });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(savedSession).mockResolvedValue(credentials);
  jest.mocked(lastVault).mockResolvedValue(undefined);
  jest.mocked(savedVaults).mockResolvedValue([data.vault]);
  jest.mocked(savedItems).mockResolvedValue([copy, { ...copy, entry: data.entries[1]!, pending: true }]);
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: false });
  jest.mocked(transfer).mockImplementation(async ({ url }) => {
    switch (url.slice(base.length).split('?')[0]) {
      case '/health': return health;
      case '/api/auth/get-session': return response({ user: { id: credentials.account } });
      case '/api/vaults': return response({ vaults: [data.vault] });
      case '/api/folders': return response({ folders: [] });
      case '/api/notes': return response({ notes: [] });
      case '/api/files': return response({ files: [] });
      default: throw new Error('Unexpected request');
    }
  });
});
afterEach(() => { jest.restoreAllMocks(); });

async function notify(isConnected: boolean) {
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected });
  const listener = jest.mocked(Network.addNetworkStateListener).mock.calls[0]![0];
  await act(async () => { listener({ isConnected }); });
}

async function expectOnlineVault() {
  await waitFor(() => {
    const routes = jest.mocked(transfer).mock.calls.map(([request]) => request.url.split('?')[0]);
    expect(routes).toContain(base + '/api/auth/get-session');
    expect(routes).toContain(base + '/api/notes');
    expect(screen.queryByText(offline)).toBeNull();
    expect(tabs().browse).toBeDefined();
  });
}

test('an initial connectivity lookup cannot override a newer connection notification', async () => {
  let finish!: (state: Network.NetworkState) => void;
  jest.mocked(Network.getNetworkStateAsync).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(<App />);
  await waitFor(() => expect(Network.getNetworkStateAsync).toHaveBeenCalled());
  await notify(true);
  await act(async () => { finish({ isConnected: false }); });
  await expectOnlineVault();
});

test('a reconnect during the initial offline vault lookup wins over its delayed result', async () => {
  let finish!: (vaults: typeof data.vault[]) => void;
  jest.mocked(savedVaults).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(<App />);
  await waitFor(() => expect(savedVaults).toHaveBeenCalled());
  await notify(true);
  await act(async () => { finish([data.vault]); });
  await expectOnlineVault();
});

test('Saved retries the server when connectivity returns without a network notification', async () => {
  await render(<App />);
  await screen.findByText(offline);
  await go('saved');
  expect(saved()).toMatchObject({ offline: true, hidden: 1 });
  expect(transfer).not.toHaveBeenCalled();
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: true });
  await tapSaved('retry');
  await expectOnlineVault();
});

test('disconnecting during the initial server check discards the late online result', async () => {
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: true });
  jest.mocked(savedVaults).mockResolvedValue([]);
  let finish!: (reply: typeof health) => void;
  jest.mocked(transfer).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(<App />);
  await waitFor(() => expect(transfer).toHaveBeenCalled());
  await notify(false);
  await act(async () => { finish(health); });
  await waitFor(() => expect(screenPage('vaults')).toMatchObject({ offline: true, busy: false }));
  expect(savedVaults).toHaveBeenCalled();
});

test.each([true, false])('Android confirms connectivity on return before replacing the vault (connected=%s)', async connected => {
  const original = Platform.OS;
  const events = jest.spyOn(AppState, 'addEventListener');
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: true });
    jest.mocked(savedItems).mockResolvedValue([]);
    await render(<App />);
    await waitFor(() => expect(screenPage('tabs').selected).toBe('home'));
    const change = async (state: 'background' | 'active') => {
      await act(async () => {
        for (const [name, listener] of events.mock.calls) if (name === 'change') listener(state);
      });
    };
    await change('background');
    await notify(false);
    expect(screen.queryByText(offline)).toBeNull();
    expect(screenPage('tabs').selected).toBe('home');
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: connected });
    await change('active');
    if (connected) {
      await waitFor(() => expect(jest.mocked(transfer).mock.calls.filter(([r]) => r.url.includes('/api/notes'))).toHaveLength(2));
      expect(screen.queryByText(offline)).toBeNull();
    } else await screen.findByText(offline);
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

test.each(['notification', 'wake'])('Android resumes the authorized vault after an offline restart via %s', async trigger => {
  const original = Platform.OS;
  const events = jest.spyOn(AppState, 'addEventListener');
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    jest.mocked(savedVaults).mockResolvedValue([]);
    jest.mocked(savedItems).mockResolvedValue([]);
    jest.mocked(takePlace).mockResolvedValueOnce({ tab: 'gallery', docs: [] });
    await render(<App />);
    await waitFor(() => expect(screenPage('vaults')).toMatchObject({ offline: true, busy: false }));
    expect(takePlace).not.toHaveBeenCalled();
    if (trigger === 'notification') await notify(true);
    else {
      jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: true });
      await act(async () => {
        for (const [name, listener] of events.mock.calls) if (name === 'change') {
          listener('background');
          listener('active');
        }
      });
    }
    await waitFor(() => expect(screenPage('tabs').selected).toBe('gallery'));
    expect(takePlace).toHaveBeenCalledTimes(1);
    expect(transfer).toHaveBeenCalledWith(expect.objectContaining({ url: base + '/api/auth/get-session' }), expect.anything());
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

test.each(['android', 'ios'])('%s keeps the one-shot reading position when reconnect interrupts restoration', async os => {
  const original = Platform.OS;
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    jest.mocked(savedItems).mockResolvedValue([]);
    let finish!: (place: { tab: string; docs: [] }) => void;
    jest.mocked(takePlace).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render(<App />);
    await waitFor(() => expect(takePlace).toHaveBeenCalledTimes(1));
    await notify(true);
    await act(async () => { finish({ tab: 'gallery', docs: [] }); });
    await waitFor(() => expect((os === 'android' ? screenPage('tabs') : tabs()).selected).toBe('gallery'));
    expect(takePlace).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

describe('a network without a way to the server', () => {
  let down: boolean;
  beforeEach(() => {
    down = false;
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: true });
    jest.mocked(savedItems).mockResolvedValue([copy]);
    jest.mocked(readSaved).mockResolvedValue({ content: 'Saved text', path: entry.path, checkedAt: 1 });
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      if (down) throw new ReaderError('network');
      if (request.url.includes('/api/notes')) return response({ notes: [{ id: entry.id, rel_path: entry.path }] });
      if (request.url.includes('/bootstrap')) throw new ReaderError('network');
      return answer(request, signal);
    });
  });
  // The mock of React Native has a function in this place.
  const show = (currentState: typeof AppState.currentState) => { Object.assign(AppState, { currentState }); };
  const untouched = () => {
    for (const mark of [markAccountPending, markPending, setPending]) expect(mark).not.toHaveBeenCalled();
  };

  test('an app start reads the saved copies until the server answers again', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    await go('saved');
    expect(saved()).toMatchObject({ offline: true, hidden: 0, total: 1 });
    await notify(true);
    expect(screen.getByText(offline)).toBeTruthy();
    expect(alert).not.toHaveBeenCalled();
    await tapSaved('retry');
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Couldn’t reconnect', expect.any(String)));
    expect(saved()).toMatchObject({ offline: true, total: 1 });
    untouched();
    down = false;
    await tapSaved('retry');
    await expectOnlineVault();
  });

  test('an open vault shows the saved copy when the server stops answering', async () => {
    await render(<App />);
    await expectOnlineVault();
    down = true;
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(noteText()).toBe('Saved text'));
    await waitFor(() => expect(note().detail).toBe('Offline'));
    untouched();
  });

  test('the document that failed opens again even when the note before it is not saved', async () => {
    const second = data.entries[1]!;
    jest.mocked(savedItems).mockResolvedValue([{ ...copy, entry: second }]);
    jest.mocked(readSaved).mockResolvedValue({ content: 'Saved pass', path: second.path, checkedAt: 1 });
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      if (down) throw new ReaderError('network');
      if (request.url.includes('/api/notes')) return response({ notes: [entry, second].map(item => ({ id: item.id, rel_path: item.path })) });
      if (request.url.endsWith('/bootstrap?clientVersion=' + expo.version)) return response(snapshot);
      if (request.url.includes('/bootstrap/')) return response(page(update('Show the [pass](../' + second.path + ')')));
      return answer(request, signal);
    });
    await render(<App />);
    await expectOnlineVault();
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(noteText()).toBe('Show the pass'));
    down = true;
    await follow('pass');
    await waitFor(() => expect(noteText()).toBe('Saved pass'));
    expect(tabs().selected).toBe('browse');
    untouched();
  });

  test('a reconnect keeps the document that was opened from a link', async () => {
    const second = data.entries[1]!;
    jest.mocked(savedItems).mockResolvedValue([copy, { ...copy, entry: second }]);
    jest.mocked(readSaved).mockImplementation(async (_scope, item) => ({
      content: item.id === entry.id ? 'Show the [pass](../' + second.path + ')' : 'Saved pass', path: item.path, checkedAt: 1,
    }));
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) => !down && request.url.includes('/api/notes')
      ? response({ notes: [entry, second].map(item => ({ id: item.id, rel_path: item.path })) }) : answer(request, signal));
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(noteText()).toBe('Show the pass'));
    await follow('pass');
    await waitFor(() => expect(noteText()).toBe('Saved pass'));
    down = false;
    await notify(true);
    await waitFor(() => expect(note().info).toMatchObject({ offline: false }));
    expect(note().info).toMatchObject({ path: second.path });
  });

  test('the saved copy stays on screen until the new list of documents is here', async () => {
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(noteText()).toBe('Saved text'));
    const answer = jest.mocked(transfer).getMockImplementation()!;
    let list!: () => void;
    const held = new Promise<void>(resolve => { list = resolve; });
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      if (request.url.includes('/api/notes')) await held;
      return answer(request, signal);
    });
    down = false;
    await notify(true);
    await waitFor(() => expect(jest.mocked(transfer).mock.calls.some(([{ url }]) => url.includes('/api/notes'))).toBe(true));
    expect(noteText()).toBe('Saved text');
    expect(note().info).toMatchObject({ offline: true });
    await act(async () => { list(); });
    await waitFor(() => expect(note().info).toMatchObject({ offline: false }));
  });

  test.each([
    ['/api/vaults', { error: 'Update the app', code: 'client_outdated' }, 426, 'status'], ['/api/notes', { error: 'Unknown vault' }, 404, 'vaults'],
  ] as const)('a refusal by %s during a reconnect closes the saved copies', async (route, body, status, screenKind) => {
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) =>
      request.url.includes(route + '?') ? response(body, status) : answer(request, signal));
    down = false;
    await notify(true);
    await waitFor(() => expect(screenPage(screenKind).error).toBeTruthy());
    expect(screen.queryByText(offline)).toBeNull();
    expect(status === 426 ? markAccountPending : markPending).toHaveBeenCalledTimes(1);
  });

  test.each([302, 200, 401, 403, 404])('a gateway that answers for the server (HTTP %d) leaves the saved copies open', async status => {
    jest.mocked(transfer).mockResolvedValue(response('<html>Sign in</html>', status));
    await render(<App />);
    await screen.findByText(offline);
    untouched();
  });

  test('the app finds a server that is back by itself, also after a failed try', async () => {
    jest.useFakeTimers();
    try {
      show('active');
      const wait = () => act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
      const probes = () => jest.mocked(transfer).mock.calls.filter(([request]) => request.url.endsWith('/health')).length;
      down = true;
      await render(<App />);
      await screen.findByText(offline);
      const before = probes();
      await wait();
      expect(probes()).toBe(before + 1);
      expect(screen.getByText(offline)).toBeTruthy();
      show('background');
      down = false;
      await wait();
      expect(probes()).toBe(before + 1);
      show('active');
      await wait();
      await expectOnlineVault();
      const online = probes();
      await wait();
      expect(probes()).toBe(online);
    } finally { jest.useRealTimers(); }
  });

  test('looking for the server again does not cut off a list that is still on its way', async () => {
    jest.useFakeTimers();
    try {
      show('active');
      down = true;
      await render(<App />);
      await screen.findByText(offline);
      const answer = jest.mocked(transfer).getMockImplementation()!;
      let lists = 0, finish = () => {};
      jest.mocked(transfer).mockImplementation(async (request, signal) => {
        if (request.url.includes('/api/folders')) {
          lists++;
          await new Promise<void>(resolve => { finish = resolve; });
        }
        return answer(request, signal);
      });
      down = false;
      await act(async () => { await jest.advanceTimersByTimeAsync(95_000); });
      expect(lists).toBe(1);
      await act(async () => { finish(); });
      await expectOnlineVault();
    } finally { jest.useRealTimers(); }
  });

  test('a server that is up but cannot read its data leaves the saved copy readable', async () => {
    await render(<App />);
    await expectOnlineVault();
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) =>
      request.url.endsWith('/health') ? answer(request, signal) : response({ error: 'Internal error' }, 500));
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(noteText()).toContain('Saved text'));
    untouched();
  });

  test.each(['<html>Sign in</html>', { message: 'Unauthorized' }])('a gateway in front of the server does not end the session (%j)', async body => {
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) =>
      request.url.endsWith('/health') ? answer(request, signal) : response(body, 401));
    await render(<App />);
    await screen.findByText(offline);
    untouched();
  });

  test('signing out ends the session on the server also while the saved copies are open', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    down = false;
    await go('settings');
    await send('settings', 'signOut');
    await act(async () => { alert.mock.calls[0]![2]!.find(button => button.text === 'Sign out')!.onPress!(); });
    await waitFor(() => expect(jest.mocked(transfer).mock.calls.at(-1)![0].url).toBe(base + '/api/auth/sign-out'));
  });

  test.each(['list', 'session'])('a late refusal of the session that was signed out leaves the next one alone (%s)', async late => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const answer = jest.mocked(transfer).getMockImplementation()!;
    let release!: (reply: Reply) => void, held = false;
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      if (request.url.includes('/api/notes') && !held) { held = true; return new Promise<Reply>(resolve => { release = resolve; }); }
      if (request.url.includes('/sign-in/email')) return response({ user: { id: credentials.account, email: credentials.email }, token: 'test-only' });
      return request.url.includes('/sign-out') ? response({}) : answer(request, signal);
    });
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: false });
    await render(<App />);
    await screen.findByText(offline);
    await notify(true);
    await waitFor(() => expect(held).toBe(true));
    await go('settings');
    await send('settings', 'signOut');
    await act(async () => { alert.mock.calls[0]![2]!.find(button => button.text === 'Sign out')!.onPress!(); });
    await waitFor(() => expect(screens()).toEqual(['connect']));
    await send('connect', 'server', base);
    await waitFor(() => expect(screens()).toEqual(['signIn']));
    await send('signIn', 'signIn', credentials.email, 'password');
    await waitFor(() => expect(screenPage('status').title).toBe('Home unavailable'));
    jest.mocked(markPending).mockClear();
    await act(async () => release(late === 'list' ? response({ error: 'Not a member of this vault' }, 403) : response({ error: 'Authentication required' }, 401)));
    expect(clearVault).not.toHaveBeenCalled();
    expect(markPending).not.toHaveBeenCalled();
    expect(markAccountPending).not.toHaveBeenCalled();
    expect(screenPage('status').title).toBe('Home unavailable');
  });

  const openNote = async () => {
    await render(<App />);
    await expectOnlineVault();
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
  };

  test('one document that fails shows its saved copy and stays in a vault whose server still answers', async () => {
    await openNote();
    await waitFor(() => expect(noteText()).toBe('Saved text'));
    expect(note()).toMatchObject({ detail: 'Saved copy' });
    await waitFor(() => expect(jest.mocked(transfer).mock.calls.at(-1)![0].url).toBe(base + '/api/auth/get-session'));
    expect(screen.queryByText(offline)).toBeNull();
    untouched();
  });

  test.each([
    ['new text', response(snapshot), 'New text'], ['a refusal', response({ error: 'You do not have access to this attachment' }, 403), ''],
    ['no answer', response({}, 500), 'Saved text'],
  ])('a slow document shows its saved copy until the server gives %s', async (_, reply, text) => {
    jest.useFakeTimers();
    try {
      const answer = jest.mocked(transfer).getMockImplementation()!;
      let finish = () => {};
      const arrival = new Promise<void>(resolve => { finish = resolve; });
      jest.mocked(transfer).mockImplementation(async (request, signal) => {
        if (!request.url.includes('/bootstrap')) return answer(request, signal);
        await arrival;
        return request.url.includes('/bootstrap/') ? response(page(update('New text'))) : reply;
      });
      await openNote();
      expect(noteText()).toBe('');
      await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
      expect(noteText()).toBe('Saved text');
      expect(note().detail).toBe('Saved copy');
      await act(async () => { finish(); });
      await waitFor(() => expect(noteText()).toBe(text));
      expect(note().detail === 'Saved copy').toBe(text === 'Saved text');
      expect(!!note().error).toBe(!text);
      expect(jest.mocked(setPending).mock.calls.length > 0).toBe(!text);
    } finally { jest.useRealTimers(); }
  });

  const other = { id: 'other', name: 'Other' };
  // Two vaults, of which the open one gives its list only through this answer.
  function two(list: () => Reply | Promise<Reply>) {
    jest.mocked(lastVault).mockResolvedValue(data.vault.id);
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      if (down) throw new ReaderError('network');
      if (request.url.includes('/api/vaults?')) return response({ vaults: [data.vault, other] });
      return request.url.includes('/api/notes') && request.url.includes('vaultId=' + data.vault.id) ? list() : answer(request, signal);
    });
  }
  const switcher = async () => {
    await go('settings');
    await send('settings', 'switch');
    await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
  };

  test.each([
    ['an error', response({ error: 'Internal error' }, 500)], ['a broken row', response({ notes: [{ id: 'x', rel_path: 'a//b.md' }] })],
  ])('a vault whose list gives %s does not keep the reader from the other vaults', async (_, reply) => {
    two(() => reply);
    await render(<App />);
    await screen.findByText(offline);
    await switcher();
    expect(screenPage('vaults').offline).toBeFalsy();
    expect(screenPage('vaults').vaults.map((item: { id: string }) => item.id)).toEqual([data.vault.id, other.id]);
    await send('vaults', 'open', other.id);
    await waitFor(() => expect(screen.queryByText(offline)).toBeNull());
    expect(tabs().browse).toBeDefined();
    untouched();
  });

  test.each(['the switcher', 'the first list'])('%s opens the saved copies of a vault whose list fails', async place => {
    two(() => response({ error: 'Internal error' }, 500));
    jest.mocked(lastVault).mockResolvedValue(place === 'the switcher' ? other.id : 'removed');
    await render(<App />);
    if (place === 'the switcher') {
      await expectOnlineVault();
      await switcher();
    } else await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    await send('vaults', 'open', data.vault.id);
    await screen.findByText(offline);
    await go('saved');
    expect(saved()).toMatchObject({ offline: true, total: 1 });
    // The other vaults of the server are still in reach.
    await switcher();
    expect(screenPage('vaults').offline).toBeFalsy();
    expect(screenPage('vaults').vaults).toHaveLength(2);
    untouched();
  });

  test.each(['the switcher', 'the first list'])('%s opens the saved copies of a vault whose list is slow, until it is here', async place => {
    let finish = () => {};
    const held = new Promise<void>(resolve => { finish = resolve; });
    two(async () => { await held; return response({ notes: [{ id: entry.id, rel_path: entry.path }] }); });
    jest.mocked(lastVault).mockResolvedValue(place === 'the switcher' ? other.id : 'removed');
    await render(<App />);
    if (place === 'the switcher') {
      await expectOnlineVault();
      await switcher();
    } else await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    jest.useFakeTimers();
    try {
      await send('vaults', 'open', data.vault.id);
      await act(async () => { await jest.advanceTimersByTimeAsync(4000); });
      expect(screen.queryByText(offline)).toBeNull();
      await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
      expect(screen.getByText(offline)).toBeTruthy();
      await act(async () => { finish(); await jest.advanceTimersByTimeAsync(1000); });
      expect(screen.queryByText(offline)).toBeNull();
      expect(tabs().browse).toBeDefined();
    } finally { jest.useRealTimers(); }
    untouched();
  });

  test.each([
    ['the reader goes back', 'the switcher'], ['the list comes', 'the switcher'], ['the list comes', 'the first list'], ['the phone cannot read them', 'the first list'],
    ['the server refuses the vault', 'the first list'], ['the server refuses the vault', 'the switcher'],
    ['the server refuses it early', 'the first list'], ['the server refuses it early', 'the switcher'],
  ])('the saved copies of a slow vault do not open when %s before they are read (%s)', async (event, place) => {
    let finish = () => {}, read = () => {}, write = () => {};
    const writing = new Promise<void>(resolve => { write = resolve; });
    const held = new Promise<void>(resolve => { finish = resolve; }), reading = new Promise<void>(resolve => { read = resolve; });
    // The names of the saved vaults are read before the copies.
    const early = event === 'the server refuses it early', refused = early || event === 'the server refuses the vault', broken = event === 'the phone cannot read them';
    two(async () => {
      await held;
      return refused ? response({ error: 'vault_not_found' }, 404) : response({ notes: [{ id: entry.id, rel_path: entry.path }] });
    });
    jest.mocked(lastVault).mockResolvedValue(place === 'the switcher' ? other.id : 'removed');
    await render(<App />);
    if (place === 'the switcher') {
      await expectOnlineVault();
      await switcher();
    } else await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    jest.useFakeTimers();
    try {
      await send('vaults', 'open', data.vault.id);
      jest.mocked(savedItems).mockImplementation(async () => {
        if (broken) throw new ReaderError('storage');
        // The list from the server also reads the copies.
        if (event === 'the list comes') jest.mocked(savedItems).mockResolvedValue([copy]);
        await reading;
        return [{ ...copy, pending: early }];
      });
      if (early) jest.mocked(savedVaults).mockImplementation(async () => { await reading; return [data.vault]; });
      await act(async () => { await jest.advanceTimersByTimeAsync(6000); });
      expect(screen.queryByText(offline)).toBeNull();
      if (event === 'the reader goes back' || event === 'the list comes') await act(async () => {
        // The old screen is still there when the copies are read right after that.
        const entered = jest.mocked(rememberLastVault).mockClear(), wait = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
        const back = event === 'the reader goes back';
        if (back) void send('vaults', 'back');
        else finish();
        await wait();
        expect(entered).toHaveBeenCalledTimes(back ? 0 : 1);
        read();
        await wait();
        expect(entered).toHaveBeenCalledTimes(back ? 0 : 1);
      });
      else {
        if (broken) jest.mocked(savedItems).mockResolvedValue([copy]);
        // The storage works in order, so what the refusal writes waits for that reading.
        if (refused) jest.mocked(markPending).mockReturnValueOnce(writing);
        await act(async () => { finish(); await jest.advanceTimersByTimeAsync(1000); });
      }
      // Copies that open only for a moment ask the server again.
      const asked = jest.mocked(transfer).mock.calls.length;
      await act(async () => { read(); await jest.advanceTimersByTimeAsync(1000); });
      expect(jest.mocked(transfer).mock.calls).toHaveLength(asked);
      expect(screen.queryByText(offline)).toBeNull();
      await act(async () => { write(); await jest.advanceTimersByTimeAsync(1000); });
      if (refused) expect(screenPage('vaults')).toMatchObject({ busy: false, error: expect.any(String) });
      else expect(tabs().browse).toBeDefined();
    } finally { jest.useRealTimers(); }
  });

  test.each([['the switcher', false], ['the first list', false], ['the switcher', true], ['the first list', true]])(
    '%s still gets the answer about a slow vault from a server that is always slow (refused: %s)', async (place, refused) => {
      let slow = false;
      two(() => refused ? response({ error: 'vault_not_found' }, 404) : response({ notes: [{ id: entry.id, rel_path: entry.path }] }));
      const answer = jest.mocked(transfer).getMockImplementation()!;
      jest.mocked(transfer).mockImplementation((request, signal) => slow ? new Promise((resolve, reject) => {
        setTimeout(() => resolve(answer(request, signal)), 6000);
        signal.addEventListener('abort', () => reject(new ReaderError('cancelled')));
      }) : answer(request, signal));
      jest.mocked(lastVault).mockResolvedValue(place === 'the switcher' ? other.id : 'removed');
      await render(<App />);
      if (place === 'the switcher') {
        await expectOnlineVault();
        await switcher();
      } else await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
      jest.useFakeTimers();
      try {
        slow = true;
        await send('vaults', 'open', data.vault.id);
        await act(async () => { await jest.advanceTimersByTimeAsync(5500); });
        expect(screen.getByText(offline)).toBeTruthy();
        await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
        expect(screen.queryByText(offline)).toBeNull();
        if (refused) {
          expect(markPending).toHaveBeenCalled();
          // The list from which it was chosen is still there, without another request.
          expect(screenPage('vaults')).toMatchObject({ busy: false, error: expect.any(String), vaults: [{}, {}] });
        } else expect(tabs().browse).toBeDefined();
      } finally { jest.useRealTimers(); }
    });

  test.each(['the switcher', 'the first list'])('a list that comes while the saved copies are read is used, and not asked for again (%s)', async place => {
    let finish = () => {}, read = () => {}, lists = 0;
    const held = new Promise<void>(resolve => { finish = resolve; }), reading = new Promise<void>(resolve => { read = resolve; });
    two(async () => { lists++; await held; return response({ notes: [{ id: entry.id, rel_path: entry.path }] }); });
    jest.mocked(lastVault).mockResolvedValue(place === 'the switcher' ? other.id : 'removed');
    await render(<App />);
    if (place === 'the switcher') {
      await expectOnlineVault();
      await switcher();
    } else await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    jest.useFakeTimers();
    try {
      await send('vaults', 'open', data.vault.id);
      // The storage works in order, so the list also waits for that reading.
      jest.mocked(savedItems).mockImplementation(async () => { await reading; return [copy]; });
      await act(async () => { await jest.advanceTimersByTimeAsync(5500); });
      await act(async () => { finish(); await jest.advanceTimersByTimeAsync(10); });
      await act(async () => { read(); await jest.advanceTimersByTimeAsync(50); });
      expect(screen.queryByText(offline)).toBeNull();
      expect(tabs().browse).toBeDefined();
      expect(lists).toBe(1);
    } finally { jest.useRealTimers(); }
  });

  test.each(['ends with the connection', 'ends with its answer', 'can end the session', 'says nothing about the other vaults when it fails'])('the running list of a slow vault %s', async event => {
    let list: AbortSignal | undefined, fail = () => {}, refuse = () => {};
    two(() => response({}));
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation((request, signal) => {
      if (down || !request.url.includes('/api/notes') || !request.url.includes('vaultId=' + data.vault.id)) return answer(request, signal);
      list = signal;
      return new Promise((resolve, reject) => {
        fail = () => reject(new ReaderError('network'));
        refuse = () => resolve(event === 'can end the session' ? response({ error: 'Authentication required' }, 401) : response({ error: 'vault_not_found' }, 404));
      });
    });
    jest.mocked(lastVault).mockResolvedValue('removed');
    await render(<App />);
    await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    jest.useFakeTimers();
    try {
      await send('vaults', 'open', data.vault.id);
      await act(async () => { await jest.advanceTimersByTimeAsync(5500); });
      expect(screen.getByText(offline)).toBeTruthy();
      expect(list!.aborted).toBe(false);
      if (event === 'ends with its answer') {
        // A late list of the folders or files must not hide what a new attempt gave again.
        await act(async () => { refuse(); });
        expect(screenPage('vaults').error).toEqual(expect.any(String));
        expect(list!.aborted).toBe(true);
        return;
      }
      if (event === 'can end the session') {
        await act(async () => { refuse(); });
        expect(markAccountPending).toHaveBeenCalled();
        expect(screens()).toEqual(['signIn']);
        expect(screenPage('signIn')).toMatchObject({ expired: true, email: credentials.email });
        return;
      }
      down = true;
      if (event === 'ends with the connection') {
        await notify(false);
        expect(list!.aborted).toBe(true);
        return;
      }
      await act(async () => { fail(); await jest.advanceTimersByTimeAsync(1000); });
    } finally { jest.useRealTimers(); }
    await switcher();
    expect(screenPage('vaults').offline).toBe(true);
  });

  test.each(['lost and back', 'back and lost'])('the switcher gets its vaults when the connection is %s before React draws', async event => {
    let list = () => {}, vaults = () => {};
    const listed = new Promise<void>(resolve => { list = resolve; }), held = new Promise<void>(resolve => { vaults = resolve; });
    const answers = async (count = 200) => { for (let turn = 0; turn < count; turn++) await Promise.resolve(); };
    const notes = response({ notes: [{ id: entry.id, rel_path: entry.path }] });
    two(() => notes);
    const back = event === 'back and lost';
    if (back) jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: false });
    await render(<App />);
    if (back) await screen.findByText(offline);
    else await expectOnlineVault();
    const answer = jest.mocked(transfer).getMockImplementation()!;
    let first = true;
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      if (back && request.url.includes('/api/notes')) await listed;
      if (!back && first && request.url.includes('/api/vaults?')) { first = false; await held; }
      return answer(request, signal);
    });
    if (back) await notify(true);
    await go('settings');
    jest.mocked(savedVaults).mockResolvedValue([data.vault, other]).mockImplementationOnce(async () => { await held; return [data.vault, other]; });
    await send('settings', 'switch');
    expect(screenPage('vaults')).toMatchObject({ busy: true, vaults: [] });
    const change = jest.mocked(Network.addNetworkStateListener).mock.calls[0]![0];
    await act(async () => {
      if (back) list();
      else change({ isConnected: false });
      await answers(back ? 200 : 0);
      change({ isConnected: !back });
      await answers();
    });
    await act(async () => { vaults(); });
    await waitFor(() => expect(screenPage('vaults')).toMatchObject({ busy: false, vaults: [{}, {}] }));
  });

  test.each(['the switcher', 'the first list'])('%s opens the saved copies once when the list fails while they are read', async place => {
    let fail = () => {}, read = () => {};
    const failing = new Promise<void>(resolve => { fail = resolve; }), reading = new Promise<void>(resolve => { read = resolve; });
    two(async () => { await failing; return response({}, 500); });
    jest.mocked(lastVault).mockResolvedValue(place === 'the switcher' ? other.id : 'removed');
    await render(<App />);
    if (place === 'the switcher') {
      await expectOnlineVault();
      await switcher();
    } else await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    jest.useFakeTimers();
    try {
      await send('vaults', 'open', data.vault.id);
      const entered = jest.mocked(rememberLastVault).mockClear();
      jest.mocked(savedItems).mockImplementation(async () => { await reading; return [copy]; });
      await act(async () => { await jest.advanceTimersByTimeAsync(5100); });
      await act(async () => { fail(); });
      await act(async () => { read(); await jest.advanceTimersByTimeAsync(10); });
      expect(screen.getByText(offline)).toBeTruthy();
      expect(entered).toHaveBeenCalledTimes(1);
    } finally { jest.useRealTimers(); }
  });

  test('looking for the server again does not end the list of a vault that was opened in the meantime', async () => {
    const state = AppState.currentState;
    two(() => response({}, 500));
    jest.mocked(savedVaults).mockResolvedValue([data.vault, other]);
    show('active');
    jest.useFakeTimers();
    try {
      await render(<App />);
      await screen.findByText(offline);
      await switcher();
      const answer = jest.mocked(transfer).getMockImplementation()!;
      let list: AbortSignal | undefined, release = (_: Network.NetworkState) => {};
      jest.mocked(transfer).mockImplementation((request, signal) => {
        if (!request.url.includes('/api/notes') || !request.url.includes('vaultId=other')) return answer(request, signal);
        list ??= signal;
        return new Promise(() => {});
      });
      jest.mocked(Network.getNetworkStateAsync).mockClear().mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
      // The next look for the server begins just before the saved copies of the other vault open.
      await act(async () => { await jest.advanceTimersByTimeAsync(26_000); });
      expect(Network.getNetworkStateAsync).not.toHaveBeenCalled();
      await send('vaults', 'open', other.id);
      await act(async () => { await jest.advanceTimersByTimeAsync(5100); });
      expect(Network.getNetworkStateAsync).toHaveBeenCalledTimes(1);
      expect(screen.getByText(offline)).toBeTruthy();
      await act(async () => { release({ isConnected: true }); });
      expect(list!.aborted).toBe(false);
    } finally {
      jest.useRealTimers();
      show(state);
    }
  });

  test('a note that the running list lacks is hidden, also while the saved copies open', async () => {
    let list = (_: Reply) => {}, files = (_: Reply) => {}, ready = () => {};
    two(() => new Promise(resolve => { list = resolve; }));
    jest.mocked(lastVault).mockResolvedValue('removed');
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation((request, signal) =>
      request.url.includes('/api/files') ? new Promise(resolve => { files = resolve; }) : answer(request, signal));
    await render(<App />);
    await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    jest.mocked(selectedHome).mockImplementationOnce(() => new Promise(resolve => { ready = () => resolve(undefined); }));
    jest.useFakeTimers();
    try {
      await send('vaults', 'open', data.vault.id);
      await act(async () => { await jest.advanceTimersByTimeAsync(5100); });
      await act(async () => { list(response({ notes: [] })); });
      expect(setPending).toHaveBeenCalled();
      await act(async () => { ready(); files(response({}, 500)); });
      await act(async () => { await jest.advanceTimersByTimeAsync(50); });
      await go('saved');
      expect(saved().total).toBe(0);
    } finally { jest.useRealTimers(); }
  });

  test.each([401, 200])('a session that waits for the state of the network is not used for another account (the server says %i about it)', async status => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    two(() => response({}, 500));
    jest.mocked(lastVault).mockResolvedValue('removed');
    await render(<App />);
    await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    let release = (_: Network.NetworkState) => {};
    jest.mocked(Network.getNetworkStateAsync).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await send('vaults', 'open', data.vault.id);
    await screen.findByText(offline);
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      if (request.url.includes('/sign-out')) return response({}, status === 401 ? 200 : 500);
      if (request.url.includes('/sign-in/email')) return response({ user: { id: 'new', email: 'new@example.org' }, token: 'new-token' });
      if (request.token === credentials.token) return status === 401 ? response({ error: 'Authentication required' }, 401) : answer(request, signal);
      if (request.url.includes('/get-session')) return response({ user: { id: 'new' } });
      if (request.url.includes('/api/vaults?')) return response({ vaults: [other] });
      return answer(request, signal);
    });
    jest.mocked(savedItems).mockResolvedValue([]);
    await go('settings');
    await send('settings', 'signOut');
    await act(async () => { alert.mock.calls[0]![2]!.find(button => button.text === 'Sign out')!.onPress!(); });
    await send('connect', 'server', base);
    await send('signIn', 'signIn', 'new@example.org', 'password');
    await notify(false);
    await go('home');
    await screen.findByText(offline);
    await go('settings');
    await act(async () => { release({ isConnected: true }); });
    expect(markAccountPending).not.toHaveBeenCalled();
    expect(screenPage('settings').email).toBe('new@example.org');
  });

  test('a refusal of a vault that is no longer open leaves the open one alone', async () => {
    jest.mocked(savedVaults).mockResolvedValue([data.vault, other]);
    let finish = () => {};
    const held = new Promise<void>(resolve => { finish = resolve; });
    two(async () => { await held; return response({ error: 'vault_not_found' }, 404); });
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    down = false;
    await notify(true);
    await switcher();
    await send('vaults', 'open', other.id);
    await screen.findByText(offline);
    await act(async () => { finish(); });
    await waitFor(() => expect(screen.queryByText(offline)).toBeNull());
    expect(screens()).not.toContain('vaults');
    expect(tabs().browse).toBeDefined();
  });

  test('the end of the session counts also when it answers for a vault that is no longer open', async () => {
    jest.mocked(savedVaults).mockResolvedValue([data.vault, other]);
    let finish = () => {};
    const held = new Promise<void>(resolve => { finish = resolve; }), asked = jest.fn();
    two(async () => { asked(); await held; return response({ error: 'Authentication required' }, 401); });
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    down = false;
    await notify(true);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    await switcher();
    await send('vaults', 'open', other.id);
    await screen.findByText(offline);
    // The next try would get no answer.
    down = true;
    await act(async () => { finish(); });
    await waitFor(() => expect(markAccountPending).toHaveBeenCalled());
    await waitFor(() => expect(screens()).toEqual(['connect']));
    expect(screen.queryByText(offline)).toBeNull();
  });

  test.each([
    ['the end of the session', () => response({ error: 'Authentication required' }, 401), true], ['an error', () => response({}, 500), false],
  ])('%s found by a try to reconnect counts also after another vault was opened from the server', async (_, reply, ends) => {
    let list = async () => response({ error: 'Internal error' }, 500), finish = () => {};
    const asked = jest.fn(), held = new Promise<void>(resolve => { finish = resolve; });
    two(() => list());
    await render(<App />);
    await screen.findByText(offline);
    list = async () => { asked(); await held; return reply(); };
    await notify(true);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    await switcher();
    await send('vaults', 'open', other.id);
    await waitFor(() => expect(screen.queryByText(offline)).toBeNull());
    await act(async () => { finish(); });
    if (ends) await waitFor(() => expect(screens()).toEqual(['signIn']));
    else expect(tabs().browse).toBeDefined();
    expect(markAccountPending).toHaveBeenCalledTimes(Number(ends));
  });

  test('the switcher falls back also after a failed refresh of a vault without copies', async () => {
    jest.mocked(savedVaults).mockResolvedValue([other]);
    jest.mocked(savedItems).mockResolvedValue([]);
    await render(<App />);
    await expectOnlineVault();
    down = true;
    await go('settings');
    await send('settings', 'refresh');
    await waitFor(() => expect(screenPage('status').error).toBeTruthy());
    await send('status', 'switch');
    await waitFor(() => expect(screenPage('vaults')).toMatchObject({ offline: true, vaults: [{ id: other.id }] }));
  });

  test('the switcher does not wait for a server that keeps silent', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(savedVaults).mockResolvedValue([other]);
      jest.mocked(savedItems).mockResolvedValue([]);
      await render(<App />);
      await expectOnlineVault();
      jest.mocked(transfer).mockImplementation((_, signal) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new ReaderError('cancelled')));
      }));
      await go('settings');
      await send('settings', 'switch');
      await act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
      expect(screenPage('vaults')).toMatchObject({ offline: true, vaults: [{ id: other.id }] });
    } finally { jest.useRealTimers(); }
  });

  test.each(['the switcher of an open vault', 'the first list'])('%s falls back to the vaults on this phone', async place => {
    const inside = place !== 'the first list';
    jest.mocked(savedVaults).mockResolvedValue([other]);
    // The open vault has no copy that could ask about the server.
    jest.mocked(savedItems).mockResolvedValue([]);
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      const reply = await answer(request, signal);
      return request.url.includes('/api/vaults?') && !inside ? response({ vaults: [data.vault, other] }) : reply;
    });
    await render(<App />);
    if (inside) {
      await expectOnlineVault();
      down = true;
      await go('settings');
      await send('settings', 'switch');
    } else {
      await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
      expect(screenPage('vaults').offline).toBeFalsy();
      down = true;
      await send('vaults', 'open', data.vault.id);
    }
    await waitFor(() => expect(screenPage('vaults')).toMatchObject({
      offline: true, busy: false, vaults: [{ id: 'other', name: 'Other', work: false }],
    }));
    untouched();
  });

  test('a session that ended is still refused after the saved copies were open', async () => {
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    down = false;
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) =>
      request.url.endsWith('/get-session') ? response({ error: 'Authentication required' }, 401) : answer(request, signal));
    await notify(true);
    await waitFor(() => expect(screenPage('connect')).toMatchObject({ initial: base }));
    expect(markAccountPending).toHaveBeenCalled();
  });
});

describe('what the server says while a saved copy is open', () => {
  let replies: Record<string, () => Reply | Promise<Reply>>;
  beforeEach(() => {
    replies = {
      '/api/notes': () => response({ notes: [{ id: entry.id, rel_path: entry.path }] }),
      '/bootstrap': () => response({ error: 'Internal error' }, 500),
    };
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: true });
    jest.mocked(savedItems).mockResolvedValue([copy]);
    jest.mocked(readSaved).mockResolvedValue({ content: 'Saved text', path: entry.path, checkedAt: 1 });
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) => {
      const { pathname } = new URL(request.url), route = Object.keys(replies).find(item => pathname.endsWith(item));
      return route ? replies[route]!() : answer(request, signal);
    });
  });
  const open = async () => {
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(noteText()).toBe('Saved text'));
  };
  function later() {
    let finish!: (reply: Reply) => void;
    const reply = new Promise<Reply>(resolve => { finish = resolve; });
    return { reply, finish: (value: Reply) => act(async () => { finish(value); }) };
  }

  test('a refusal found by the check in the background closes the copy and its preview', async () => {
    const check = later(), failure = replies['/bootstrap']!;
    let count = 0;
    replies['/bootstrap'] = () => ++count === 1 ? check.reply : failure();
    await render(<App />);
    await expectOnlineVault();
    await open();
    expect(count).toBe(2);
    jest.mocked(savedItems).mockResolvedValue([{ ...copy, pending: true }]);
    await check.finish(response({ error: 'You do not have access to this attachment' }, 403));
    expect(setPending).toHaveBeenCalled();
    expect(noteText()).toBe('');
    expect(note().error).toBeTruthy();
    await tapNote('back');
    await go('gallery');
    expect(tabs().gallery).not.toContain('Saved text');
  });

  test('a session that ended signs the reader out', async () => {
    await render(<App />);
    await expectOnlineVault();
    for (const route of ['/get-session', '/bootstrap']) replies[route] = () => response({ error: 'Authentication required' }, 401);
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(screenPage('signIn')).toMatchObject({ email: credentials.email }));
    expect(markAccountPending).toHaveBeenCalled();
  });

  test.each([0, 20_000])('a refusal of the vault counts also when another list failed %i ms before it', async ms => {
    jest.useFakeTimers();
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: false });
    await render(<App />);
    await screen.findByText(offline);
    await open();
    const list = later();
    replies['/api/notes'] = () => list.reply;
    replies['/api/files'] = () => response({ error: 'Internal error' }, 500);
    await notify(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    expect(noteText()).toBe('Saved text');
    await list.finish(response({ error: 'Not a member of this vault' }, 403));
    await waitFor(() => expect(clearVault).toHaveBeenCalled());
    expect(noteText()).toBe('');
    jest.useRealTimers();
  });

  test.each(['another list fails', 'the connection is lost again'])('a note that the new list leaves out closes also when %s', async event => {
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: false });
    await render(<App />);
    await screen.findByText(offline);
    await open();
    replies['/api/notes'] = () => response({ notes: [] });
    if (event === 'another list fails') replies['/api/files'] = () => response({ error: 'Internal error' }, 500);
    let read!: () => void;
    const held = new Promise<void>(resolve => { read = resolve; });
    jest.mocked(savedItems).mockImplementation(async () => { await held; return [copy]; });
    await notify(true);
    if (event === 'the connection is lost again') await notify(false);
    // It does not wait for the storage.
    expect(noteText()).toBe('');
    await act(async () => { read(); });
    await waitFor(() => expect(setPending).toHaveBeenCalledWith(expect.anything(), 'note', [entry.id]));
    expect(noteText()).toBe('');
    expect(note().error).toBeTruthy();
    await tapNote('back');
    expect(names()).toEqual([]);
    await go('saved');
    expect(saved()).toMatchObject({ offline: true, total: 0, hidden: 1 });
  });

  test.each([401, 403, 404])('a gateway that answers in the form of Baalda (HTTP %i) blocks nothing', async status => {
    const gateway = () => response({ error: 'Sign in to gateway' }, status);
    await render(<App />);
    await expectOnlineVault();
    await open();
    for (const route of ['/get-session', '/api/vaults', '/api/notes', '/api/files', '/api/folders', '/bootstrap']) replies[route] = gateway;
    await tapNote('back');
    await go('settings');
    await send('settings', 'switch');
    await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    for (const block of [markAccountPending, markPending, setPending, clearVault]) expect(block).not.toHaveBeenCalled();
    expect(screens()).not.toContain('connect');
  });

  test('a gateway in front of the lists only cannot speak for Baalda', async () => {
    await render(<App />);
    await expectOnlineVault();
    replies['/api/vaults'] = () => response({ error: 'Sign in to gateway' }, 403);
    await go('settings');
    await send('settings', 'switch');
    await waitFor(() => expect(screenPage('vaults').busy).toBe(false));
    expect(markAccountPending).not.toHaveBeenCalled();
  });

  test('the saved vaults stay in reach when only the list of vaults fails', async () => {
    jest.mocked(savedVaults).mockResolvedValue([data.vault, { id: 'other', name: 'Other' }]);
    await render(<App />);
    await expectOnlineVault();
    replies['/api/vaults'] = () => response({ error: 'Internal error' }, 500);
    await go('settings');
    await send('settings', 'switch');
    await waitFor(() => expect(screenPage('vaults').vaults.map((item: { id: string }) => item.id)).toEqual([data.vault.id, 'other']));
    expect(screenPage('vaults').error).toBeTruthy();
    expect(screenPage('vaults').offline).toBeFalsy();
  });

  test('the first list falls back to the saved vaults when it fails later', async () => {
    jest.mocked(lastVault).mockResolvedValue('removed');
    jest.mocked(savedVaults).mockResolvedValue([data.vault]);
    const vaults = [data.vault, { id: 'other', name: 'Other' }];
    replies['/api/vaults'] = () => response({ vaults });
    await render(<App />);
    await waitFor(() => expect(screenPage('vaults').vaults).toHaveLength(2));
    replies['/api/vaults'] = () => response({ error: 'Internal error' }, 500);
    await send('vaults', 'reload');
    await waitFor(() => expect(screenPage('vaults').error).toBeTruthy());
    expect(screenPage('vaults').vaults.map((item: { id: string }) => item.id)).toEqual([data.vault.id]);
  });

  test('a gateway in front of the whole server leaves the saved copies open at the start', async () => {
    for (const route of ['/get-session', '/api/vaults']) replies[route] = () => response({ error: 'Sign in to gateway' }, 401);
    await render(<App />);
    await screen.findByText(offline);
    expect(markAccountPending).not.toHaveBeenCalled();
  });
});
