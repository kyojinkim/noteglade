import { act, render, screen, waitFor } from '@testing-library/react-native';
import { CopyContext, useCopies } from '../src/storage/Copies';
import { holdNotes, saveCopy } from '../src/storage/downloads';
import type { SavedItem } from '../src/storage/library';
import { Reader } from '../src/viewers/Reader';
import { base, data, entry, mockServer, page, response, snapshot, update } from './fixtures';
import { choose, decide, noteText, offline as mockOffline, tapNote } from './native';

jest.mock('../src/dashboard/Surface', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Surface: (props: object) => <View testID="dashboard" {...props} /> };
});

const scope = { base, account: 'one', vault: data.vault.id };
const commands = () => mockOffline.mock.calls.map(([request]) => JSON.parse(request));
beforeEach(() => { mockOffline.mockReset().mockResolvedValue('null'); });

test('a lost note clears its preview and blocks its own offline copy without blocking Home or the same file ID', async () => {
  const home = { ...entry, name: 'Home.html', path: 'Journée/Home.html', id: 'home' };
  const file = { ...data.entries[2]!, id: entry.id };
  const catalog = { ...data, entries: [home, entry, file] };
  const items: SavedItem[] = catalog.entries.map(entry =>
    ({ entry, checkedAt: 1, bytes: 10, partial: false, pending: false, assets: [] }));
  const rows = [home, entry].map(note =>
    ({ id: note.id, rel_path: note.path, updated_at: '2026-01-01T00:00:00Z' }));
  const notes = response({ notes: rows });
  const server = mockServer(response(snapshot), response(page(update('<h1>Home</h1>'), home)),
    notes, response(snapshot), response(page(update('---\ntype: task\n---\n# Test'))),
    notes, notes, response({ notes: [rows[0]] }));
  const access = { scope, data: catalog, client: server.client, offline: false };
  const unavailable = jest.fn(), changed = jest.fn(), denied = jest.fn();
  const controller = new AbortController();
  const expected = [items[0], { ...items[1], pending: true }, items[2]];
  mockOffline.mockImplementation(async request => JSON.parse(request).op === 'items' ? JSON.stringify(expected) : 'null');
  function Screen() {
    const copies = useCopies({ access, allowed: true, items, checking: false, controller, changed, denied, doubt: jest.fn(), expired: jest.fn() });
    return <CopyContext.Provider value={copies}>
      <Reader client={server.client} data={catalog} initial={home} close={jest.fn()} expired={jest.fn()}
        onUnavailable={unavailable} />
    </CopyContext.Provider>;
  }
  await render(<Screen />);
  const request = (await screen.findByTestId('dashboard')).props.onRequest;
  const query = () => request('notes.list', { folder: 'Journée', property: { key: 'type', value: 'task' } });
  let first!: Promise<unknown>;
  await act(() => { first = query(); });
  await decide('allow');
  await expect(first).resolves.toHaveLength(1);
  await expect(query()).resolves.toHaveLength(1);
  await act(async () => { await expect(query()).rejects.toThrow(); });
  expect(screen.getByText('Dashboard paused')).toBeTruthy();
  expect(unavailable.mock.calls).toEqual([[entry]]);
  expect(commands().filter(command => command.op.startsWith('pending')))
    .toEqual([{ ...scope, op: 'pendingNotes', noteIds: [entry.id] }]);
  expect(changed).toHaveBeenNthCalledWith(1, expected);
  expect(denied).not.toHaveBeenCalled();
});

test('a fresh read after a hold cannot let a pre-hold download overwrite the new pin', async () => {
  const server = mockServer(response(snapshot), response(snapshot), response(page(update('Newly verified'))));
  const controller = new AbortController();
  const access = { scope, data, client: server.client, offline: false, lease: controller.signal };
  let finish!: (value: ReturnType<typeof response>) => void;
  const started = new Promise<void>(resolve => {
    jest.spyOn(server.client, 'page').mockImplementationOnce(() => new Promise(done => {
      finish = done;
      resolve();
    }));
  });
  const old = saveCopy(access, entry, controller.signal);
  await started;
  await holdNotes(scope, [entry.id], controller.signal);
  function Screen() {
    const copies = useCopies({ access, allowed: true, items: [], checking: false, controller,
      changed: jest.fn(), denied: jest.fn(), doubt: jest.fn(), expired: jest.fn() });
    return <CopyContext.Provider value={copies}>
      <Reader client={server.client} data={data} initial={entry} close={jest.fn()} expired={jest.fn()} />
    </CopyContext.Provider>;
  }
  await render(<Screen />);
  await waitFor(() => expect(noteText()).toBe('Newly verified'));
  await tapNote('options');
  await choose('Save offline');
  finish(response(page(update('Obsolete'))));
  await expect(old).rejects.toMatchObject({ kind: 'denied' });
  expect(commands().filter(row => row.pinned).map(row => row.content)).toEqual(['Newly verified']);
});

test('a delayed download cannot undo a dashboard hold until a new access check', async () => {
  const server = mockServer(response(snapshot));
  const access = { scope, data, client: server.client, offline: false };
  let finish!: (value: ReturnType<typeof response>) => void;
  const started = new Promise<void>(resolve => {
    jest.spyOn(server.client, 'page').mockImplementationOnce(() => new Promise(done => {
      finish = done;
      resolve();
    }));
  });
  const pending = saveCopy(access, entry, server.signal);
  await started;
  await holdNotes(scope, [entry.id], server.signal);
  finish(response(page(update('Old content'))));
  await expect(pending).rejects.toMatchObject({ kind: 'denied' });
  await expect(saveCopy(access, entry, server.signal)).rejects.toMatchObject({ kind: 'denied' });
  expect(commands().map(row => row.op)).toEqual(['remember', 'pendingNotes']);

  const fresh = mockServer(response(snapshot), response(page(update('New content'))));
  await saveCopy({ ...access, client: fresh.client }, entry, fresh.signal);
  expect(commands().filter(row => row.op === 'put')).toEqual([expect.objectContaining({ content: 'New content' })]);
});
