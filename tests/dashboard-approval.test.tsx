import { act, render, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { Documents } from '../src/screens/Documents';
import * as downloads from '../src/storage/downloads';
import { Scope } from '../src/server/session';
import { base, data, entry, mockServer, page, response, snapshot, update } from './fixtures';
import {
  choices, choose, consent, decide, go, header, offline as mockOffline, runtime as mockRuntime, screenPage, send, tapHeader,
} from './native';

jest.mock('../src/dashboard/Surface', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Surface: (props: object) => <View testID="dashboard" {...props} /> };
});
jest.mock('../src/storage/secrets', () => ({
  selectedHome: jest.fn(), downloadsAllowed: async () => true, lastVaultHome: async () => undefined, rememberVaultHome: jest.fn(),
  takePlace: jest.fn(async () => undefined), rememberPlace: jest.fn(async () => {}), returnLimit: async () => '8h',
}));
const prompted = () => waitFor(() => expect(consent()).toBe(true));
const granted = () => header().noteAccess as boolean;
const home = { ...entry, id: 'dashboard', name: 'Home.html', path: 'Work/Home.html' };
const credentials = { base, account: 'reader', email: 'reader@example.org', token: 'test-only' };
const html = '<script src="app.js"></script><script>run()</script>';
const listing = response({ notes: [home, entry].map(item => ({ id: item.id, rel_path: item.path })) });
const open = (content = html) => [response(snapshot), response(page(update(content), home))];
const live = [listing, response(snapshot), response(page(update('From server'))), listing];
const surface = () => screen.getByTestId('dashboard').props;
const script = (path = 'Work/app.js') => surface().onAsset(path, new AbortController().signal);
const grants = new Map<string, {id: string; path: string}>();
let bytes: string;
let failSave: boolean;

beforeEach(() => {
  grants.clear();
  mockRuntime.runtimeDigest = 'a'.repeat(64);
  bytes = 'YQ==';
  failSave = false;
  jest.spyOn(downloads, 'pageAssets').mockImplementation(() => async path => ({
    mime: path.endsWith('css') ? 'text/css' : 'text/javascript', base64: bytes,
  }));
  mockOffline.mockReset().mockImplementation(async input => {
    const cmd = JSON.parse(input);
    expect([cmd.base, cmd.account, cmd.vault]).toEqual([base, credentials.account, data.vault.id]);
    switch (cmd.op) {
      case 'items': return '[]';
      case 'dashboardApproval': return JSON.stringify(grants.get(cmd.dashboard) ?? null);
      case 'approveDashboard':
        if (failSave) throw new Error('storage');
        grants.set(cmd.approval.id, cmd.approval);
        break;
      case 'revokeDashboard': grants.delete(cmd.dashboard); break;
      case 'dashboards': return JSON.stringify([...grants.values()]);
    }
    return 'null';
  });
});
afterEach(() => { jest.restoreAllMocks(); });

async function mount(...replies: ReturnType<typeof response>[]) {
  const api = mockServer(...replies);
  const session = { credentials, client: api.client, server: { base, features: ['bootstrap-only'] } };
  const initial = { ...data, home, entries: [home, entry] };
  const view = await render(<Documents session={session} initial={initial} expired={jest.fn()}
    signOut={jest.fn()} switching={new Scope()} switchVault={jest.fn()} />);
  await screen.findByTestId('dashboard');
  return { view, api };
}

const result = jest.fn();
async function read() {
  result.mockReset();
  await act(async () => { void surface().onRequest('notes.read', entry.path).then(result, () => result('denied')); });
}
async function approve() {
  await read();
  await prompted();
  await decide('allow');
  await waitFor(() => expect(result).toHaveBeenCalledWith('From server'));
}

test('one tap survives tab changes and restart while every open still checks the server', async () => {
  const { view, api } = await mount(...open(), ...live, ...open(), ...live);
  await act(async () => { await script(); });
  await approve();
  expect(grants.size).toBe(1);
  expect(granted()).toBe(true);
  expect(JSON.stringify([...grants.values()])).not.toContain('run()');
  await go('browse');
  await go('home');
  await screen.findByTestId('dashboard');
  await act(async () => { await script(); });
  await read();
  await waitFor(() => expect(result).toHaveBeenCalledWith('From server'));
  expect(screen.queryByText('Note access on')).toBeNull();
  expect(granted()).toBe(true);
  expect(api.requests.filter(q => q.url.includes('/api/notes?'))).toHaveLength(4);
  await view.unmount();
  const fresh = await mount(...open(), response({ notes: [{ id: home.id, rel_path: home.path }] }));
  await act(async () => { await script(); });
  await read();
  await screen.findByText('Dashboard paused');
  expect(granted()).toBe(false);
  expect(fresh.api.requests).toHaveLength(3);
});

