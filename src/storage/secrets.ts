import * as SecureStore from 'expo-secure-store';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { DEFAULT_LIMIT, isReturnLimit, returnLimits, type ReturnLimit } from './returnLimit';
import { field, id, normalizeServer, ReaderError, record } from '../server/client';

export interface Credentials { base: string; account: string; email: string; token: string }
const LAST = 'reader.active';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

async function keyFor({ base, account }: Pick<Credentials, 'base' | 'account'>) {
  const hash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([base, account]));
  return 'reader.' + hash;
}

// Serialize changes so that a late sign-in cannot overtake sign-out.
let pending = Promise.resolve();
function change(action: () => Promise<void>) {
  const work = pending.then(action).catch(() => { throw new ReaderError('storage'); });
  pending = work.catch(() => {});
  return work;
}

export function remember(credentials: Credentials) {
  return change(async () => {
    const key = await keyFor(credentials);
    await SecureStore.setItemAsync(key, JSON.stringify(credentials), options);
    try {
      await SecureStore.setItemAsync(LAST, key, options);
    } catch (error) {
      await SecureStore.deleteItemAsync(key);
      throw error;
    }
  });
}

export function forget(credentials: Credentials) {
  return change(async () => {
    const key = await keyFor(credentials);
    await SecureStore.deleteItemAsync(key);
    if ((await SecureStore.getItemAsync(LAST)) === key) await SecureStore.deleteItemAsync(LAST);
  });
}

export async function savedSession(): Promise<Credentials | null> {
  await pending;
  try {
    const key = await SecureStore.getItemAsync(LAST);
    if (!key || !/^reader\.[a-f0-9]{64}$/.test(key)) return null;
    const raw = await SecureStore.getItemAsync(key);
    if (!raw) return null;
    const value = record(JSON.parse(raw));
    const data = {
      base: normalizeServer(field(value.base)), account: id(value.account),
      email: field(value.email), token: field(value.token),
    };
    return key === await keyFor(data) ? data : null;
  } catch { throw new ReaderError('storage'); }
}

// A preference, never an authorization. Only a current listing can resolve it.
export async function lastVault(credentials: Credentials) {
  await pending;
  try {
    const value = await SecureStore.getItemAsync((await keyFor(credentials)) + '.vault');
    return value ? id(value) : undefined;
  } catch { return undefined; }
}

export function rememberLastVault(credentials: Credentials, vault: string) {
  return change(async () => {
    await SecureStore.setItemAsync((await keyFor(credentials)) + '.vault', id(vault), options);
  });
}

// Store only this phone's choice. A fresh catalog must resolve the ID before it can be opened.
async function homeKey({ base, account }: Credentials, vault: string) {
  const hash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([base, account, vault]));
  return 'reader.home.' + hash;
}

export async function selectedHome(credentials: Credentials, vault: string) {
  await pending;
  try {
    const value = await SecureStore.getItemAsync(await homeKey(credentials, vault));
    return value === null ? undefined : id(value);
  } catch { throw new ReaderError('storage'); }
}

export function chooseHome(credentials: Credentials, vault: string, note?: string) {
  return change(async () => {
    const key = await homeKey(credentials, vault);
    if (note === undefined) await SecureStore.deleteItemAsync(key);
    else await SecureStore.setItemAsync(key, id(note), options);
  });
}

export async function downloadsAllowed(credentials: Credentials, vault: string) {
  await pending;
  try { return await SecureStore.getItemAsync((await homeKey(credentials, vault)) + '.downloads') !== 'off'; }
  catch { throw new ReaderError('storage'); }
}

export function allowDownloads(credentials: Credentials, vault: string, enabled: boolean) {
  return change(async () => {
    const name = (await homeKey(credentials, vault)) + '.downloads';
    if (enabled) await SecureStore.deleteItemAsync(name);
    else await SecureStore.setItemAsync(name, 'off', options);
  });
}

