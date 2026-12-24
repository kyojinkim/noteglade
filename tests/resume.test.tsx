import { act, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, AppState } from 'react-native';
import { Documents } from '../src/screens/Documents';
import type { Reply, Transport } from '../src/server/client';
import { Client } from '../src/server/client';
import { mergeCatalog, type Catalog, type Entry } from '../src/server/catalog';
import { readSaved, savedItems } from '../src/storage/library';
import { rememberPlace, selectedHome, takePlace } from '../src/storage/secrets';
import { Scope } from '../src/server/session';
import { base, data, page, response, snapshot, update } from './fixtures';
import { choices, follow, go, has, list, note, noteText, screenPage, tabs, tapNote, vault } from './native';

jest.mock('../src/storage/secrets', () => ({
  selectedHome: jest.fn(), downloadsAllowed: async () => true, lastVaultHome: async () => undefined, rememberVaultHome: jest.fn(),
  takePlace: jest.fn(async () => undefined), rememberPlace: jest.fn(async () => {}),
  recentKeys: async () => [], rememberRecent: async () => {},
}));
jest.mock('../src/storage/library', () => ({
  savedItems: jest.fn(), rememberVault: jest.fn(), markPending: jest.fn(), setPending: jest.fn(),
  clearVault: jest.fn(), putItem: jest.fn(async () => {}), readSaved: jest.fn(),
}));

const [first, second] = data.entries as [Entry, Entry];
const credentials = { base, account: 'reader', email: 'reader@example.org', token: 'synthetic' };
let rows: Entry[], bodies: Record<string, string>, fail: Reply | Error | undefined, reads: string[], listings: number;
let finish: (() => void) | undefined, hold = false, dead = false, lost = 0, health: Promise<void> | undefined, asked = 0, broken: string | undefined;

const send: Transport = async ({ url, body }) => {
  const route = new URL(url).pathname;
  if (dead) { lost++; throw new TypeError('Network request failed'); }
  if (route.endsWith('/health') && health) { asked++; await health; throw new TypeError('Network request failed'); }
  if (/\/api\/(notes|files|folders)$/.test(route)) {
    if (route.endsWith('notes')) {
      listings++;
      if (hold) await new Promise<void>(resolve => { finish = resolve; });
    }
    if (fail instanceof Error) throw fail;
    if (fail) return fail;
    if (route.endsWith('notes')) return response({ notes: rows.map(item =>
      ({ id: item.id, rel_path: item.path, ...(item.updatedAt && { updatedAt: new Date(item.updatedAt).toISOString() }) })) });
    return response(route.endsWith('files') ? { files: [{ id: 'file-1', path: 'Journée/Données.pdf' }] } : { folders: [] });
  }
  if (route.endsWith('/bootstrap')) {
    const id = (JSON.parse(body!) as { only: string[] }).only[0]!;
    if (id === broken) return response({ error: 'Internal error' }, 500);
    reads.push(id);
    return response({ ...snapshot, sessionId: id });
  }
  const item = rows.find(row => route.endsWith('/' + row.id))!;
  return response(page(update(bodies[item.id]), item));
};

beforeEach(() => {
  jest.spyOn(AppState, 'addEventListener');
  jest.mocked(savedItems).mockResolvedValue([]);
  jest.mocked(selectedHome).mockResolvedValue(first.id);
  rows = [first, second];
  bodies = { [first.id]: 'First [Two](../Réunion.md)', [second.id]: 'Second note' };
  fail = undefined; hold = false; dead = false; health = undefined; asked = 0; broken = undefined; finish = undefined; reads = []; listings = 0;
});
afterEach(() => { jest.restoreAllMocks(); });

