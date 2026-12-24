import { act, render, screen, waitFor } from '@testing-library/react-native';
import * as Network from 'expo-network';
import * as SplashScreen from 'expo-splash-screen';
import App from '../App';
import { ReaderError } from '../src/server/client';
import { restore, within } from '../src/server/session';
import { listVaults, loadCatalog } from '../src/storage/downloads';
import { markAccountPending, savedVaults } from '../src/storage/library';
import { forget, lastVault, rememberLastVault, savedSession } from '../src/storage/secrets';
import { base, data, mockServer } from './fixtures';
import { screenPage, send } from './native';

jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaProvider: View, SafeAreaView: View };
});
jest.mock('expo-network', () => ({
  NetworkStateType: { NONE: 'NONE', UNKNOWN: 'UNKNOWN' },
  addNetworkStateListener: () => ({ remove: jest.fn() }), getNetworkStateAsync: jest.fn(),
}));
jest.mock('../src/platform/io', () => ({ clearMedia: jest.fn(), transfer: jest.fn() }));
jest.mock('../src/storage/library', () => ({ markAccountPending: jest.fn(), savedVaults: jest.fn() }));
jest.mock('../src/storage/downloads', () => ({ listVaults: jest.fn(), loadCatalog: jest.fn() }));
jest.mock('../src/storage/secrets', () => ({
  savedSession: jest.fn(), lastVault: jest.fn(), rememberLastVault: jest.fn(), forget: jest.fn(),
}));
jest.mock('../src/server/session', () => ({
  ...jest.requireActual('../src/server/session'), restore: jest.fn(),
}));
jest.mock('../src/screens/Documents', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Documents: ({ initial }: { initial: typeof data }) => <Text>Opened {initial.vault.name}</Text> };
});

const chooser = () => waitFor(() => expect(screenPage('vaults').busy).toBe(false));
const credentials = { base, email: 'reader@example.org', token: 'test-only', account: 'reader' };
const other = { id: 'second', name: 'Shared' };
const session = { credentials, client: mockServer().client, server: { base, features: ['bootstrap-only'] } };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: true });
  jest.mocked(savedSession).mockResolvedValue(credentials);
  jest.mocked(restore).mockResolvedValue(session);
  jest.mocked(savedVaults).mockResolvedValue([]);
  jest.mocked(lastVault).mockResolvedValue(undefined);
  jest.mocked(rememberLastVault).mockResolvedValue();
  jest.mocked(listVaults).mockResolvedValue([data.vault, other]);
  jest.mocked(loadCatalog).mockImplementation(async (_, vault) => ({ ...data, vault }));
});

test('a single authorized vault opens without prompting or loading its catalog twice', async () => {
  jest.mocked(listVaults).mockResolvedValue([data.vault]);
  await render(<App />);
  await screen.findByText('Opened Personal');
  expect(loadCatalog).toHaveBeenCalledTimes(1);
  expect(rememberLastVault).toHaveBeenCalledWith(credentials, data.vault.id);
});

test('multiple vaults restore the matching ID from the current server list', async () => {
  jest.mocked(lastVault).mockResolvedValue(other.id);
  await render(<App />);
  await screen.findByText('Opened Shared');
  expect(loadCatalog).toHaveBeenCalledWith(session, other, expect.anything());
});

test.each([undefined, 'removed'])('a missing or unavailable selection (%s) shows the current choices', async value => {
  jest.mocked(lastVault).mockResolvedValue(value);
  await render(<App />);
  await chooser();
  expect(loadCatalog).not.toHaveBeenCalled();
  expect(screenPage('vaults').vaults.map((vault: typeof other) => vault.name)).toEqual([data.vault.name, other.name]);
  await send('vaults', 'open', other.id);
  await screen.findByText('Opened Shared');
  expect(rememberLastVault).toHaveBeenCalledWith(credentials, other.id);
});

test('an automatic open failure permits another choice without replacing the last vault', async () => {
  jest.mocked(lastVault).mockResolvedValue(other.id);
  jest.mocked(loadCatalog).mockRejectedValueOnce(new ReaderError('network'));
  await render(<App />);
  await chooser();
  expect(screenPage('vaults').error).toBeTruthy();
  expect(rememberLastVault).not.toHaveBeenCalled();
  await send('vaults', 'open', data.vault.id);
  await screen.findByText('Opened Personal');
});

test('an offline launch selects only from the available downloads and never restores a server session', async () => {
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: false });
  jest.mocked(listVaults).mockResolvedValue([other]);
  await render(<App />);
  await screen.findByText('Opened Shared');
  expect(restore).not.toHaveBeenCalled();
  expect(listVaults).toHaveBeenCalledWith(expect.objectContaining({ offline: true }), expect.anything());
});

