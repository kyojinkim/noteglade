import { act, renderHook, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { matchFolders } from '../src/search/words';
import { directory } from '../src/screens/library/model';
import { resultRows } from '../src/screens/library/results';
import type { Entry } from '../src/server/catalog';
import { chooseReturnLimit, clearPreferences, recentKeys, returnLimit, rememberPlace, rememberRecent, takePlace } from '../src/storage/secrets';
import { useRecent } from '../src/storage/useRecent';
import { base } from './fixtures';

const storage = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6, getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
beforeEach(() => {
  storage.clear();
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async key => storage.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { storage.set(key, value); });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async key => { storage.delete(key); });
});

const credentials = { account: 'reader', email: 'reader@example.org', base, token: 'test-token' };
let serial = 0;
const note = (path: string): Entry => ({ kind: 'note', id: 'doc-' + ++serial, path, name: path.slice(path.lastIndexOf('/') + 1) });
const [a, b, home] = [note('A/Ün.md'), note('B/Dós.md'), note('Home.html')];
const open = (entries: Entry[], start?: Entry) =>
  renderHook((props: { entries: Entry[] }) => useRecent(credentials, 'vault', props.entries, start), { initialProps: { entries } });

test('recent documents survive a restart by ID and always use the current catalog', async () => {
  const first = await open([a!, b!, home!], home);
  await act(() => { first.result.current.add(a!); first.result.current.add(home!); first.result.current.add(b!); });
  expect(first.result.current.recent).toEqual([b, a]);
  await waitFor(async () => expect(await recentKeys(credentials, 'vault')).toHaveLength(3));
  expect([...storage.values()].join()).toBe(['note:' + b!.id, 'note:' + home!.id, 'note:' + a!.id].join('\n'));
  await first.unmount();

  // One document moved and the other is unavailable, for example while offline.
  const moved = { ...a!, path: 'C/Nëw name.md', name: 'Nëw name.md' };
  const second = await open([moved]);
  await waitFor(() => expect(second.result.current.recent).toEqual([moved]));
  await second.rerender({ entries: [moved, b!] });
  expect(second.result.current.recent).toEqual([b, moved]);
  await act(() => { second.result.current.drop(b!); });
  await waitFor(async () => expect(await recentKeys(credentials, 'vault')).toEqual(['note:' + home!.id, 'note:' + a!.id]));
  await act(() => { second.result.current.clear(); });
  await waitFor(() => expect(storage.size).toBe(0));
});

test('a list that cannot be read is never replaced, and sign-out removes it', async () => {
  await rememberRecent(credentials, 'vault', ['note:old']);
  jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('locked'));
  const view = await open([a!]);
  await act(async () => { view.result.current.add(a!); });
  expect(view.result.current.recent).toEqual([a]);
  expect(await recentKeys(credentials, 'vault')).toEqual(['note:old']);
  const long = Array.from({ length: 40 }, (_, i) => 'note:' + String(i).padStart(80, 'x'));
  await rememberRecent(credentials, 'vault', long);
  const kept = await recentKeys(credentials, 'vault');
  expect(kept).toEqual(long.slice(0, kept.length));
  expect(kept.join('\n').length).toBeLessThanOrEqual(2000);
  await clearPreferences(credentials, ['vault']);
  expect(storage.size).toBe(0);
});

test('folders match by their own name, with the closest name first', () => {
  const entries = ['10 Projéts/Säntis/Carté/Pagé.md', 'Säntis dâta/Pagé.md', '20 Aréas/Säntis/Hôtel/Pagé.md', 'Dïvers/Réunion.md'].map(path => note(path.normalize('NFD')));
  const tree = directory(entries);
  const found = (query: string) => matchFolders(tree.paths.values(), query).map(folder => folder.path.normalize('NFC'));
  expect(found('Säntis')).toEqual(['10 Projéts/Säntis', '20 Aréas/Säntis', 'Säntis dâta']);
  expect(found('Säntis Carté')).toEqual(['10 Projéts/Säntis/Carté']);
  expect(found('Réunion')).toEqual([]);
  expect(found(' ')).toEqual([]);
  const folders = [...tree.paths.values()].slice(1);
  const rows = (allFolders: boolean, docs: Entry[]) =>
    resultRows({ folders, allFolders, docs, limit: 10, kind: 'hit', single: true }).map(row => row.kind);
  expect(rows(false, [])).toEqual(['places', 'folder', 'folder', 'folder', 'morePlaces']);
  expect(rows(true, entries.slice(0, 1))).toEqual(['places', ...folders.map(() => 'folder'), 'heading', 'hit']);
});

test('the last place is read once, expires after eight hours and leaves with the account', async () => {
  const place = { tab: 'browse', folder: 'f1', docs: [['note:a', 12], ['file:b', 3]] as [string, number][] };
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
  await rememberPlace(credentials, 'vault', place);
  expect(await takePlace(credentials, 'other')).toBeUndefined();
  expect(await takePlace(credentials, 'vault')).toEqual(place);
  expect(await takePlace(credentials, 'vault')).toBeUndefined();
  await rememberPlace(credentials, 'vault', place);
  clock.mockReturnValue(1_000_000 + 8 * 60 * 60 * 1000 + 1);
  expect(await takePlace(credentials, 'vault')).toBeUndefined();
  await rememberPlace(credentials, 'vault', place);
  await rememberPlace(credentials, 'vault', { ...place, docs: Array.from({ length: 99 }, () => ['note:' + 'x'.repeat(40), 1]) });
  expect(storage.size).toBe(0);
  await rememberPlace(credentials, 'vault', place);
  await clearPreferences(credentials, ['vault']);
  expect(storage.size).toBe(0);
  clock.mockRestore();
});

test('the chosen limit decides how long the last place stays', async () => {
  const place = { tab: 'home', docs: [['note:a', 1]] as [string, number][] };
  const clock = jest.spyOn(Date, 'now');
  const after = async (hours: number) => {
    clock.mockReturnValue(1_000_000);
    await rememberPlace(credentials, 'vault', place);
    clock.mockReturnValue(1_000_000 + hours * 60 * 60 * 1000);
    return !!await takePlace(credentials, 'vault');
  };
  expect(await returnLimit(credentials)).toBe('8h');
  await chooseReturnLimit(credentials, '1h');
  expect([await after(1), await after(1.1)]).toEqual([true, false]);
  await chooseReturnLimit(credentials, '1d');
  expect([await after(24), await after(25)]).toEqual([true, false]);
  await chooseReturnLimit(credentials, 'always');
  expect(await after(9999)).toBe(true);
  await rememberPlace(credentials, 'vault', place);
  // A shorter choice also applies to a place that is already stored.
  await chooseReturnLimit(credentials, 'never');
  expect(await takePlace(credentials, 'vault')).toBeUndefined();
  expect(await after(0)).toBe(false);
  expect(storage.size).toBe(1);
  await clearPreferences(credentials, ['vault']);
  expect(storage.size).toBe(0);
  clock.mockRestore();
});