test.each(['html', 'script', 'runtime', 'new module'])('%s changes invalidate prior approval before the first read', async kind => {
  const { view } = await mount(...open(), ...live);
  await act(async () => { await script(); });
  await approve();
  expect(grants.size).toBe(1);
  await view.unmount();
  if (kind === 'runtime') mockRuntime.runtimeDigest = 'b'.repeat(64);
  if (kind === 'script') bytes = 'Yg==';
  const { api } = await mount(...open(kind === 'html' ? html + 'changed' : html));
  await act(async () => { await script(kind === 'new module' ? 'Work/new.mjs' : 'Work/app.js'); });
  await read();
  await prompted();
  await decide('deny');
  expect(result).toHaveBeenCalledWith('denied');
  expect(api.requests).toHaveLength(2);
  expect(grants.size).toBe(0);
});

test('a changed late module is withheld from a live page until a new decision, CSS is not executable', async () => {
  await mount(...open(), ...live);
  await act(async () => { await script(); });
  await approve();
  bytes = 'Yg==';
  await act(async () => { await script('Work/theme.css'); });
  expect(consent()).toBe(false);
  const delivered = jest.fn();
  await act(async () => { void script().then(delivered, () => delivered('blocked')); });
  await prompted();
  expect(granted()).toBe(false);
  expect(delivered).not.toHaveBeenCalled();
  await decide('deny');
  await waitFor(() => expect(delivered).toHaveBeenCalledWith('blocked'));
  expect(grants.size).toBe(0);
  expect(screen.queryByText('Note access on')).toBeNull();
});

test('accepting a late revision replaces the old version instead of permanently allowing both', async () => {
  const { view } = await mount(...open(), ...live);
  await act(async () => { await script(); });
  await approve();
  bytes = 'Yg==';
  let changed!: Promise<unknown>;
  await act(async () => { changed = script(); });
  await prompted();
  await decide('allow');
  await expect(changed).resolves.toMatchObject({ base64: bytes });
  await view.unmount();
  const current = await mount(...open(), ...live);
  await act(async () => { await script(); });
  await read();
  await waitFor(() => expect(result).toHaveBeenCalledWith('From server'));
  await current.view.unmount();
  bytes = 'YQ==';
  const rolledBack = await mount(...open(), ...live);
  await act(async () => { await script(); });
  await read();
  expect(consent()).toBe(true);
  expect(rolledBack.api.requests).toHaveLength(2);
});

test('closing a prompt does not save permission or allow stale requests', async () => {
  const { view } = await mount(...open(), ...live);
  await read();
  expect(consent()).toBe(true);
  const stale = surface().onRequest;
  await view.unmount();
  await expect(stale('notes.read', entry.path)).rejects.toThrow('closed');
  expect(grants.size).toBe(0);
  await mount(...open());
  await read();
  expect(consent()).toBe(true);
});

test.each(['Settings', 'The page menu'])('%s forgets access and closes the current page immediately', async source => {
  const prompt = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { view } = await mount(...open(), ...live);
  await approve();
  expect(grants.size).toBe(1);
  const old = surface().onRequest;
  if (source === 'Settings') {
    await go('settings');
    await waitFor(() => expect(screenPage('settings').dashboards).toEqual([{ id: home.id, path: home.path, title: 'Home' }]));
    await send('settings', 'revoke', home.id);
  } else {
    await tapHeader('options');
    await choose('Turn off note access');
    const revoke = prompt.mock.lastCall?.[2]?.find(item => item.style === 'destructive');
    expect(revoke).toBeDefined();
    await act(async () => { revoke?.onPress?.(); });
  }
  expect(grants.size).toBe(0);
  await expect(old('vault.info')).rejects.toThrow('closed');
  if (source === 'The page menu') {
    expect(granted()).toBe(false);
    await tapHeader('options');
    expect(choices()).not.toContain('Turn off note access');
  }
  await view.unmount();
  await mount(...open());
  await read();
  await prompted();
});

test('failed persistence allows only the current page and explains the next prompt', async () => {
  failSave = true;
  const { view } = await mount(...open(), ...live);
  await approve();
  await screen.findByText(/couldn’t remember/i);
  await view.unmount();
  await mount(...open());
  await read();
  await prompted();
});
