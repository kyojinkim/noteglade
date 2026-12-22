import * as SecureStore from 'expo-secure-store';
import { Scope, restore, signIn } from '../src/server/session';
import { allowDownloads, chooseHome, clearPreferences, downloadsAllowed, forget, lastVault, lastVaultHome, remember, rememberLastVault,
  rememberVaultHome, savedSession, selectedHome } from '../src/storage/secrets';
import { base, mockServer, response } from './fixtures';

const storage = new Map<string, string>();
const server = { base, features: ['bootstrap-only'] };
const user = { id: 'reader', email: 'reader@example.org' };
const credentials = { account: user.id, email: user.email, base, token: 'test-token' };

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

beforeEach(() => {
  storage.clear();
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async key => storage.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { storage.set(key, value); });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async key => { storage.delete(key); });
});

test('prefers the session header, stores no password and validates the restored account', async () => {
  const s = mockServer(response({ user, token: 'body' }, 200, { 'set-auth-token': credentials.token }),
    response({ ok: true, features: server.features }), response({ user }));
  const session = await signIn(server, user.email, 'synthetic-password', s.send, s.signal);
  expect(session.credentials).toEqual(credentials);
  expect(await savedSession()).toEqual(credentials);
  expect(Array.from(storage.keys())).toEqual([expect.stringMatching(/^reader\.[0-9a-f]{64}$/), 'reader.active']);
  expect(Array.from(storage.values()).join('')).not.toContain('synthetic-password');
  await restore(credentials, s.send, s.signal);
  expect(s.requests.map(r => r.token)).toEqual([undefined, undefined, credentials.token]);
  expect(s.requests.filter(r => r.body)).toHaveLength(1);
});

test('sign-out only deletes the exact account and server prefix', async () => {
  const second = { ...credentials, base: base.toLowerCase() };
  await remember(credentials);
  await remember(second);
  await forget(credentials);
  expect(await savedSession()).toEqual(second);
  await forget(second);
  expect(storage.size).toBe(0);
});

test('personal Home stores only the selected ID for the exact server, account and vault', async () => {
  await chooseHome(credentials, 'vault', 'note-1');
  expect([...storage.values()]).toEqual(['note-1']);
  expect(await selectedHome(credentials, 'vault')).toBe('note-1');
  expect(await selectedHome({ ...credentials, account: 'other' }, 'vault')).toBeUndefined();
  expect(await selectedHome({ ...credentials, base: base.toLowerCase() }, 'vault')).toBeUndefined();
  expect(await selectedHome(credentials, 'another')).toBeUndefined();
  await chooseHome(credentials, 'vault');
  expect(await selectedHome(credentials, 'vault')).toBeUndefined();
});

test('the last opened vault is private to one account and server, and forgotten on sign-out', async () => {
  await rememberLastVault(credentials, 'one');
  await rememberLastVault(credentials, 'two');
  expect(await lastVault(credentials)).toBe('two');
  expect([...storage.values()]).toEqual(['two']);
  expect(await lastVault({ ...credentials, account: 'someone-else' })).toBeUndefined();
  expect(await lastVault({ ...credentials, base: base.toLowerCase() })).toBeUndefined();
  await clearPreferences(credentials, []);
  expect(await lastVault(credentials)).toBeUndefined();
});

test('download choices and last known Home are per vault and cleared on explicit sign out', async () => {
  await allowDownloads(credentials, 'first', false);
  await rememberVaultHome(credentials, 'first', 'shared');
  await chooseHome(credentials, 'second', 'local');
  expect(await downloadsAllowed(credentials, 'first')).toBe(false);
  expect(await downloadsAllowed(credentials, 'second')).toBe(true);
  expect(await lastVaultHome(credentials, 'first')).toBe('shared');
  await clearPreferences(credentials, ['first', 'second']);
  expect(storage.size).toBe(0);
});

test('a mismatched account cannot be restored and a failed session check cannot start a vault read', async () => {
  const s = mockServer(response({ ok: true, features: server.features }), response({ user: { id: 'other' } }));
  await expect(restore(credentials, s.send, s.signal)).rejects.toMatchObject({ kind: 'session' });
  expect(s.requests).toHaveLength(2);
});

test('a new scope cancels the previous operation even when the IDs match', () => {
  const scope = new Scope();
  const old = scope.begin();
  const next = scope.begin();
  expect(old.signal.aborted).toBe(true);
  expect(old.current()).toBe(false);
  expect(next.current()).toBe(true);
  scope.cancel();
  expect(next.current()).toBe(false);
});

test('an interrupted SecureStore write does not leave a usable token', async () => {
  jest.mocked(SecureStore.setItemAsync)
    .mockImplementationOnce(async (key, value) => { storage.set(key, value); })
    .mockRejectedValueOnce(new Error('storage unavailable'));
  await expect(remember(credentials)).rejects.toMatchObject({ kind: 'storage' });
  expect(storage.size).toBe(0);
});