test('an expired session cannot resume a previous vault', async () => {
  jest.mocked(restore).mockRejectedValueOnce(new ReaderError('session'));
  await render(<App />);
  await waitFor(() => expect(screenPage('connect')).toMatchObject({ busy: false, initial: base }));
  expect(listVaults).not.toHaveBeenCalled();
  expect(loadCatalog).not.toHaveBeenCalled();
  expect(markAccountPending).toHaveBeenCalledWith(credentials);
  expect(forget).toHaveBeenCalledWith(credentials);
});

test.each(['network', 'timeout', 'busy'] as const)('a launch without an answer (%s) opens the saved copies and blocks none', async kind => {
  jest.mocked(restore).mockRejectedValue(new ReaderError(kind));
  jest.mocked(savedVaults).mockResolvedValue([other]);
  jest.mocked(listVaults).mockResolvedValue([other]);
  await render(<App />);
  await screen.findByText('Opened Shared');
  expect(listVaults).toHaveBeenCalledWith(expect.objectContaining({ offline: true }), expect.anything());
  // The app looks for the server once more behind the open document.
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
  expect(markAccountPending).not.toHaveBeenCalled();
  expect(forget).not.toHaveBeenCalled();
});

test('without an answer another vault does not take the place of the last one', async () => {
  let answer!: () => void;
  jest.mocked(restore).mockRejectedValueOnce(new ReaderError('network'))
    .mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve(session); }));
  jest.mocked(lastVault).mockResolvedValue(data.vault.id);
  jest.mocked(savedVaults).mockResolvedValue([other]);
  jest.mocked(listVaults).mockImplementation(async owner => owner.offline ? [other] : [data.vault, other]);
  await render(<App />);
  await chooser();
  expect(screenPage('vaults').vaults.map((vault: typeof other) => vault.name)).toEqual([other.name]);
  expect(rememberLastVault).not.toHaveBeenCalled();
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
  await act(async () => { answer(); });
  await screen.findByText('Opened Personal');
});

test('a launch opens the saved copies when the server stops after its first answer', async () => {
  jest.useFakeTimers();
  try {
    jest.mocked(savedVaults).mockResolvedValue([data.vault]);
    jest.mocked(listVaults).mockResolvedValue([data.vault]);
    jest.mocked(loadCatalog).mockImplementation((owner, vault, signal) => owner.offline ? Promise.resolve({ ...data, vault }) :
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(new ReaderError('cancelled')))));
    await render(<App />);
    await act(async () => { await jest.advanceTimersByTimeAsync(9000); });
    expect(screen.queryByText('Opened Personal')).toBeNull();
    await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText('Opened Personal')).toBeTruthy();
    expect(loadCatalog).toHaveBeenCalledWith(expect.objectContaining({ offline: true }), data.vault, expect.anything());
  } finally { jest.useRealTimers(); }
});

test('a launch without an answer or a saved copy asks for a connection', async () => {
  jest.mocked(restore).mockRejectedValue(new ReaderError('network'));
  await render(<App />);
  await waitFor(() => expect(screenPage('status')).toMatchObject({ title: 'Connection needed', busy: false }));
  expect(listVaults).not.toHaveBeenCalled();
});

test('an answer other than a lost connection does not open the saved copies', async () => {
  jest.mocked(savedVaults).mockResolvedValue([other]);
  jest.mocked(restore).mockRejectedValue(new ReaderError('denied'));
  await render(<App />);
  await waitFor(() => expect(screenPage('status')).toMatchObject({ title: 'Connection needed', busy: false }));
  expect(listVaults).not.toHaveBeenCalled();
});

test('a silent request ends at its limit, and an abort stays an abort', async () => {
  const silent = (signal: AbortSignal) => new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new ReaderError('cancelled')));
  });
  await expect(within(5, new AbortController().signal, silent)).rejects.toMatchObject({ kind: 'timeout' });
  const owner = new AbortController();
  const result = within(1000, owner.signal, silent);
  owner.abort();
  await expect(result).rejects.toMatchObject({ kind: 'cancelled' });
});

test('the splash screen stays until the first screen is ready', async () => {
  let open!: () => void;
  jest.mocked(listVaults).mockResolvedValue([data.vault]);
  jest.mocked(loadCatalog).mockReturnValue(new Promise(resolve => { open = () => resolve(data); }));
  await render(<App />);
  await waitFor(() => expect(loadCatalog).toHaveBeenCalled());
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(SplashScreen.hide).not.toHaveBeenCalled();
  open();
  await screen.findByText('Opened Personal');
  await waitFor(() => expect(SplashScreen.hide).toHaveBeenCalled());
});

test('the splash screen gives way to a failed start', async () => {
  jest.mocked(restore).mockRejectedValue(new ReaderError('offline'));
  await render(<App />);
  await waitFor(() => expect(screenPage('status')).toMatchObject({ title: 'Connection needed', busy: false }));
  await waitFor(() => expect(SplashScreen.hide).toHaveBeenCalled());
});
