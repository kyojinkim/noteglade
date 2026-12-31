import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, Linking } from 'react-native';
import { discard } from '../src/platform/io';
import type { Catalog, Entry } from '../src/server/catalog';
import { ReaderError, type Reply } from '../src/server/client';
import { holdAccess } from '../src/storage/access';
import { AttachmentOwner, CopyContext, useCopies } from '../src/storage/Copies';
import { NativeNote } from '../src/viewers/NativeNote';
import { Reader } from '../src/viewers/Reader';
import { base, data, entry, mockServer, opened, page, response, snapshot, update } from './fixtures';
import {
  answer, blocks, choices, choose, commands as media, follow, has, header, note, noteText, offline as mockOffline, runtime, send, sheet,
  tapHeader, tapNote, view,
} from './native';

jest.mock('../src/platform/io', () => ({ discard: jest.fn(), thumbnail: jest.fn(async () => null) }));

// The text of a saved note as the native library gives it, with what it was saved with.
const savedText = (content: string, { entry: { path, wiki }, assets }: { entry: { path: string; wiki?: object }; assets: object[] }) =>
  ({ content, checkedAt: 1, path, assets, wiki });
const homeProps = () => ({ fullScreen: jest.fn(), bottomInset: 80 });
const shown = (text: string) => waitFor(() => expect(noteText()).toContain(text));
const failed = () => waitFor(() => expect(note().error).toBeTruthy());

test('Home keeps the same note loaded under its size sheet, full screen and nested app controls', async () => {
  const text = 'Read on this phone';
  const s = mockServer(response(snapshot), response(page(update(text))));
  const home = homeProps(), onRead = jest.fn();
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()}
    onRead={onRead} home={home} />);
  await shown(text);
  expect(onRead).toHaveBeenCalledWith(entry, text);
  expect(note().home).toBe(true);
  await tapNote('options');
  expect(choices()).toEqual(['View source', 'Copy note', 'Text size', 'Refresh']);
  expect(sheet().choices.find((choice: { label: string }) => choice.label === 'Copy note').copy).toBe(text);
  await choose('Text size');
  await choose('Extra large');
  await tapNote('options');
  await choose('Text size');
  expect(sheet().choices.find((choice: { selected: boolean }) => choice.selected).label).toBe('Extra large');
  await answer('close');
  await tapNote('full');
  expect(home.fullScreen).toHaveBeenLastCalledWith(true);
  expect(note().full).toBe(true);
  await send('bar', 'done');
  expect(home.fullScreen).toHaveBeenLastCalledWith(false);
  expect(note()).toMatchObject({ full: false, fontSize: 24 });
  expect(noteText()).toBe(text);
  expect(onRead).toHaveBeenCalledTimes(1);
  expect(s.requests).toHaveLength(2);
});

test('a modal reader can set Home and exit to its originating list', async () => {
  const s = mockServer(response(snapshot), response(page(update('Review document'))));
  const setHome = jest.fn(), close = jest.fn();
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={close}
    canSetHome setHome={setHome} />);
  await shown('Review document');
  await tapNote('options');
  await choose('Set as Home');
  expect(setHome).toHaveBeenCalledWith(entry);
  await tapNote('back');
  expect(close).toHaveBeenCalledTimes(1);
});

test('a link to a heading of the open note leaves the note as it is', async () => {
  const s = mockServer(response(snapshot), response(page(update('# Plan\n\n[[Réunion#Plan]]'), entry)));
  await render(<Reader client={s.client} data={{ ...data, entries: [entry] }} initial={entry} expired={jest.fn()} close={jest.fn()} />);
  await shown('Réunion › Plan');
  await follow('Réunion › Plan');
  expect(noteText()).toContain('Réunion › Plan');
  expect(note().linkError).toBeUndefined();
  expect(s.requests).toHaveLength(2);
});

test('a link of a note to its own path is to itself, also when another document has that path too', async () => {
  const twin = { ...entry, id: 'twin' };
  const s = mockServer(response(snapshot), response(page(update('[Here](Réunion.md)'), entry)));
  await render(<Reader client={s.client} data={{ ...data, entries: [entry, twin] }} initial={entry} expired={jest.fn()} close={jest.fn()} />);
  await shown('Here');
  await follow('Here');
  expect(note().linkError).toBeUndefined();
  expect(noteText()).toContain('Here');
  expect(s.requests).toHaveLength(2);
});

test.each(['list', 'Home'])('linked notes return to the %s in one step', async from => {
  const [first, second] = data.entries as [typeof entry, typeof entry];
  const third = { ...entry, id: 'doc-3', path: 'Mémo.md', name: 'Mémo.md' };
  const read = (text: string, item = entry) => [response(snapshot), response(page(update(text), item))];
  const s = mockServer(...read('[Two](../Réunion.md)', first), ...read('[Three](Mémo.md)', second),
    ...read('Third note', third), ...read('Read again', first));
  const close = jest.fn(), atHome = from === 'Home';
  await render(<Reader client={s.client} data={{ ...data, entries: [first, second, third] }} initial={first}
    expired={jest.fn()} close={close} home={atHome ? homeProps() : undefined} />);
  await shown('Two');
  await tapNote('options');
  expect(choices()).not.toContain('Back to ' + from);
  await answer('close');
  await follow('Two');
  await shown('Three');
  await follow('Three');
  await shown('Third note');
  expect(note().home).toBe(false);
  await tapNote('options');
  await choose('Back to ' + from);
  expect(close).toHaveBeenCalledTimes(atHome ? 0 : 1);
  if (!atHome) return;
  await shown('Read again');
  expect(note().home).toBe(true);
});

test('HTML keeps a single isolated native view in full screen and falls back to source on isolation failure', async () => {
  const html = { ...entry, path: 'demo.html', name: 'demo.html', title: 'Mockup' };
  const text = '<script>alert(1)</script><img src="https://example.org/photo">';
  const s = mockServer(response(snapshot), response(page(update(text), html)));
  await render(<Reader client={s.client} data={{ ...data, entries: [html] }} initial={html}
    home={homeProps()} expired={jest.fn()} close={jest.fn()} />);
  const original = await screen.findByTestId('DashboardView');
  expect(original.props.html).toBe(text);
  expect(header().heading).toMatchObject({ mode: 'home', title: 'Mockup' });
  await tapHeader('options');
  await choose('Original size');
  expect(view('DashboardView')).toBe(original);
  expect(original.props.fit).toBe(false);
  await tapHeader('full');
  expect(has('ReaderHeaderView')).toBe(false);
  expect(view('DashboardView')).toBe(original);
  await fireEvent(original, 'onFailure', { nativeEvent: { message: 'Not isolated' } });
  await screen.findByText('HTML source preview');
  expect(screen.getByText(text)).toBeTruthy();
  expect(has('DashboardView')).toBe(false);
  expect(s.requests).toHaveLength(2);
});

test.each([
  [403, { error: 'Not a member of this vault' }, 1], [404, { error: 'Unknown vault' }, 1], [403, '<html>Sign in</html>', 0], [500, {}, 0],
])('refresh HTTP %d (%j) covers the body and invalidates only a rejected item', async (status, body, calls) => {
  const s = mockServer(response(snapshot), response(page(update('First read'))), response(body, status));
  const onUnavailable = jest.fn();
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()}
    onUnavailable={onUnavailable} />);
  await shown('First read');
  await tapNote('options');
  await choose('Refresh');
  await failed();
  expect(noteText()).toBe('');
  expect(onUnavailable).toHaveBeenCalledTimes(calls);
});

test('a PDF uses its single verified handle for page navigation and zoom, then releases it', async () => {
  const file = data.entries[2]!;
  const pdf = { id: 'pdf-1', docId: file.id, sha256: 'a'.repeat(64), size: 1234 };
  const s = mockServer(response({ blobs: [pdf] }), response({ direct: false }),
    { ...response(new Uint8Array()), handle: 'verified-pdf' });
  const onRead = jest.fn();
  const viewer = await render(<Reader client={s.client} data={data} initial={file} expired={jest.fn()} close={jest.fn()}
    onRead={onRead} />);
  const surface = await screen.findByTestId('ReaderIO');
  expect(onRead).toHaveBeenCalledWith(file);
  await fireEvent(surface, 'onViewportChange', { nativeEvent: { page: 1, pages: 4, percent: 100, metadata: '1 KB' } });
  await send('bar', 'in');
  expect(media.setZoom).toHaveBeenCalledWith(1.5);
  await send('bar', 'next');
  expect(media.showPage).toHaveBeenCalledWith(2);
  await send('bar', 'pages');
  expect(sheet()).toEqual({ kind: 'pages', count: 4, current: 1 });
  await answer('page', '5');
  expect(media.showPage).toHaveBeenCalledTimes(1);
  await send('bar', 'pages');
  await answer('page', '3');
  expect(media.showPage).toHaveBeenLastCalledWith(3);
  expect(s.requests).toHaveLength(3);
  await viewer.unmount();
  expect(discard).toHaveBeenCalledWith('verified-pdf');
});