const unreachable = jest.fn();
function start(resume = false, expired = jest.fn(), initial: Catalog = { ...data, home: first }) {
  return render(<Documents initial={initial} resume={resume} expired={expired} signOut={jest.fn()} switching={new Scope()} switchVault={jest.fn()}
    unreachable={unreachable}
    session={{ credentials, server: { base, features: ['bootstrap-only'] }, client: new Client(base, send, 'synthetic') }} />);
}
const shown = (text: string) => waitFor(() => expect(noteText()).toBe(text));
const atFirst = () => shown('First Two');
async function openLinked() {
  const expired = jest.fn();
  await start(false, expired);
  await atFirst();
  await follow('Two');
  await shown('Second note');
  return expired;
}
async function emit(...states: ('background' | 'inactive' | 'active')[]) {
  const listeners = jest.mocked(AppState.addEventListener).mock.calls.filter(([name]) => name === 'change');
  for (const state of states) await act(async () => { for (const [, listener] of listeners) listener(state); });
}
const leave = () => emit('inactive', 'background', 'active');

test('returning from another app keeps a linked note open while access is checked again', async () => {
  await openLinked();
  hold = true;
  await leave();
  await waitFor(() => expect(listings).toBe(1));
  expect(noteText()).toBe('Second note');
  await act(async () => { finish!(); });
  expect(noteText()).toBe('Second note');
  expect(reads).toEqual([first.id, second.id]);
  hold = false;
  await emit('inactive', 'active');
  expect(listings).toBe(1);
  await tapNote('back');
  await atFirst();
});

test('an edited note updates in place and its linked trail survives', async () => {
  await openLinked();
  rows = [{ ...first, updatedAt: 5000 }, { ...second, updatedAt: 6000 }];
  bodies[second.id] = 'Second note, edited';
  await leave();
  await shown('Second note, edited');
  expect(reads).toEqual([first.id, second.id, second.id]);
  await tapNote('options');
  expect(choices()).toContain('Back to Home');
});

test('a lost connection on return keeps the page, and the next return checks again', async () => {
  await openLinked();
  fail = response({}, 503);
  await leave();
  await waitFor(() => expect(listings).toBeGreaterThan(0));
  expect(noteText()).toBe('Second note');
  fail = undefined;
  const before = listings;
  await leave();
  await waitFor(() => expect(listings).toBe(before + 1));
  expect(noteText()).toBe('Second note');
});

const copy = (entry: Entry) => ({ entry, checkedAt: 1, bytes: 1, partial: false, pending: false, assets: [] });
// A pull needs the list on screen, where no document is open over it.
test.each([
  ['return', 'goes to the saved copies when every open page has one', [first, second], true],
  ['return', 'keeps a page that has no copy', [first], false],
  ['return', 'stays when nothing is saved', [], false],
  ['pull', 'goes to the saved copies', [second], true],
  ['pull', 'stays when nothing is saved', [], false],
] as const)('a server that is gone at a %s: the app %s', async (how, _, kept, leaves) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(savedItems).mockResolvedValue(kept.map(copy));
  unreachable.mockClear();
  if (how === 'return') await openLinked();
  else {
    await start();
    await atFirst();
    await go('browse');
  }
  dead = true; lost = 0;
  // The first check of the copies ends before a pull counts.
  if (how === 'pull') await waitFor(async () => { await vault('browse', 'refresh', 'pull'); expect(lost).toBeGreaterThan(0); });
  else await leave();
  await waitFor(() => expect(lost).toBeGreaterThan(0));
  if (leaves) await waitFor(() => expect(unreachable).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(unreachable).toHaveBeenCalledTimes(leaves ? 1 : 0);
  expect(alert).toHaveBeenCalledTimes(how === 'pull' ? 1 : 0);
  if (how === 'return') expect(noteText()).toBe('Second note');
});

