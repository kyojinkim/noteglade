import { Alert, AppState, Platform } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import * as Network from 'expo-network';
import App from '../App';
import { transfer } from '../src/platform/io';
import { ReaderError } from '../src/server/client';
import {
  markAccountPending, markPending, readSaved, savedItems, savedVaults, setNotesPending, setPending,
} from '../src/storage/library';
import { savedSession, takePlace } from '../src/storage/secrets';
import { base, data, entry, page, response, snapshot, update } from './fixtures';
import { follow, go, note, noteText, saved, screenPage, tabs, tapSaved, vault } from './native';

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
  savedSession: jest.fn(), lastVault: jest.fn(), rememberLastVault: async () => {},
  selectedHome: jest.fn(), lastVaultHome: jest.fn(), rememberVaultHome: jest.fn(),
  takePlace: jest.fn(async () => undefined), rememberPlace: jest.fn(async () => {}), downloadsAllowed: async () => true, forget: jest.fn(async () => {}),
}));
jest.mock('../src/storage/library', () => ({
  savedVaults: jest.fn(), savedItems: jest.fn(), rememberVault: jest.fn(),
  markAccountPending: jest.fn(), markPending: jest.fn(), setPending: jest.fn(), setNotesPending: jest.fn(),
  knownVaultIds: jest.fn(async () => []), readSaved: jest.fn(), putItem: jest.fn(async () => {}),
}));

const credentials = { base, email: 'reader@example.org', token: 'test-only', account: 'reader' };
const copy = { entry, checkedAt: 1, bytes: 10, assets: [], partial: false, pending: false };
const offline = 'Offline · Saved items only';
const health = response({ ok: true, features: ['bootstrap-only'] });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(savedSession).mockResolvedValue(credentials);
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

test('Android keeps the one-shot reading position when reconnect interrupts restoration', async () => {
  const original = Platform.OS;
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    jest.mocked(savedItems).mockResolvedValue([]);
    let finish!: (place: { tab: string; docs: [] }) => void;
    jest.mocked(takePlace).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render(<App />);
    await waitFor(() => expect(takePlace).toHaveBeenCalledTimes(1));
    await notify(true);
    await act(async () => { finish({ tab: 'gallery', docs: [] }); });
    await waitFor(() => expect(screenPage('tabs').selected).toBe('gallery'));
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
  const untouched = () => {
    for (const mark of [markAccountPending, markPending, setPending, setNotesPending]) expect(mark).not.toHaveBeenCalled();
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
    expect(readSaved).toHaveBeenCalledTimes(1);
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
      if (request.url.endsWith('/bootstrap?clientVersion=0.0.1')) return response(snapshot);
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

  test('one document that fails does not leave a vault whose server still answers', async () => {
    await render(<App />);
    await expectOnlineVault();
    await go('browse');
    await vault('browse', 'folder', 'Journée');
    await vault('browse', 'open', 'note:' + entry.id);
    await waitFor(() => expect(note().error).toBeTruthy());
    await waitFor(() => expect(jest.mocked(transfer).mock.calls.at(-1)![0].url).toBe(base + '/health'));
    expect(screen.queryByText(offline)).toBeNull();
    expect(readSaved).not.toHaveBeenCalled();
    untouched();
  });

  test('a session that ended is still refused after the saved copies were open', async () => {
    down = true;
    await render(<App />);
    await screen.findByText(offline);
    down = false;
    const answer = jest.mocked(transfer).getMockImplementation()!;
    jest.mocked(transfer).mockImplementation(async (request, signal) =>
      request.url.endsWith('/get-session') ? response({}, 401) : answer(request, signal));
    await notify(true);
    await waitFor(() => expect(screenPage('connect')).toMatchObject({ initial: base }));
    expect(markAccountPending).toHaveBeenCalled();
  });
});