test('a picture that the vault lists as a file is shown from the copy of its note', async () => {
  const photo = { kind: 'file' as const, id: 'photo', path: 'Journée/Photo.png', name: 'Photo.png' };
  const listed = { ...data, entries: [...data.entries, photo] };
  mockOffline.mockImplementation(async input => {
    const { op, entry: holder } = JSON.parse(input);
    // Its own copy can be another version than the one that belongs to the note.
    if (op === 'open') return JSON.stringify({ ...opened(holder.id === entry.id ? 'with-note' : 'own'), file: photo.id });
    return op === 'hasAsset' ? 'false' : 'null';
  });
  const { client } = mockServer(response(snapshot), response(page(update('![x](Photo.png)'))), response({ error: 'Internal error' }, 500));
  const access = { client, data: listed, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
  await render(<CopyContext.Provider value={{ access, items: [], failed: jest.fn(), waiting: jest.fn() } as never}>
    <Reader client={client} data={listed} initial={entry} expired={jest.fn()} close={jest.fn()} />
  </CopyContext.Provider>);
  await waitFor(() => expect(note().images).toHaveLength(1));
  await tapNote('load', '0');
  await waitFor(() => expect(note().images[0]).toMatchObject({ handle: 'with-note' }));
});

test.each([['the same file', 'a', 'kept'], ['a newer file', 'b', 'new']])('the saved copy stands in for a slow PDF until %s arrives', async (_, version, last) => {
  jest.useFakeTimers();
  try {
    jest.mocked(discard).mockClear();
    const file = data.entries[2]!;
    mockOffline.mockImplementation(async input => {
      const { op } = JSON.parse(input);
      return op === 'open' ? JSON.stringify(opened('kept', 'pdf', 'a'.repeat(64))) : op === 'hasAsset' ? 'false' : 'null';
    });
    let finish = (_: Reply) => {};
    const { client } = mockServer(response({ blobs: [{ id: 'pdf', docId: file.id, sha256: version.repeat(64), size: 10 }] }),
      response({ direct: false }), new Promise<Reply>(resolve => { finish = resolve; }));
    const access = { client, data, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
    const items = (digest: string) => [{ entry: file, assets: [{ path: file.path, digest: digest.repeat(64) }], partial: false, pending: false }];
    const props = { client, data, initial: file, expired: jest.fn(), close: jest.fn() };
    const save = jest.fn(), waiting = jest.fn();
    const ui = (digest?: string) => <CopyContext.Provider value={{ access, items: digest ? items(digest) : [], allowed: true, save,
      failed: jest.fn(), waiting } as never}>
      <Reader {...props} />
    </CopyContext.Provider>;
    const root = await render(ui('a'));
    await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
    expect(view('ReaderIO').props.handle).toBe('kept');
    expect(header().heading.detail).toBe('Saved copy');
    // The list of files came from the server, so it is there.
    expect(waiting).not.toHaveBeenCalled();
    const turn = (page: number) => fireEvent(screen.getByTestId('ReaderIO'), 'onViewportChange',
      { nativeEvent: { page, pages: 9, percent: 100, metadata: '' } });
    await turn(1);
    await turn(5);
    media.showPage.mockClear();
    // The check of all copies can store the newer file first.
    await root.rerender(ui(version));
    await act(async () => { finish({ ...response(new Uint8Array()), handle: 'new' }); });
    expect(view('ReaderIO').props.handle).toBe(last);
    expect(header().heading.detail).not.toBe('Saved copy');
    expect(jest.mocked(discard).mock.calls).toEqual([[last === 'new' ? 'kept' : 'new']]);
    if (last === 'new') {
      await turn(1);
      expect(media.showPage).toHaveBeenLastCalledWith(5);
    }
    // Saving again after the copy was removed must not use a handle that is gone.
    await root.rerender(ui());
    await tapHeader('options');
    await choose('Save offline');
    expect(save).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ handle: last }));
  } finally { jest.useRealTimers(); }
});

test.each([['note', 'fails'], ['note', 'is slow'], ['PDF', 'fails'], ['PDF', 'is slow']])(
  'an open %s says that it is an older version when the request for the changed one %s', async (kind, how) => {
    jest.useFakeTimers();
    try {
      mockOffline.mockImplementation(async input => JSON.parse(input).op === 'hasAsset' ? 'false' : 'null');
      const old = kind === 'note' ? entry : data.entries[2]!, moved = { ...old, path: 'Archive/' + old.name };
      const version = (item: Entry, name: string) => kind === 'note' ? [response(snapshot), response(page(update(name), item))] :
        [response({ blobs: [{ id: 'pdf', docId: item.id, sha256: (item === old ? 'a' : 'b').repeat(64), size: 10 }] }),
          response({ direct: false }), { ...response(new Uint8Array()), handle: name }];
      let answer = (_: Reply) => {};
      const late = new Promise<Reply>(resolve => { answer = resolve; }), failure = response({ error: 'Internal error' }, 500);
      const { client } = mockServer(...version(old, 'old'), late, ...version(moved, 'new'));
      const told = jest.fn(), lease = new AbortController().signal, scope = { base, account: 'r', vault: data.vault.id };
      const reader = (item: Entry) => {
        const listed = { ...data, entries: data.entries.map(entry => entry === old ? item : entry) };
        const access = { client, data: listed, scope, offline: false, lease };
        return <CopyContext.Provider value={{ access, items: [], failed: told, waiting: jest.fn() } as never}>
          <Reader client={client} data={listed} initial={old} expired={jest.fn()} close={jest.fn()} />
        </CopyContext.Provider>;
      };
      const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
      const seen = () => kind === 'note' ? [note().detail === 'Saved copy', noteText()] :
        [header().heading.detail === 'Saved copy', view('ReaderIO').props.handle];
      const root = await render(reader(old));
      await pass(6000);
      expect(seen()).toEqual([false, 'old']);
      await root.rerender(reader(moved));
      await pass(0);
      expect(seen()).toEqual([false, 'old']);
      if (how === 'is slow') await pass(5000);
      else { answer(failure); await pass(0); }
      expect(seen()).toEqual([true, 'old']);
      // The vault hears of a failure, so that it can find out whether the server is gone.
      if (how === 'fails') expect(told).toHaveBeenCalledWith(moved, expect.anything());
      answer(failure);
      await pass(30_000);
      expect(seen()).toEqual([false, 'new']);
    } finally { jest.useRealTimers(); }
  });