test.each([true, false])('a document without a copy that opens while the server is asked stays (opens: %s)', async opens => {
  jest.mocked(savedItems).mockResolvedValue([copy(first)]);
  unreachable.mockClear();
  await start();
  await atFirst();
  let end!: () => void;
  health = new Promise<void>(resolve => { end = resolve; });
  fail = response({}, 503);
  await leave();
  await waitFor(() => expect(asked).toBe(1));
  fail = undefined;
  if (opens) {
    await follow('Two');
    await shown('Second note');
  }
  await act(async () => { end(); await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(unreachable).toHaveBeenCalledTimes(opens ? 0 : 1);
  if (opens) expect(noteText()).toBe('Second note');
});

test.each([true, false])('a note that fails brings its copy and asks the server, which closes no other note (back: %s)', async leaves => {
  jest.mocked(savedItems).mockResolvedValue([copy(second)]);
  jest.mocked(readSaved).mockResolvedValue({ content: 'Second, saved', path: second.path, checkedAt: 1 });
  unreachable.mockClear();
  await start();
  await atFirst();
  let end!: () => void;
  health = new Promise<void>(resolve => { end = resolve; });
  broken = second.id;
  await follow('Two');
  await shown('Second, saved');
  await waitFor(() => expect(asked).toBe(1));
  // The first note has no copy. It is read again while the answer comes.
  if (leaves) {
    await tapNote('back');
    await atFirst();
  }
  await act(async () => { end(); await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(unreachable).toHaveBeenCalledTimes(leaves ? 0 : 1);
  if (leaves) expect(noteText()).toBe('First Two');
});

test('a removed note closes, and the note before it stays open', async () => {
  await openLinked();
  rows = [first];
  await leave();
  await atFirst();
  expect(note().linkError).toBe('That note is no longer available in this vault.');
});

test('losing the vault closes every page', async () => {
  await openLinked();
  fail = response({ error: 'Not a member of this vault', code: 'not_a_member' }, 403);
  await leave();
  await waitFor(() => expect(screenPage('status').error).toBe('You no longer have access to this item.'));
  expect(has('ReaderNoteView')).toBe(false);
});

test('an expired session signs out on return', async () => {
  const expired = await openLinked();
  fail = response({ error: 'Authentication required' }, 401);
  await leave();
  await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
});

test('a merged catalog keeps unchanged entries and reuses an identical catalog', () => {
  const old = { ...data, home: first };
  const copy = () => { const entries = data.entries.map(item => ({ ...item })); return { ...data, entries, home: entries[0] }; };
  expect(mergeCatalog(old, copy())).toBe(old);
  const next = copy();
  next.entries[1]!.updatedAt = 9;
  const merged = mergeCatalog(old, next);
  expect(merged.entries[0]).toBe(first);
  expect(merged.home).toBe(first);
  expect(merged.entries[1]).toBe(next.entries[1]);
  expect(mergeCatalog(old, { ...copy(), home: undefined }).home).toBeUndefined();
});

const place = (docs: [string, number][], tab = 'home', folder?: string) => jest.mocked(takePlace).mockResolvedValueOnce({ tab, docs, folder });
const keys = (...items: Entry[]) => items.map((item): [string, number] => [item.kind + ':' + item.id, 0]);

test('leaving saves the trail, and an app start returns to it', async () => {
  await openLinked();
  await emit('background');
  expect(rememberPlace).toHaveBeenLastCalledWith(credentials, 'personal', { tab: 'home', folder: undefined, docs: keys(first, second) });
  await screen.unmount();
  place(keys(first, second));
  await start(true);
  await shown('Second note');
  await tapNote('back');
  await atFirst();
  expect(tabs()).toMatchObject({ selected: 'home', fullScreen: false });
  await emit('background');
  expect(rememberPlace).toHaveBeenLastCalledWith(credentials, 'personal', { tab: 'home', folder: undefined, docs: keys(first) });
});

test('a document opened from Browse returns over its folder and closes to it', async () => {
  const folder: Entry = { kind: 'folder', id: 'folder-1', path: 'Journée', name: 'Journée' };
  place(keys(second), 'browse', folder.id);
  await start(true, jest.fn(), { ...data, entries: [folder, ...data.entries], home: first });
  await shown('Second note');
  await emit('background');
  expect(rememberPlace).toHaveBeenLastCalledWith(credentials, 'personal', { tab: 'browse', folder: folder.id, docs: keys(second) });
  await tapNote('back');
  expect(has('ReaderNoteView')).toBe(false);
  expect(list()).toMatchObject({ folder: 'Journée', count: 2 });
});

test('a document that is gone ends the trail, and other openings start at Home', async () => {
  place([...keys(first), ['note:gone', 4], ...keys(second)]);
  await start(true);
  await atFirst();
  await screen.unmount();
  jest.mocked(takePlace).mockClear();
  await start();
  await atFirst();
  expect(takePlace).not.toHaveBeenCalled();
});
