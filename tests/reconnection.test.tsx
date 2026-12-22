import { AppState, Platform } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import * as Network from 'expo-network';
import App from '../App';
import { transfer } from '../src/platform/io';
import { savedItems, savedVaults } from '../src/storage/library';
import { savedSession, takePlace } from '../src/storage/secrets';
import { base, data, entry, response } from './fixtures';
import { go, saved, screenPage, tabs, tapSaved } from './native';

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
  takePlace: jest.fn(async () => undefined), rememberPlace: jest.fn(async () => {}), downloadsAllowed: async () => true,
}));
jest.mock('../src/storage/library', () => ({
  savedVaults: jest.fn(), savedItems: jest.fn(), rememberVault: jest.fn(),
  markAccountPending: jest.fn(), markPending: jest.fn(), setNotesPending: jest.fn(),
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
  expect(savedVaults).not.toHaveBeenCalled();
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