test.each(['note', 'PDF'])('a saved %s that stands in is replaced when the server gives it again', async kind => {
  jest.useFakeTimers();
  try {
    const file = data.entries[2]!, failure = response({ error: 'Internal error' }, 500);
    mockOffline.mockImplementation(async input => {
      const { op } = JSON.parse(input);
      return op === 'read' ? JSON.stringify({ content: 'Saved text', path: entry.path, checkedAt: 1 }) :
        op === 'open' ? JSON.stringify(opened('kept')) : op === 'hasAsset' ? 'false' : 'null';
    });
    const { client, requests } = kind === 'note' ? mockServer(failure, failure, response(snapshot), response(page(update('New text')))) :
      mockServer(failure, failure, response({ blobs: [{ id: 'pdf', docId: file.id, sha256: 'a'.repeat(64), size: 10 }] }),
        response({ direct: false }), { ...response(new Uint8Array()), handle: 'new' });
    const access = { client, data, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
    const root = await render(<CopyContext.Provider value={{ access, items: [], failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={data} initial={kind === 'note' ? entry : file} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    const seen = () => kind === 'note' ? [note().detail, noteText()] : [header().heading.detail, view('ReaderIO').props.handle];
    const saved = kind === 'note' ? 'Saved text' : 'kept';
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(seen()).toEqual(['Saved copy', saved]);
    // Still failing.
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(requests).toHaveLength(2);
    expect(seen()).toEqual(['Saved copy', saved]);
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(seen()[0]).not.toBe('Saved copy');
    expect(seen()[1]).toBe(kind === 'note' ? 'New text' : 'new');
    const { length } = requests;
    await act(async () => { await jest.advanceTimersByTimeAsync(120_000); });
    expect(requests).toHaveLength(length);
    await root.unmount();
  } finally { jest.useRealTimers(); }
});

test('a file that this app cannot open is not downloaded again behind its saved copy', async () => {
  jest.useFakeTimers();
  try {
    const file = data.entries[2]!, listed = response({ blobs: [{ id: 'pdf', docId: file.id, sha256: 'b'.repeat(64), size: 10 }] });
    mockOffline.mockImplementation(async input => ({ open: JSON.stringify(opened('kept')), hasAsset: 'false' })[JSON.parse(input).op as string] ?? 'null');
    const { client, requests } = mockServer(listed, response({ direct: false }), new ReaderError('media'));
    const access = { client, data, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
    const root = await render(<CopyContext.Provider value={{ access, items: [], failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={data} initial={file} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await act(async () => { await jest.advanceTimersByTimeAsync(120_000); });
    expect(header().heading.detail).toBe('Saved copy');
    expect(view('ReaderIO').props.handle).toBe('kept');
    expect(requests).toHaveLength(3);
    await root.unmount();
  } finally { jest.useRealTimers(); }
});

test('a saved page that stands in works as it does without a connection', async () => {
  const html = { ...entry, path: 'demo.html', name: 'demo.html' };
  mockOffline.mockImplementation(async input => JSON.parse(input).op === 'read' ?
    JSON.stringify({ content: '<p>Saved</p>', path: html.path, checkedAt: 1 }) : 'null');
  const failure = response({ error: 'Internal error' }, 500), { client, requests } = mockServer(failure, failure);
  const listed = { ...data, entries: [html] }, load = jest.fn();
  const access = { client, data: listed, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
  await render(<CopyContext.Provider value={{ access, items: [], failed: jest.fn(), waiting: jest.fn() } as never}>
    <Reader client={client} data={listed} initial={html} expired={jest.fn()} close={jest.fn()} approvals={{ load } as never} />
  </CopyContext.Provider>);
  const page = await screen.findByTestId('DashboardView');
  expect(header().heading.detail).toBe('Saved copy');
  // A question for the server must not close the page, nor touch the access given to a newer version.
  await fireEvent(page, 'onCommand', { nativeEvent: { id: '1', request: JSON.stringify({ method: 'notes.read', params: 'demo.html' }) } });
  await act(async () => {});
  expect(view('DashboardView')).toBe(page);
  expect(requests).toHaveLength(1);
  expect(load).not.toHaveBeenCalled();
});

describe('a file that stands in on a page', () => {
  const html = { ...entry, path: 'demo.html', name: 'demo.html' }, listed = { ...data, entries: [html] };
  const photo = { id: 'img', docId: null, relPath: 'attachments/photo.png', sha256: 'a'.repeat(64), size: 12 };
  const scope = { base, account: 'r', vault: data.vault.id };
  async function open() {
    let finish!: (reply: Reply) => void;
    const { client } = mockServer(response(snapshot), response(page(update('<img src="attachments/photo.png">'), html)),
      response({ blobs: [photo] }), new Promise<Reply>(resolve => { finish = resolve; }));
    mockOffline.mockImplementation(async input => ({ open: JSON.stringify(opened('kept')), hasAsset: 'false' })[JSON.parse(input).op as string] ?? 'null');
    // The check in the background has already stored another version.
    const items = [{ entry: html, assets: [{ path: photo.relPath, blob: 'next' }], pending: false, partial: false }];
    const lease = new AbortController().signal, expired = jest.fn();
    const access = { client, data: listed, scope, offline: false, lease };
    const root = await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={html} expired={expired} close={jest.fn()} />
    </CopyContext.Provider>);
    await fireEvent(await screen.findByTestId('DashboardView'), 'onResource', { nativeEvent: { id: '1', path: photo.relPath } });
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    await pass(5000);
    expect(media.supply).toHaveBeenCalledWith('1', 'image/png', 'AQ==');
    return { root, lease, expired, pass, finish };
  }
  beforeEach(() => {
    jest.useFakeTimers();
    media.supply.mockClear();
    Object.assign(runtime, { readAsset: async () => 'AQ==' });
  });
  afterEach(() => {
    Object.assign(runtime, { readAsset: undefined });
    jest.useRealTimers();
  });

  test('is not refused twice for one answer', async () => {
    mockOffline.mockImplementation(async input => ({ open: JSON.stringify(opened('kept', 'img')), hasAsset: 'false' })[JSON.parse(input).op as string] ?? 'null');
    const { client } = mockServer(response(snapshot), response(page(update('<img src="attachments/photo.png">'), html)),
      response({ blobs: [photo] }), response({ error: 'Blob not found' }, 404));
    const failed = jest.fn(), access = { client, data: listed, scope, offline: false, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items: [], failed, waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={html} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await fireEvent(await screen.findByTestId('DashboardView'), 'onResource', { nativeEvent: { id: '1', path: photo.relPath } });
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    expect(media.supply.mock.calls).toEqual([['1', '', '']]);
    expect(failed.mock.calls).toEqual([[html, expect.objectContaining({ revokedBlob: 'img' })]]);
  });

  test.each([true, false])('ends its request with the page (closed: %s)', async closed => {
    const { root, expired, pass, finish } = await open();
    if (closed) await root.unmount();
    finish(response({ error: 'Authentication required' }, 401));
    await pass(0);
    expect(expired).toHaveBeenCalledTimes(closed ? 0 : 1);
  });

  test.each([false, true])('closes the page when another request brings its refusal (notice dismissed: %s)', async dismissed => {
    const { lease, pass } = await open();
    if (dismissed) await fireEvent.press(screen.getByLabelText('Dismiss notice'));
    expect(!!screen.queryByText('Some page files are saved copies and may be old.')).toBe(!dismissed);
    await act(() => holdAccess(scope, html, new ReaderError('denied', 1000, false, 'next'), lease));
    await pass(0);
    expect(has('DashboardView')).toBe(true);
    await act(() => holdAccess(scope, html, new ReaderError('denied', 1000, false, 'last'), lease));
    await pass(0);
    expect(has('DashboardView')).toBe(false);
  });
});

describe('an enlarged image borrows the file of its note', () => {
  const photo = { kind: 'file' as const, id: 'photo', path: 'Journée/Photo.png', name: 'Photo.png' };
  const listed = { ...data, entries: [...data.entries, photo] };
  const blobs = response({ blobs: [{ id: 'img', docId: photo.id, sha256: 'a'.repeat(64), size: 12 }] });
  const text = response(page(update('![x](Photo.png)')));
  let copy = true, version = 'last';
  async function open(...replies: Parameters<typeof mockServer>) {
    jest.mocked(discard).mockClear();
    mockOffline.mockImplementation(async input => {
      const { op } = JSON.parse(input);
      if (op === 'open' && !copy) throw Object.assign(new Error(), { code: 'MISSING' });
      return op === 'read' ? JSON.stringify({ content: '![x](Photo.png)', path: entry.path, checkedAt: 1 }) :
        op === 'open' ? JSON.stringify({ ...opened('kept', version), file: photo.id }) : op === 'hasAsset' ? 'false' : 'null';
    });
    const { client } = mockServer(...replies), lease = new AbortController().signal, onUnavailable = jest.fn();
    // The copy on this phone is of the last version.
    const items = [{ entry: photo, assets: [{ path: photo.path, blob: version, digest: 'b'.repeat(64) }], pending: false, partial: false }];
    const failed = (item: Entry, error: ReaderError) => holdAccess({ base, account: 'r', vault: data.vault.id }, item, error, lease);
    const ui = (data: Catalog) => <CopyContext.Provider value={{ items, failed, waiting: jest.fn(),
      access: { client, data, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease } } as never}>
      <Reader client={client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} onUnavailable={onUnavailable} />
    </CopyContext.Provider>;
    const root = await render(ui(listed));
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    await pass(5000);
    await tapNote('load', '0');
    await pass(5000);
    await tapNote('image', '0');
    return { onUnavailable, lease, pass, change: (data: Catalog) => root.rerender(ui(data)) };
  }
  beforeEach(() => { copy = true; version = 'last'; jest.useFakeTimers(); });
  afterEach(() => jest.useRealTimers());

  test('and stays open when the server refuses only a newer version', async () => {
    let finish = (_: Reply) => {};
    const late = new Promise<Reply>(resolve => { finish = resolve; });
    const { pass } = await open(response(snapshot), text, blobs, late);
    finish(response({ error: 'Blob not found' }, 404));
    await pass(0);
    expect(view('ReaderIO').props.handle).toBe('kept');
    expect(header().heading.detail).toBe('Saved copy');
    expect(discard).not.toHaveBeenCalled();
  });

  test('and asks no more for a version that the server refused', async () => {
    const denial = response({ error: 'Blob not found' }, 404);
    mockOffline.mockClear();
    const { pass } = await open(response(snapshot), text, blobs, denial, blobs, denial, blobs, denial);
    await pass(90_000);
    expect(mockOffline.mock.calls.filter(([input]) => JSON.parse(input).op === 'revokeAsset')).toHaveLength(1);
    expect(view('ReaderIO').props.handle).toBe('kept');
  });

  test.each(['image', 'note'])('and closes when the server refuses the %s', async kind => {
    version = 'img';
    let finish = (_: Reply) => {};
    const late = new Promise<Reply>(resolve => { finish = resolve; });
    const { onUnavailable, pass } = await (kind === 'image' ? open(response(snapshot), text, blobs, late) : open(late, blobs, new Promise(() => {})));
    expect(view('ReaderIO').props.handle).toBe('kept');
    finish(response({ error: 'Blob not found' }, 404));
    await pass(0);
    expect(has('ReaderIO')).toBe(false);
    expect(jest.mocked(discard).mock.calls).toEqual([['kept']]);
    // The refusal of a version reaches the preview of that version as a hold.
    expect([...new Set(onUnavailable.mock.calls.map(([item]) => item))]).toEqual(kind === 'image' ? [] : [entry]);
    if (kind === 'image') expect(note().images[0]).toMatchObject({ error: expect.any(String) });
    else expect(note().error).toBeTruthy();
  });

  test('and follows it to a newer version', async () => {
    let finish = (_: Reply) => {};
    const late = new Promise<Reply>(resolve => { finish = resolve; });
    const { pass } = await open(response(snapshot), text, blobs, response({ direct: false }), late);
    expect(header().heading.detail).toBe('Saved copy');
    finish({ ...response(new Uint8Array()), handle: 'fresh' });
    await pass(0);
    expect(jest.mocked(discard).mock.calls).toEqual([['kept']]);
    expect(view('ReaderIO').props.handle).toBe('fresh');
    expect(header().heading.detail).not.toBe('Saved copy');
  });

  test.each(['file', 'blob'])('and closes when another request brings the refusal of its %s', async kind => {
    const { lease, pass } = await open(response(snapshot), text, blobs, new Promise(() => {}));
    expect(view('ReaderIO').props.handle).toBe('kept');
    const reason = kind === 'file' ? new ReaderError('missing') : new ReaderError('denied', 1000, false, 'last');
    await act(() => holdAccess({ base, account: 'r', vault: data.vault.id }, photo, reason, lease));
    await pass(0);
    expect(has('ReaderIO')).toBe(false);
    expect(note().images[0]).toMatchObject({ error: expect.any(String) });
  });

  test('and closes for a refusal that comes while a newer version is on its way', async () => {
    const { lease, pass, change } = await open(response(snapshot), text, blobs, new Promise(() => {}), new Promise(() => {}));
    await change({ ...listed, entries: listed.entries.map(item => item === photo ? { ...photo, updatedAt: 5 } : item) });
    expect(view('ReaderIO').props.handle).toBe('kept');
    expect(discard).not.toHaveBeenCalled();
    await act(() => holdAccess({ base, account: 'r', vault: data.vault.id }, photo, new ReaderError('denied', 1000, false, 'last'), lease));
    await pass(0);
    expect(has('ReaderIO')).toBe(false);
    expect(jest.mocked(discard).mock.calls).toEqual([['kept']]);
  });

  test('and Refresh asks for it again after the server gave a damaged file', async () => {
    let finish = (_: Reply) => {};
    const late = new Promise<Reply>(resolve => { finish = resolve; });
    const { pass } = await open(response(snapshot), text, blobs, response({ direct: false }), new ReaderError('integrity'),
      // The image asks first.
      blobs, response(snapshot), text, response({ direct: false }), late);
    await pass(60_000);
    expect(note().images[0]).toMatchObject({ handle: 'kept' });
    await tapNote('options');
    await choose('Refresh');
    expect(note().images[0]).toMatchObject({ handle: 'kept' });
    finish({ ...response(new Uint8Array()), handle: 'fresh' });
    await pass(0);
    expect(note().images[0]).toMatchObject({ handle: 'fresh' });
    expect(view('ReaderIO').props.handle).toBe('fresh');
  });

  test('and closes when the image leaves the note', async () => {
    const { change } = await open(response(snapshot), response(page(update('![[Photo.png]]'))), blobs, new Promise(() => {}));
    expect(view('ReaderIO').props.handle).toBe('kept');
    await change({ ...listed, entries: listed.entries.filter(item => item !== photo) });
    expect(has('ReaderIO')).toBe(false);
  });

  test('and stays open when a later request only fails', async () => {
    copy = false;
    const failure = response({ error: 'Internal error' }, 500);
    const { pass, change } = await open(response(snapshot), text, blobs, response({ direct: false }),
      { ...response(new Uint8Array()), handle: 'fresh' }, failure, failure);
    expect(view('ReaderIO').props.handle).toBe('fresh');
    await change({ ...listed, entries: listed.entries.map(item => item === photo ? { ...photo, updatedAt: 5 } : item) });
    await pass(0);
    expect(note().images[0]).toMatchObject({ handle: 'fresh' });
    expect(note().images[0].error).toBeUndefined();
    expect(view('ReaderIO').props.handle).toBe('fresh');
    expect(discard).not.toHaveBeenCalledWith('fresh');
  });
});

test('an edit of the note does not load the PDF opened from it again', async () => {
  jest.mocked(discard).mockClear();
  const file = data.entries[2]!, text = '[report](Données.pdf)';
  const pdf = () => [response({ blobs: [{ id: 'pdf', docId: file.id, sha256: 'a'.repeat(64), size: 10 }] }),
    response({ direct: false }), { ...response(new Uint8Array()), handle: 'pdf' }];
  const { client } = mockServer(response(snapshot), response(page(update(text))), ...pdf(),
    response(snapshot), response(page(update(text + ' edited'))), ...pdf());
  mockOffline.mockImplementation(async input => JSON.parse(input).op === 'hasAsset' ? 'false' : 'null');
  const lease = new AbortController().signal, props = { client, initial: entry, expired: jest.fn(), close: jest.fn() };
  const ui = (data: Catalog) => <CopyContext.Provider value={{ items: [], failed: jest.fn(), waiting: jest.fn(),
    access: { client, data, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease } } as never}>
    <Reader {...props} data={data} />
  </CopyContext.Provider>;
  const root = await render(ui(data));
  await shown('report');
  await follow('report');
  await waitFor(() => expect(view('ReaderIO').props.handle).toBe('pdf'));
  await root.rerender(ui({ ...data, entries: data.entries.map(item => item === entry ? { ...entry, updatedAt: 5 } : item) }));
  await shown('edited');
  expect(discard).not.toHaveBeenCalled();
});

test('text of an older version cannot be saved as the current one', async () => {
  mockOffline.mockResolvedValue('null');
  const failure = response({ error: 'Internal error' }, 500);
  const { client } = mockServer(response(snapshot), response(page(update('First text'))), failure, failure);
  const access = { client, data, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
  const ui = (data: Catalog) => <CopyContext.Provider value={{ access, items: [], allowed: true, save: jest.fn(),
    failed: jest.fn(), waiting: jest.fn() } as never}>
    <Reader client={client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />
  </CopyContext.Provider>;
  const root = await render(ui(data));
  await shown('First text');
  await tapNote('options');
  expect(choices()).toContain('Save offline');
  await answer('close');
  // The list already has the edited note, but its text does not arrive.
  await root.rerender(ui({ ...data, entries: data.entries.map(item => item === entry ? { ...entry, updatedAt: 5 } : item) }));
  await act(async () => {});
  expect(noteText()).toBe('First text');
  await tapNote('options');
  expect(choices()).not.toContain('Save offline');
});

test.each([
  [403, 'You do not have access to this attachment', true],
  [404, 'Blob not found', true],
  // Baalda does not say this.
  [403, 'Not allowed', false],
] as const)('a standalone Markdown attachment handles HTTP %i (%s) without deleting its parent', async (status, error, revoke) => {
  const scope = { base, account: 'viewer', vault: data.vault.id };
  const image = { id: 'img', relPath: 'attachments/test.png', docId: null, sha256: 'a'.repeat(64), size: 12 };
  const text = 'Still readable\n\n![Phöto](../attachments/test.png)';
  const s = mockServer(response(snapshot), response(page(update(text))), response({ blobs: [image] }), response({ error }, status));
  const commands: { op: string; blob?: string }[] = [];
  mockOffline.mockImplementation(async input => {
    const command = JSON.parse(input);
    commands.push(command);
    if (command.op === 'open') throw Object.assign(new Error(), { code: 'MISSING' });
    return command.op === 'hasAsset' ? 'true' : command.op === 'items' ? '[]' : 'null';
  });
  const controller = new AbortController();
  function Page() {
    const copies = useCopies({
      access: { client: s.client, data, scope, offline: false }, items: [], controller, allowed: true, checking: false,
      expired: jest.fn(), denied: jest.fn(), doubt: jest.fn(), changed: jest.fn(),
    });
    return <CopyContext.Provider value={copies}>
      <Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>;
  }
  await render(<Page />);
  await shown('Still readable');
  await tapNote('load', '0');
  await waitFor(() => expect(note().images[0].error).toMatch(revoke ? 'You no longer have access to this item.' : 'Could not reach the server.'));
  expect(noteText()).toContain('Still readable');
  expect(commands.filter(c => c.op === 'revokeAsset')).toEqual(revoke ? [{ ...scope, op: 'revokeAsset', blob: image.id }] : []);
  expect(commands.some(c => ['clearVault', 'remove', 'pending'].includes(c.op))).toBe(false);
});

test('enlarging an inline image keeps its protected handle and previous note intact until exit', async () => {
  const image = { id: 'img', relPath: 'attachments/test.png', docId: null, sha256: 'a'.repeat(64), size: 12 };
  const text = 'Original note\n\n![Phöto](../attachments/test.png)';
  const s = mockServer(response(snapshot), response(page(update(text))), response({ blobs: [image] }),
    response({ direct: false }), { ...response(new Uint8Array()), handle: 'protected-image' });
  const home = homeProps();
  const viewer = await render(<Reader client={s.client} data={data} initial={entry} home={home}
    expired={jest.fn()} close={jest.fn()} />);
  await shown('Original note');
  await tapNote('image', '0');
  expect(has('ReaderIO')).toBe(false);
  await tapNote('load', '0');
  await waitFor(() => expect(note().images[0].handle).toBe('protected-image'));
  // The note sends the index, then the caption of the image that was tapped.
  await tapNote('image', '0\nRuelle photo');
  expect(home.fullScreen).toHaveBeenLastCalledWith(true);
  expect(view('ReaderIO').props.handle).toBe('protected-image');
  expect(screen.getByText('Ruelle photo')).toBeTruthy();
  await tapHeader('back');
  expect(home.fullScreen).toHaveBeenLastCalledWith(false);
  expect(has('ReaderIO')).toBe(false);
  expect(noteText()).toContain('Original note');
  expect(note().images[0].handle).toBe('protected-image');
  expect(s.requests).toHaveLength(5);
  expect(discard).not.toHaveBeenCalledWith('protected-image');
  await viewer.unmount();
  expect(discard).toHaveBeenCalledWith('protected-image');
});

test('a note can switch between its formatted text and its stored source', async () => {
  const text = '---\ntype: index\n---\n# Plan\n\n**Bold** text';
  const s = mockServer(response(snapshot), response(page(update(text))));
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />);
  await shown('type: index');
  expect(blocks()[1]).toMatchObject({ heading: 1, runs: [{ text: 'Plan' }] });
  await tapNote('options');
  await choose('View source');
  expect(note().raw).toBe(true);
  expect(noteText()).toBe(text);
  await tapNote('options');
  await choose('View formatted');
  expect(noteText()).toBe('type: index\nPlan\nBold text');
  expect(s.requests).toHaveLength(2);
});

test('a linked PDF waits for a tap and remote Markdown images never issue requests', async () => {
  const text = '# Títre accentué\n\n![remote](https://images.example.org/spy.png)\n\n[Rapport détaillé PDF](Données.pdf)';
  const s = mockServer(response(snapshot), response(page(update(text))), response({ blobs: [] }));
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />);
  await shown('Títre accentué');
  expect(s.requests).toHaveLength(2);
  expect(noteText()).toContain('Image unavailable');
  await follow('Rapport détaillé PDF');
  expect(header().heading.title).toBe('Données.pdf');
  await waitFor(() => expect(s.requests).toHaveLength(3));
  expect(s.requests[2]?.url).toContain('/personal/blobs?');
});

test('failed refresh hides text but keeps the previous check time and retry control', async () => {
  const s = mockServer(response(snapshot), response(page(update('Known note'))), response({}, 500));
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />);
  await shown('Known note');
  const { detail, info } = note();
  // The check time belongs to the details, so the folder name has room.
  expect(detail).toBe('Journée');
  expect(info).toEqual({ path: 'Journée/Réunion.md', facts: 'Note', offline: false, saved: false, checked: expect.stringMatching(/\d/) });
  await tapNote('options');
  expect(sheet().info).toEqual(info);
  await choose('Refresh');
  await failed();
  expect(blocks()).toEqual([]);
  expect(note()).toMatchObject({ detail, info });
});

test('without a connection a note draws the ![[image]] saved with it', async () => {
  const items = [{ entry, assets: [{ path: 'Kept/Photo.png' }] }, { entry: { ...entry, id: 'other' }, assets: [{ path: 'Else/Photo.png' }] }];
  const copies = (offline: boolean) => ({ access: { offline }, items }) as never;
  const props = { client: {}, data: { ...data, entries: [] }, path: entry.path, raw: false } as never;
  const page = (offline: boolean) => <CopyContext.Provider value={copies(offline)}>
    <AttachmentOwner.Provider value={entry}><NativeNote {...props as object as Parameters<typeof NativeNote>[0]}
      text={offline ? savedText('![[Photo.png]]', items[0]!) as never : { content: '![[Photo.png]]', checkedAt: 1, path: entry.path }} /></AttachmentOwner.Provider>
  </CopyContext.Provider>;
  const shown = await render(page(true));
  expect(blocks()).toMatchObject([{ kind: 'image', target: 0 }]);
  expect(note().images).toHaveLength(1);
  // With a connection the list of files decides, and this one has no such file.
  await shown.rerender(page(false));
  expect(blocks().some(block => block.kind === 'image')).toBe(false);
});

test.each([['of another document', false, 'old'], ['of this document', true, 'photo'], ['from an older version of the app, without the ID of its document,', false, undefined]])(
  'with a connection a saved image %s stands in for a failed one: %s', async (_, stands, file) => {
    const photo = { kind: 'file' as const, id: 'photo', name: 'Photo.png', path: 'Journée/Photo.png' }, listed = { ...data, entries: [entry, photo] };
    const text = 'See the [full photo](Photo.png) now';
    mockOffline.mockImplementation(async input => {
      const cmd = JSON.parse(input);
      // Only the note holds the image.
      if (cmd.op === 'open' && cmd.entry.id !== entry.id) throw Object.assign(new Error(), { code: 'MISSING' });
      return cmd.op === 'hasAsset' ? 'false' : cmd.op === 'open' ? JSON.stringify({ ...opened('saved-image'), file }) : 'null';
    });
    const { client } = mockServer(response(snapshot), response(page(update(text))), response({ error: 'Internal error' }, 500));
    const items = [{ entry, assets: [{ path: photo.path, blob: 'last' }], partial: false, pending: false }];
    const access = { client, data: listed, scope: { base, account: 'reader', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={entry} expired={jest.fn()} close={jest.fn()} /></CopyContext.Provider>);
    await shown('full photo');
    await follow('full photo');
    if (stands) await waitFor(() => expect(view('ReaderIO').props.handle).toBe('saved-image'));
    else {
      await waitFor(() => expect(jest.requireMock('../src/platform/io').discard).toHaveBeenCalledWith('saved-image'));
      expect(screen.queryByTestId('ReaderIO')?.props.handle).not.toBe('saved-image');
    }
  });

test('a web link opens only after the reader has seen its address', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}), launch = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error());
  mockOffline.mockImplementation(async input => JSON.parse(input).op === 'read'
    ? JSON.stringify({ content: '[Site](https://example.com/a) x\n\n```js\nconst a\n```', path: entry.path, checkedAt: 1 }) : 'null');
  const access = { client: {}, data, scope: { base, account: 'reader', vault: data.vault.id }, offline: true };
  await render(<CopyContext.Provider value={{ access, items: [], failed: jest.fn(), waiting: jest.fn() } as never}>
    <Reader client={{} as never} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} /></CopyContext.Provider>);
  const press = (value: string) => fireEvent(screen.getByTestId('ReaderNoteView'), 'onNoteAction', { nativeEvent: { action: 'web', value } });
  await waitFor(() => expect(noteText()).toContain('Site'));
  expect(blocks()).toContainEqual(expect.objectContaining({ kind: 'code', text: 'const a', runs: [{ text: 'const', color: 'keyword' }, { text: ' a' }] }));
  await press('1');
  await press('');
  expect(alert).not.toHaveBeenCalled();
  await press('0');
  expect(alert).toHaveBeenLastCalledWith('Open external link?', 'https://example.com/a', expect.any(Array));
  expect(launch).not.toHaveBeenCalled();
  await act(async () => alert.mock.calls[0]![2]![1]!.onPress!());
  expect(launch).toHaveBeenCalledWith('https://example.com/a');
  expect(alert).toHaveBeenLastCalledWith('Couldn’t open link', expect.any(String));
  alert.mockRestore();
  launch.mockRestore();
});

test('a link to an image that is saved with its note opens the saved image', async () => {
  const path = 'Journée/Photo.png';
  const text = '![x](Photo.png)\n\nSee the [full photo](Photo.png) now';
  // Only the note holds the image. It has no copy of its own.
  mockOffline.mockImplementation(async input => {
    const cmd = JSON.parse(input);
    if (cmd.entry.id !== entry.id) throw Object.assign(new Error(), { code: 'MISSING' });
    return JSON.stringify(cmd.op === 'read' ? { content: text, path: entry.path, checkedAt: 1 } : opened('saved-image'));
  });
  const items = [{ entry, assets: [{ path }], partial: false, pending: false }];
  const access = { client: {}, data, scope: { base, account: 'reader', vault: data.vault.id }, offline: true };
  await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
    <Reader client={{} as never} data={{ ...data, entries: [entry] }} initial={entry} expired={jest.fn()} close={jest.fn()} /></CopyContext.Provider>);
  await waitFor(() => expect((note() as unknown as { links: string[] }).links).toEqual(['saved']));
  await follow('full photo');
  await waitFor(() => expect(view('ReaderIO').props.handle).toBe('saved-image'));
  expect(screen.queryByText(/isn’t downloaded/)).toBeNull();
});

describe('a document that moved after it was saved', () => {
  const scope = { base, account: 'r', vault: data.vault.id }, failure = () => response({ error: 'Internal error' }, 500);
  // Like the native library, which knows a copy only by the path that it was saved with.
  const store = (copies: Record<string, unknown>) => mockOffline.mockImplementation(async input => {
    const { op, entry: holder, path } = JSON.parse(input);
    if (op !== 'open' && op !== 'read') return op === 'hasAsset' ? 'false' : 'null';
    const found = copies[[holder.id, holder.path, ...op === 'open' ? [path] : []].join('|')];
    if (!found) throw Object.assign(new Error(), { code: 'MISSING' });
    return JSON.stringify(found);
  });
  const onRead = jest.fn();
  const show = (initial: typeof entry, listed: Catalog, items: unknown[], ...replies: Parameters<typeof mockServer>) => {
    const { client } = mockServer(...replies);
    const access = { client, data: listed, scope, offline: false, lease: new AbortController().signal };
    return render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={initial} onRead={onRead} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
  };

  test('a link to a file opens its own copy, not the one that the note holds at that path', async () => {
    const photo = { kind: 'file' as const, id: 'photo', path: 'Journée/New.png', name: 'New.png' }, old = { ...photo, path: 'Journée/Old.png' };
    store({ [`${entry.id}|${entry.path}|${photo.path}`]: opened('other-file'), [`photo|${old.path}|${old.path}`]: opened('own') });
    const items = [{ entry, assets: [{ path: photo.path }] }, { entry: old, assets: [{ path: old.path }] }];
    await show(entry, { ...data, entries: [...data.entries, photo] }, items, response(snapshot), response(page(update('See the [photo](New.png) now'))), failure());
    await shown('photo');
    await follow('photo');
    await waitFor(() => expect(view('ReaderIO').props.handle).toBe('own'));
  });

  test('a note stands in with its copy', async () => {
    const old = { ...entry, path: 'Before.md' };
    store({ [`${entry.id}|Before.md`]: { content: 'Saved text', path: old.path, checkedAt: 1 } });
    await show(entry, data, [{ entry: old, assets: [] }], failure());
    await shown('Saved text');
  });

  test('a note that is refused while Refresh covers it stays closed when the refresh fails', async () => {
    store({ [`${entry.id}|${entry.path}`]: { content: 'Saved text', path: entry.path, checkedAt: 1 } });
    let fail!: (reply: Reply) => void;
    const lease = new AbortController().signal;
    const { client } = mockServer(failure(), new Promise<Reply>(resolve => { fail = resolve; }));
    const access = { client, data, scope, offline: false, lease };
    await render(<CopyContext.Provider value={{ access, items: [{ entry, assets: [] }], failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await shown('Saved text');
    await tapNote('options');
    await choose('Refresh');
    await act(() => holdAccess(scope, entry, new ReaderError('missing'), lease));
    expect(blocks()).toEqual([]);
    await act(async () => { fail(failure()); });
    expect(blocks()).toEqual([]);
    expect(note().error).toBe('You no longer have access to this item.');
  });

  test('a copy opens as what it was when its document has another type now', async () => {
    const markdown = { ...entry, path: 'Plan.md', name: 'Plan.md' }, html = { ...entry, path: 'Plan.html', name: 'Plan.html' };
    const list = (item: typeof entry) => ({ ...data, entries: [item] });
    store({ [`${entry.id}|Plan.md`]: { content: '# Saved title', path: 'Plan.md', checkedAt: 1 } });
    const first = await show(html, list(html), [{ entry: markdown, assets: [] }], failure());
    await shown('Saved title');
    expect(has('DashboardView')).toBe(false);
    await first.unmount();
    store({ [`${entry.id}|Plan.html`]: { content: '<p>Saved page</p>', path: 'Plan.html', checkedAt: 1 } });
    await show(markdown, list(markdown), [{ entry: html, assets: [] }], failure());
    expect(JSON.stringify((await screen.findByTestId('DashboardView')).props)).toContain('Saved page');
    expect(has('ReaderNoteView')).toBe(false);
    // The source of a page is no preview of a note.
    expect(onRead).toHaveBeenLastCalledWith(markdown, undefined);
  });

  test('a page stands in with its copy and the files saved with it', async () => {
    const html = { ...entry, path: 'now/demo.html', name: 'demo.html' }, old = { ...html, path: 'then/demo.html' };
    store({ [`${entry.id}|${old.path}`]: { content: '<img src="photo.png">', path: old.path, checkedAt: 1 },
      [`${entry.id}|${old.path}|then/photo.png`]: opened('kept') });
    Object.assign(runtime, { readAsset: async () => 'AQ==' });
    media.supply.mockClear();
    await show(html, { ...data, entries: [html] }, [{ entry: old, assets: [{ path: 'then/photo.png' }] }], failure());
    const page = await screen.findByTestId('DashboardView');
    expect(JSON.stringify(page.props)).toContain(old.path);
    await fireEvent(page, 'onResource', { nativeEvent: { id: '1', path: 'then/photo.png' } });
    await waitFor(() => expect(media.supply).toHaveBeenCalledWith('1', 'image/png', 'AQ=='));
    Object.assign(runtime, { readAsset: undefined });
  });
});

test('a link says whether its document is on this phone', async () => {
  const file = (id: string, path: string) => ({ ...entry, id, path, name: path, title: undefined, kind: 'file' as const });
  const [pass, map, guide, menu] = [file('pass', 'Pass.pdf'), file('map', 'Map.pdf'), file('guide', 'Guide.pdf'), file('menu', 'Menu.pdf')];
  const copy = (item: typeof entry, more = {}) => ({ entry: item, assets: [], partial: false, pending: false, ...more });
  const kept = [copy(map), copy(guide, { partial: true }), copy(menu, { pending: true })];
  const content = '[[Pass.pdf]] [[Map.pdf]] [[Guide.pdf]] [[Menu.pdf]] [[Shown.png]] [[Nowhere]]';
  const open = jest.fn(), unsaved = jest.fn();
  const page = (offline: boolean, items: object[], entries: object[]) =>
    <CopyContext.Provider value={{ access: { offline }, items } as never}><AttachmentOwner.Provider value={entry}>
      <NativeNote {...{ client: {}, data: { ...data, entries }, path: 'Trip.md', text: { content }, raw: false, open, unsaved } as object as Parameters<typeof NativeNote>[0]} />
    </AttachmentOwner.Provider></CopyContext.Provider>;
  const press = (value: string) => fireEvent(screen.getByTestId('ReaderNoteView'), 'onNoteAction', { nativeEvent: { action: 'link', value } });
  const all = [entry, pass, map, guide, menu, file('shown', 'Shown.png')];
  const own = copy(entry, { assets: [{ path: 'Shown.png' }] });
  const links = () => (note() as unknown as { links: string[] }).links;

  // Almost no link of an unsaved note is saved, so only the copies are marked.
  const shown = await render(page(false, kept, all));
  expect(links()).toEqual(['', 'saved', 'partial', '', '']);
  // In a saved note the missing ones matter. A file shown in the note is saved with it.
  await shown.rerender(page(false, [own, ...kept], all));
  expect(links()).toEqual(['unsaved', 'saved', 'partial', 'unsaved', 'saved']);
  // A file that waits for the server to allow it again is not there to read.
  await shown.rerender(page(false, [copy(entry, { assets: [{ path: 'Shown.png', pending: true }] }), ...kept], all));
  expect(links()).toEqual(['unsaved', 'saved', 'partial', 'unsaved', 'unsaved']);
  // With a connection an unsaved document still opens.
  await press('0');
  expect(open).toHaveBeenLastCalledWith({ path: 'Pass.pdf', id: 'file:pass' });

  // Offline the list of files holds only the copies. A file shown in the note still opens from its copy.
  const markdown = content + ' [Pass](Pass.pdf)';
  await shown.rerender(<CopyContext.Provider value={{ access: { offline: true }, items: [own, ...kept] } as never}>
    <AttachmentOwner.Provider value={entry}>
      <NativeNote {...{ client: {}, data: { ...data, entries: [entry, map, guide] }, path: 'Trip.md', text: savedText(markdown, own), raw: false, open, unsaved } as object as Parameters<typeof NativeNote>[0]} />
    </AttachmentOwner.Provider></CopyContext.Provider>);
  expect(links()).toEqual(['saved', 'partial', 'saved', 'unsaved']);
  await press('0');
  expect(open).toHaveBeenLastCalledWith({ path: 'Map.pdf', id: 'file:map' });
  open.mockClear();
  // The copy of the note says where a name led, so a document of the same name elsewhere does not take its place.
  const exact = { ...own, entry: { ...entry, wiki: { 'Pass.pdf': { path: 'A/Pass.pdf', id: 'file:other' } } } };
  await shown.rerender(<CopyContext.Provider value={{ access: { offline: true }, items: [exact, copy(pass)] } as never}>
    <AttachmentOwner.Provider value={entry}>
      <NativeNote {...{ client: {}, data: { ...data, entries: [entry, pass] }, path: 'Trip.md', text: savedText('[[Pass.pdf]] x', exact), raw: false, open, unsaved } as object as Parameters<typeof NativeNote>[0]} />
    </AttachmentOwner.Provider></CopyContext.Provider>);
  expect(links()).toEqual(['unsaved']);
  // The older copy of a note knows only names.
  await shown.rerender(<CopyContext.Provider value={{ access: { offline: true }, items: [own, ...kept] } as never}>
    <AttachmentOwner.Provider value={entry}>
      <NativeNote {...{ client: {}, data: { ...data, entries: [entry, map, guide] }, path: 'Trip.md', text: savedText(markdown, own), raw: false, open, unsaved } as object as Parameters<typeof NativeNote>[0]} />
    </AttachmentOwner.Provider></CopyContext.Provider>);
  // A wiki link without a target and a link to an unsaved file both say why they do not open.
  await press('missing');
  await press('3');
  expect(unsaved).toHaveBeenCalledTimes(2);
  expect(open).not.toHaveBeenCalled();
});

test('a link stays marked when its document has the path that the note had', async () => {
  // The note moved and the other document took its path, but the text on screen is the one that was read before.
  const moved = { ...entry, path: 'Moved.md' }, other = { ...entry, id: 'other', path: 'Old.md' };
  const copy = (item: typeof entry) => ({ entry: item, assets: [], partial: false, pending: false });
  const own = { ...copy(moved), entry: { ...moved, wiki: { Other: { path: 'Other.md', id: 'note:other' }, Old: { path: 'Old.md', id: 'note:doc-1' } } } };
  const text = savedText('[[Other]] [[Old]]', { ...own, entry: { ...own.entry, path: 'Old.md' } });
  const open = jest.fn();
  await render(<CopyContext.Provider value={{ access: { offline: false }, items: [own, copy(other)] } as never}>
    <AttachmentOwner.Provider value={moved}>
      <NativeNote {...{ client: {}, data: { ...data, entries: [moved, other] }, path: 'Old.md', text, raw: false, open } as object as Parameters<typeof NativeNote>[0]} />
    </AttachmentOwner.Provider></CopyContext.Provider>);
  // The link to the note itself says nothing.
  expect((note() as unknown as { links: string[] }).links).toEqual(['saved', '']);
  fireEvent(screen.getByTestId('ReaderNoteView'), 'onNoteAction', { nativeEvent: { action: 'link', value: '0' } });
  expect(open).toHaveBeenLastCalledWith({ path: 'Old.md', id: 'note:other' });
});

test.each([401, 403])('after a refusal of the note, HTTP %i for the session or the vault still counts', async status => {
  jest.useFakeTimers();
  try {
    let finish!: (reply: Reply) => void;
    const { client } = mockServer(new Promise<Reply>(resolve => { finish = resolve; }));
    const scope = { base, account: 'r', vault: data.vault.id }, lease = new AbortController().signal;
    mockOffline.mockImplementation(async input => JSON.parse(input).op === 'read' ?
      JSON.stringify({ content: 'Saved text', path: entry.path, checkedAt: 1 }) : 'null');
    const expired = jest.fn(), failed = jest.fn();
    await render(<CopyContext.Provider value={{ access: { client, data, scope, offline: false, lease }, items: [], failed, waiting: jest.fn() } as never}>
      <Reader client={client} data={data} initial={entry} expired={expired} close={jest.fn()} />
    </CopyContext.Provider>);
    await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
    expect(noteText()).toBe('Saved text');
    await act(() => holdAccess(scope, entry, new ReaderError('missing'), lease));
    expect(noteText()).toBe('');
    await act(async () => { finish(response({ error: status === 401 ? 'Authentication required' : 'Not a member of this vault' }, status)); });
    if (status === 401) expect(expired).toHaveBeenCalled();
    else expect(failed).toHaveBeenCalledWith(entry, expect.objectContaining({ confirmed: true }));
  } finally { jest.useRealTimers(); }
});

test('a saved file that the server refuses while it is read is not shown', async () => {
  const file = data.entries[2]!, scope = { base, account: 'r', vault: data.vault.id }, lease = new AbortController().signal;
  let read = (_: string) => {};
  jest.mocked(discard).mockClear();
  mockOffline.mockImplementation(async input => JSON.parse(input).op === 'open' ? new Promise(resolve => { read = resolve; }) : 'null');
  const { client } = mockServer(response({ error: 'Internal error' }, 500));
  await render(<CopyContext.Provider value={{ access: { client, data, scope, offline: false, lease }, items: [], failed: jest.fn(), waiting: jest.fn() } as never}>
    <Reader client={client} data={data} initial={file} expired={jest.fn()} close={jest.fn()} />
  </CopyContext.Provider>);
  await waitFor(() => expect(mockOffline.mock.calls.some(([input]) => JSON.parse(input).op === 'open')).toBe(true));
  await act(() => holdAccess(scope, file, new ReaderError('denied', 1000, false, 'last'), lease));
  await act(async () => { read(JSON.stringify(opened('kept'))); });
  expect(has('ReaderIO')).toBe(false);
  expect(discard).toHaveBeenCalledWith('kept');
});

test('an image that a link opened from the copy of a note closes when the server refuses the note', async () => {
  const photo = { kind: 'file' as const, id: 'photo', path: 'Journée/Photo.png', name: 'Photo.png' };
  const listed = { ...data, entries: [...data.entries, photo] };
  const scope = { base, account: 'r', vault: data.vault.id }, lease = new AbortController().signal;
  mockOffline.mockImplementation(async input => {
    const { op, entry: holder } = JSON.parse(input);
    if (op === 'open' && holder.id === entry.id) return JSON.stringify({ ...opened('kept'), file: photo.id });
    if (op === 'open') throw Object.assign(new Error(), { code: 'MISSING' });
    return op === 'hasAsset' ? 'false' : 'null';
  });
  const { client } = mockServer(response(snapshot), response(page(update('See the [photo](Photo.png) now'))), response({}, 500));
  await render(<CopyContext.Provider value={{ access: { client, data: listed, scope, offline: false, lease }, items: [], failed: jest.fn(), waiting: jest.fn() } as never}>
    <Reader client={client} data={listed} initial={entry} expired={jest.fn()} close={jest.fn()} />
  </CopyContext.Provider>);
  await shown('photo');
  await follow('photo');
  await waitFor(() => expect(view('ReaderIO').props.handle).toBe('kept'));
  await act(() => holdAccess(scope, entry, new ReaderError('missing'), lease));
  expect(has('ReaderIO')).toBe(false);
});

test('a PDF that was edited after it was opened is not saved in its old version', async () => {
  const file = data.entries[2]!, lease = new AbortController().signal;
  mockOffline.mockImplementation(async input => {
    const { op } = JSON.parse(input);
    if (op === 'open') throw Object.assign(new Error(), { code: 'MISSING' });
    return op === 'hasAsset' ? 'false' : 'null';
  });
  const { client } = mockServer(response({ blobs: [{ id: 'pdf', docId: file.id, sha256: 'a'.repeat(64), size: 10 }] }),
    response({ direct: false }), { ...response(new Uint8Array()), handle: 'first' }, response({}, 500));
  const ui = (now: typeof file) => {
    const listed = { ...data, entries: [now] };
    return <CopyContext.Provider value={{ items: [], allowed: true, save: jest.fn(), failed: jest.fn(), waiting: jest.fn(),
      access: { client, data: listed, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease } } as never}>
      <Reader client={client} data={listed} initial={file} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>;
  };
  const root = await render(ui(file));
  await waitFor(() => expect(view('ReaderIO').props.handle).toBe('first'));
  await tapHeader('options');
  expect(choices()).toContain('Save offline');
  await answer('close');
  await root.rerender(ui({ ...file, updatedAt: 5 }));
  await act(async () => {});
  expect(view('ReaderIO').props.handle).toBe('first');
  await tapHeader('options');
  expect(choices()).not.toContain('Save offline');
});

describe('a file that the list of the server does not show', () => {
  const file = { ...data.entries[2]!, path: 'Photo.png', name: 'Photo.png' };
  async function open(initial: typeof file, entries: typeof file[], ...replies: Parameters<typeof mockServer>) {
    const { client, requests } = mockServer(response({ blobs: [] }), ...replies), listed = { ...data, entries };
    const items = [{ entry: file, assets: [{ path: file.path, blob: 'own' }], partial: false, pending: false },
      { entry: { ...entry, path: 'page.html' }, assets: [{ path: file.path, blob: 'old' }], partial: false, pending: false }];
    const access = { client, data: listed, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
    mockOffline.mockImplementation(async input => {
      const { op, ...command } = JSON.parse(input);
      if (op === 'items') return JSON.stringify(items);
      if (op !== 'open') return 'null';
      if (command.entry.id === file.id) return JSON.stringify(opened('own', 'own'));
      throw Object.assign(new Error(), { code: 'MISSING' });
    });
    await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={initial} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await waitFor(() => expect(requests).toHaveLength(1 + replies.length));
    await act(async () => {});
    return mockOffline.mock.calls.map(([input]) => JSON.parse(input)).filter(({ op }) => op === 'revokeAsset').map(({ blob }) => blob as string);
  }
  beforeEach(() => mockOffline.mockClear());

  test('opens from its copy although the server refuses another version', async () => {
    expect(await open(file, [file], response({ direct: false }), response({ error: 'Blob not found' }, 404))).toEqual(['old']);
    expect(view('ReaderIO').props.handle).toBe('own');
  });

  test('never opens the copy of another file with the same path', async () => {
    const other = { ...file, id: 'other' };
    await open(other, [file, other], response({ direct: false }), response({ direct: false }));
    expect(has('ReaderIO')).toBe(false);
  });
});

describe('the copy of a note keeps its own files', () => {
  const before = 'Journée/Photo.png', scope = { base, account: 'r', vault: data.vault.id };
  const text = '![[Photo.png]]\n\n[[Photo.png|by name]]\n\n![x](Photo.png)\n\n[by path](Photo.png) end';
  const wiki = { 'Photo.png': { path: before, id: 'file:same' as const } };

  test.each([
    ['another file took its path', { id: 'different', path: before }, 'original'],
    ['the file moved', { id: 'same', path: 'Moved.png' }, 'newer'],
  ])('without a connection, when %s', async (_, now, linked) => {
    const photo = { kind: 'file' as const, name: 'Photo.png', ...now }, holder = { ...entry, wiki };
    const items = [{ entry: holder, assets: [{ path: before, blob: 'original', file: 'same' }] }, { entry: photo, assets: [{ path: photo.path, blob: 'newer', file: photo.id }] }];
    mockOffline.mockImplementation(async input => {
      const { op, entry: item, path } = JSON.parse(input);
      if (op === 'read') return JSON.stringify(savedText(text, items[0]!));
      if (op === 'open' && item.id === entry.id && path === before) return JSON.stringify({ ...opened('original', 'original'), file: 'same' });
      if (op === 'open' && item.id === photo.id && path === photo.path) return JSON.stringify({ ...opened('newer', 'newer'), file: photo.id });
      throw Object.assign(new Error(), { code: 'MISSING' });
    });
    const { client } = mockServer(), listed = { ...data, entries: [holder, photo] };
    const access = { client, data: listed, scope, offline: true, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={holder} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await shown('by name');
    // The name and the path lead to one image, and both links to one file.
    expect(note().images).toHaveLength(1);
    await tapNote('load', '0');
    await waitFor(() => expect(note().images[0].handle).toBe('original'));
    await follow('by name');
    await waitFor(() => expect(view('ReaderIO').props.handle).toBe(linked));
  });

  // One rule for the images of a saved note: the text names a path, and the image is the file at that path. Each
  // row is what the server lists now. A copy from version 0.0.1 has no ID for its file and no saved names.
  const now = {
    same: [{ id: 'same', path: before }], moved: [{ id: 'same', path: 'Moved.png' }],
    replaced: [{ id: 'different', path: before }], gone: [],
  };
  const cases = (Object.keys(now) as (keyof typeof now)[]).flatMap(state => [true, false].map(withId => [state, withId] as const));
  const both = '![[Photo.png]]\n\n![x](Photo.png)\n\n![y](Other.png) end';
  function fixture(state: keyof typeof now, withId: boolean) {
    const photos = now[state].map(item => ({ kind: 'file' as const, name: 'Photo.png', ...item }));
    const holder = withId ? { ...entry, wiki } : entry;
    const items = [{ entry: holder, assets: [{ path: before, blob: 'original', ...withId && { file: 'same' } }, { path: 'Journée/Other.png', blob: 'other' }] }];
    mockOffline.mockImplementation(async input => {
      const { op, entry: item, path } = JSON.parse(input);
      if (op === 'read') return JSON.stringify(savedText(both, items[0]!));
      if (op === 'items') return '[]';
      if (op === 'hasAsset') return 'false';
      if (op === 'open' && item.id === entry.id && path === before) return JSON.stringify({ ...opened('original', 'original'), ...withId && { file: 'same' } });
      throw Object.assign(new Error(), { code: 'MISSING' });
    });
    return { photos, holder, items, listed: { ...data, entries: [holder, ...photos] } };
  }

  test.each(cases)('without a connection the note shows the image that it was saved with: %s, with ID %s', async (state, withId) => {
    const { holder, items, listed } = fixture(state, withId), { client } = mockServer();
    const access = { client, data: listed, scope, offline: true, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={holder} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await shown('end');
    // The name and the path lead to one image. The other path is another image.
    expect(note().images).toHaveLength(2);
    await tapNote('load', '0');
    await waitFor(() => expect(note().images[0].handle).toBe('original'));
  });

  // Another document has the path now, with a copy of its own. `hidden`: the note has no readable file for the image.
  async function taken(hidden: boolean) {
    const photo = { kind: 'file' as const, name: 'Photo.png', id: 'different', path: before };
    const items = [{ entry, assets: hidden ? [] : [{ path: before, blob: 'original', file: 'same' }] }, { entry: photo, assets: [{ path: before, blob: 'newer', file: photo.id }] }];
    mockOffline.mockImplementation(async input => {
      const { op, entry: item, path } = JSON.parse(input);
      if (op === 'read') return JSON.stringify(savedText('![x](Photo.png) end', { entry, assets: [{ path: before, file: 'same', ...hidden && { pending: true } }] }));
      if (op === 'open' && item.id === entry.id && path === before && !hidden) return JSON.stringify({ ...opened('original', 'original'), file: 'same' });
      if (op === 'open' && item.id === photo.id) return JSON.stringify({ ...opened('newer', 'newer'), file: photo.id });
      throw Object.assign(new Error(), { code: 'MISSING' });
    });
    const { client } = mockServer(), listed = { ...data, entries: [entry, photo] }, onRead = jest.fn(), onTrail = jest.fn(), onThumbnail = jest.fn();
    const access = { client, data: listed, scope, offline: true, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={entry} expired={jest.fn()} close={jest.fn()} onRead={onRead} onTrail={onTrail} onThumbnail={onThumbnail} />
    </CopyContext.Provider>);
    await shown('end');
    await tapNote('load', '0');
    return { photo, onRead, onTrail, onThumbnail };
  }

  test('without a connection the copy of another document does not fill the place of an image that the note lost', async () => {
    await taken(true);
    await waitFor(() => expect(note().images[0].error).toBeTruthy());
    expect(note().images[0].handle).toBeUndefined();
  });

  test('an enlarged image of the note is not taken for the document that has its path now', async () => {
    const { photo, onRead, onTrail, onThumbnail } = await taken(false);
    await waitFor(() => expect(note().images[0].handle).toBe('original'));
    await tapNote('image', '0');
    expect(view('ReaderIO').props.handle).toBe('original');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    // The other document was not read, gets no picture, and is not where the reader opens again.
    expect(onRead.mock.calls.some(([item]) => item.id === photo.id)).toBe(false);
    expect(onThumbnail).not.toHaveBeenCalled();
    expect(onTrail.mock.calls.at(-1)![0].map((item: { entry: Entry }) => item.entry.id)).toEqual([entry.id]);
  });

  test('a file that moved to the path of another image of the note does not take its place', async () => {
    // The note was saved with a file that is no document at one path, and with a document at another. Then the document moved there.
    const old = 'Journée/Old.png', photo = { kind: 'file' as const, name: 'Photo.png', id: 'same', path: before };
    const items = [{ entry, assets: [{ path: before, blob: 'plain' }, { path: old, blob: 'old', file: 'same' }] }];
    mockOffline.mockImplementation(async input => {
      const { op, entry: item, path } = JSON.parse(input);
      if (op === 'read') return JSON.stringify(savedText('![x](Photo.png)\n\n![y](Old.png) end', items[0]!));
      if (op === 'open' && item.id === entry.id && path === before) return JSON.stringify(opened('plain', 'plain'));
      if (op === 'open' && item.id === entry.id && path === old) return JSON.stringify({ ...opened('old', 'old'), file: 'same' });
      throw Object.assign(new Error(), { code: 'MISSING' });
    });
    const { client } = mockServer(), listed = { ...data, entries: [entry, photo] };
    const access = { client, data: listed, scope, offline: true, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={entry} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await shown('end');
    expect(note().images).toHaveLength(2);
    await tapNote('load', '0');
    await tapNote('load', '1');
    await waitFor(() => expect(note().images.map((image: { handle?: string }) => image.handle)).toEqual(['plain', 'old']));
  });

  // The saved image stands in only for the file that it is a version of. A file that is no document has only its path.
  const standIn = { same: [true, false], moved: [false, true], replaced: [false, false], gone: [false, true] };
  test.each(cases)('with a connection the saved image stands in only for its own file: %s, with ID %s', async (state, withId) => {
    const { photos, holder, items, listed } = fixture(state, withId);
    const rows = photos.map(photo => ({ id: 'blob', docId: photo.id, relPath: photo.path, sha256: 'a'.repeat(64), size: 12 }));
    // The text does not come, so the copy is shown. Then the list of files comes, and no file does.
    const { client } = mockServer(response({ error: 'Internal error' }, 500), response({ blobs: rows }), response({ error: 'Internal error' }, 500));
    const access = { client, data: listed, scope, offline: false, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={holder} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await shown('end');
    expect(note().images).toHaveLength(2);
    await tapNote('load', '0');
    if (standIn[state][withId ? 0 : 1]) await waitFor(() => expect(note().images[0].handle).toBe('original'));
    else {
      await waitFor(() => expect(note().images[0].error).toBeTruthy());
      expect(note().images[0].handle).toBeUndefined();
    }
  });

  test('and never shows one of them in place of another file that took its path', async () => {
    const photo = { kind: 'file' as const, id: 'different', name: 'Photo.png', path: before };
    mockOffline.mockImplementation(async input => {
      const { op, entry: item } = JSON.parse(input);
      if (op === 'open' && item.id === entry.id) return JSON.stringify({ ...opened('original', 'original'), file: 'same' });
      throw Object.assign(new Error(), { code: 'MISSING' });
    });
    const { client } = mockServer(response(snapshot), response(page(update('New text\n\n![x](Photo.png)'))), response({ error: 'Internal error' }, 500));
    const listed = { ...data, entries: [entry, photo] }, items = [{ entry, assets: [{ path: before, blob: 'original', file: 'same' }] }];
    const access = { client, data: listed, scope, offline: false, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={entry} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await shown('New text');
    await tapNote('load', '0');
    await waitFor(() => expect(note().images[0].error).toBeTruthy());
    expect(note().images[0].handle).toBeUndefined();
  });

  test('an image that is no document passes the refusal of the whole vault on', async () => {
    mockOffline.mockImplementation(async () => { throw Object.assign(new Error(), { code: 'MISSING' }); });
    const { client } = mockServer(response(snapshot), response(page(update('Text\n\n![x](Photo.png)'))), response({ error: 'Unknown vault' }, 404));
    const failed = jest.fn(), access = { client, data, scope, offline: false, lease: new AbortController().signal };
    await render(<CopyContext.Provider value={{ access, items: [], failed, waiting: jest.fn() } as never}>
      <Reader client={client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>);
    await shown('Text');
    await tapNote('load', '0');
    await waitFor(() => expect(failed).toHaveBeenCalledWith(entry, expect.objectContaining({ kind: 'vault' })));
  });

  test('a saved text that stands in follows the document that it named, not another one at its old path', async () => {
    const target = { ...entry, id: 'target', path: 'Moved.md', name: 'Moved.md' }, other = { ...target, id: 'other', path: 'Before.md', name: 'Before.md' };
    const items = [{ entry: { ...entry, wiki: { Before: { path: 'Before.md', id: 'note:target' } } }, assets: [] }];
    mockOffline.mockImplementation(async input => JSON.parse(input).op === 'read' ?
      JSON.stringify(savedText('See [[Before]]', items[0]!)) : 'null');
    const { client, requests } = mockServer(response({ error: 'Internal error' }, 500), response(snapshot), response(page(update('Target'), target)));
    const listed = { ...data, entries: [entry, target, other] };
    const access = { client, data: listed, scope, offline: false, lease: new AbortController().signal };
    const reader = (items: object[]) => <CopyContext.Provider value={{ access, items, failed: jest.fn(), waiting: jest.fn() } as never}>
      <Reader client={client} data={listed} initial={entry} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>;
    const tree = await render(reader(items));
    await shown('Before');
    expect(note().detail).toBe('Saved copy');
    // The check in the background can store a newer version behind the text on screen.
    await tree.rerender(reader([{ entry: { ...entry, wiki: { Before: { path: 'Before.md', id: 'note:other' } } }, assets: [] }]));
    await follow('Before');
    await waitFor(() => expect(requests.length).toBeGreaterThan(1));
    expect(JSON.parse(requests[1]!.body!).only).toEqual(['target']);
  });
});

test('the refusal of the file at a refresh closes an open PDF and discards it once', async()=>{
  const file=data.entries[2]!, controller=new AbortController();
  const blobs=response({blobs:[{id:'pdf',docId:file.id,sha256:'a'.repeat(64),size:10}]});
  const {client,requests}=mockServer(blobs,response({direct:false}),{...response(new Uint8Array()),handle:'old'},blobs,response({error:'You do not have access to this attachment'},403));
  mockOffline.mockImplementation(async input=>{
    const {op}=JSON.parse(input);return op==='hasAsset'?'false':op==='items'?'[]':'null';
  });
  function Test(){
    const access={client,data,scope:{base,account:'r',vault:data.vault.id},offline:false,lease:controller.signal};
    const copies=useCopies({access,items:[],controller,allowed:true,checking:false,expired:jest.fn(),denied:jest.fn(),doubt:jest.fn(),changed:jest.fn()});
    return <CopyContext.Provider value={copies}><Reader client={client} data={data} initial={file} expired={jest.fn()} close={jest.fn()}/></CopyContext.Provider>;
  }
  await render(<Test/>);
  await screen.findByTestId('ReaderIO');
  jest.mocked(discard).mockClear();
  await tapHeader('options');await choose('Refresh');
  await waitFor(()=>expect(has('ReaderIO')).toBe(false));
  expect(requests[4]!.url).toContain('/blobs/pdf/url');
  expect(jest.mocked(discard).mock.calls).toEqual([['old']]);
  // Closing alone does not show the refusal: the storage must hear of this version.
  const revoked = () => mockOffline.mock.calls.map(([input]) => JSON.parse(input as string)).filter(({ op }) => op === 'revokeAsset');
  await waitFor(() => expect(revoked()).toHaveLength(1));
  expect(revoked()[0]).toMatchObject({ blob: 'pdf' });
});

test('a note says so when one of its images comes from the saved copy', async () => {
  const photo = { kind: 'file' as const, id: 'photo', path: 'Journée/Photo.png', name: 'Photo.png' };
  const listed = { ...data, entries: [entry, photo] };
  const { client } = mockServer(response(snapshot), response(page(update('![photo](Photo.png)'))),
    response({ blobs: [{ id: 'new', docId: photo.id, sha256: 'b'.repeat(64), size: 10 }] }), response({ error: 'Internal error' }, 500));
  mockOffline.mockImplementation(async input => {
    const { op } = JSON.parse(input);
    return op === 'open' ? JSON.stringify(opened('kept')) : op === 'hasAsset' ? 'false' : 'null';
  });
  const access = { client, data: listed, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease: new AbortController().signal };
  const items = [{ entry, assets: [{ path: photo.path, blob: 'old', file: photo.id }] }];
  await render(<CopyContext.Provider value={{ access, items, allowed: true, waiting: jest.fn(), failed: jest.fn() } as never}>
    <Reader client={client} data={listed} initial={entry} expired={jest.fn()} close={jest.fn()} />
  </CopyContext.Provider>);
  await waitFor(() => expect(note().images).toHaveLength(1));
  expect(note().detail).not.toBe('Saved copy');
  await tapNote('load', '0');
  await waitFor(() => expect(note().images[0].handle).toBe('kept'));
  expect(note().detail).toBe('Saved copy');
});