// Opaque IDs only, newest first. A current catalog decides which of them may be shown.
export async function recentKeys(credentials: Credentials, vault: string) {
  await pending;
  const raw = await SecureStore.getItemAsync((await homeKey(credentials, vault)) + '.recent');
  return raw ? raw.split('\n').filter(key => /^(note|file):./.test(key)) : [];
}

export function rememberRecent(credentials: Credentials, vault: string, keys: readonly string[]) {
  return change(async () => {
    const name = (await homeKey(credentials, vault)) + '.recent';
    // Larger values are unreliable in a keychain. Drop the oldest entries first.
    const kept = [...keys];
    while (kept.join('\n').length > 2000) kept.pop();
    if (kept.length) await SecureStore.setItemAsync(name, kept.join('\n'), options);
    else await SecureStore.deleteItemAsync(name);
  });
}

// Where the reader was when the app left the screen. IDs and positions only, like the recent list.
export interface Place {
  tab: string;
  folder?: string;
  // Open documents from the first one to the last link, each with its position.
  docs: [key: string, position: number][];
}

async function readLimit(credentials: Credentials) {
  const value = await SecureStore.getItemAsync((await keyFor(credentials)) + '.return');
  return isReturnLimit(value) ? value : DEFAULT_LIMIT;
}

export async function returnLimit(credentials: Credentials) {
  await pending;
  return readLimit(credentials);
}

export function chooseReturnLimit(credentials: Credentials, limit: ReturnLimit) {
  return change(async () => {
    const name = (await keyFor(credentials)) + '.return';
    if (limit === DEFAULT_LIMIT) await SecureStore.deleteItemAsync(name);
    else await SecureStore.setItemAsync(name, limit, options);
  });
}

// Read once, so that a document that fails to open cannot return on every start.
export async function takePlace(credentials: Credentials, vault: string): Promise<Place | undefined> {
  await pending;
  const name = (await homeKey(credentials, vault)) + '.place';
  const raw = await SecureStore.getItemAsync(name);
  if (!raw) return undefined;
  await SecureStore.deleteItemAsync(name);
  const { at, tab, folder, docs } = record(JSON.parse(raw));
  const age = typeof at === 'number' ? Date.now() - at : -1;
  if (age < 0 || age > returnLimits[await readLimit(credentials)].age || typeof tab !== 'string' || !Array.isArray(docs)) return undefined;
  return {
    tab, folder: typeof folder === 'string' ? folder : undefined,
    docs: docs.filter((item): item is Place['docs'][number] =>
      Array.isArray(item) && typeof item[0] === 'string' && Number.isFinite(item[1])),
  };
}

export function rememberPlace(credentials: Credentials, vault: string, place: Place) {
  return change(async () => {
    const name = (await homeKey(credentials, vault)) + '.place';
    const value = JSON.stringify({ at: Date.now(), ...place });
    // Larger values are unreliable in a keychain. A trail this long starts over.
    if (value.length > 2000 || await readLimit(credentials) === 'never') await SecureStore.deleteItemAsync(name);
    else await SecureStore.setItemAsync(name, value, options);
  });
}

export function clearPreferences(credentials: Credentials, vaults: string[]) {
  return change(async () => {
    const account = await keyFor(credentials);
    await Promise.all(['.vault', '.return'].map(suffix => SecureStore.deleteItemAsync(account + suffix)));
    for (const vault of vaults) {
      const key = await homeKey(credentials, vault);
      await Promise.all(['', '.default', '.downloads', '.recent', '.place'].map(suffix => SecureStore.deleteItemAsync(key + suffix)));
    }
  });
}

export async function lastVaultHome(credentials: Credentials, vault: string) {
  await pending;
  try {
    const raw = await SecureStore.getItemAsync((await homeKey(credentials, vault)) + '.default');
    return raw ? id(raw) : undefined;
  } catch { throw new ReaderError('storage'); }
}

export function rememberVaultHome(credentials: Credentials, vault: string, note?: string) {
  return change(async () => {
    const key = (await homeKey(credentials, vault)) + '.default';
    if (note) await SecureStore.setItemAsync(key, id(note), options);
    else await SecureStore.deleteItemAsync(key);
  });
}
