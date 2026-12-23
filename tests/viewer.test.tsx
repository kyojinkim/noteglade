import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { discard } from '../src/platform/io';
import type { Catalog } from '../src/server/catalog';
import { ReaderError, type Reply } from '../src/server/client';
import { AttachmentOwner, CopyContext, useCopies } from '../src/storage/Copies';
import { NativeNote } from '../src/viewers/NativeNote';
import { Reader } from '../src/viewers/Reader';
import { base, data, entry, mockServer, page, response, snapshot, update } from './fixtures';
import {
  answer, blocks, choices, choose, commands as media, follow, has, header, note, noteText, offline as mockOffline, send, sheet,
  tapHeader, tapNote, view,
} from './native';

jest.mock('../src/platform/io', () => ({ discard: jest.fn(), thumbnail: jest.fn(async () => null) }));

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
  [403, { error: 'No access' }, 1], [404, { error: 'Not here' }, 1], [403, '<html>Sign in</html>', 0], [500, {}, 0],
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
    if (op === 'open' && holder.id === entry.id) return '"with-note"';
    if (op === 'open') throw Object.assign(new Error(), { code: 'MISSING' });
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
      return op === 'open' ? '"kept"' : op === 'hasAsset' ? 'false' : 'null';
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

test.each(['note', 'PDF'])('a saved %s that stands in is replaced when the server gives it again', async kind => {
  jest.useFakeTimers();
  try {
    const file = data.entries[2]!, failure = response({ error: 'Internal error' }, 500);
    mockOffline.mockImplementation(async input => {
      const { op } = JSON.parse(input);
      return op === 'read' ? JSON.stringify({ content: 'Saved text', path: entry.path, checkedAt: 1 }) :
        op === 'open' ? '"kept"' : op === 'hasAsset' ? 'false' : 'null';
    });
    const { client, requests } = kind === 'note' ? mockServer(failure, failure, response(snapshot), response(page(update('New text')))) :
      mockServer(failure, failure, response({ blobs: [{ id: 'pdf', docId: file.id, sha256: 'b'.repeat(64), size: 10 }] }),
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
    mockOffline.mockImplementation(async input => ({ open: '"kept"', hasAsset: 'false' })[JSON.parse(input).op as string] ?? 'null');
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

describe('an enlarged image borrows the file of its note', () => {
  const photo = { kind: 'file' as const, id: 'photo', path: 'Journée/Photo.png', name: 'Photo.png' };
  const listed = { ...data, entries: [...data.entries, photo] };
  const blobs = response({ blobs: [{ id: 'img', docId: photo.id, sha256: 'a'.repeat(64), size: 12 }] });
  const text = response(page(update('![x](Photo.png)')));
  let copy = true;
  async function open(...replies: Parameters<typeof mockServer>) {
    jest.mocked(discard).mockClear();
    mockOffline.mockImplementation(async input => {
      const { op } = JSON.parse(input);
      if (op === 'open' && !copy) throw Object.assign(new Error(), { code: 'MISSING' });
      return op === 'read' ? JSON.stringify({ content: '![x](Photo.png)', path: entry.path, checkedAt: 1 }) :
        op === 'open' ? '"kept"' : op === 'hasAsset' ? 'false' : 'null';
    });
    const { client } = mockServer(...replies), lease = new AbortController().signal, onUnavailable = jest.fn();
    const ui = (data: Catalog) => <CopyContext.Provider value={{ items: [], failed: jest.fn(), waiting: jest.fn(),
      access: { client, data, scope: { base, account: 'r', vault: data.vault.id }, offline: false, lease } } as never}>
      <Reader client={client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} onUnavailable={onUnavailable} />
    </CopyContext.Provider>;
    const root = await render(ui(listed));
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    await pass(5000);
    await tapNote('load', '0');
    await pass(5000);
    await tapNote('image', '0');
    return { onUnavailable, pass, change: (data: Catalog) => root.rerender(ui(data)) };
  }
  beforeEach(() => { copy = true; jest.useFakeTimers(); });
  afterEach(() => jest.useRealTimers());

  test.each(['image', 'note'])('and closes when the server refuses the %s', async kind => {
    let finish = (_: Reply) => {};
    const late = new Promise<Reply>(resolve => { finish = resolve; });
    const { onUnavailable, pass } = await (kind === 'image' ? open(response(snapshot), text, blobs, late) : open(late, blobs, new Promise(() => {})));
    expect(view('ReaderIO').props.handle).toBe('kept');
    finish(response({ error: 'Blob not found' }, 404));
    await pass(0);
    expect(has('ReaderIO')).toBe(false);
    expect(jest.mocked(discard).mock.calls).toEqual([['kept']]);
    expect(onUnavailable).toHaveBeenCalledWith(kind === 'image' ? photo : entry);
    if (kind === 'image') expect(note().images[0]).toMatchObject({ error: expect.any(String) });
    else expect(note().error).toBeTruthy();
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
    expect(note().images[0].error).toBeTruthy();
    expect(view('ReaderIO').props.handle).toBe('fresh');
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
  [403, 'Sign in to gateway', false],
] as const)('a standalone Markdown attachment handles HTTP %i (%s) without deleting its parent', async (status, error, revoke) => {
  const scope = { base, account: 'viewer', vault: data.vault.id };
  const image = { id: 'img', relPath: 'attachments/test.png', docId: null, sha256: 'a'.repeat(64), size: 12 };
  const text = 'Still readable\n\n![Phöto](../attachments/test.png)';
  const s = mockServer(response(snapshot), response(page(update(text))), response({ blobs: [image] }), response({ error }, status));
  const commands: { op: string; blob?: string }[] = [];
  mockOffline.mockImplementation(async input => {
    const command = JSON.parse(input);
    commands.push(command);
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
  await waitFor(() => expect(note().images[0].error).toBe('You no longer have access to this item.'));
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
  expect(noteText()).toBe('');
  expect(note()).toMatchObject({ detail, info });
});

test('without a connection a note draws the ![[image]] saved with it', async () => {
  const items = [{ entry, assets: [{ path: 'Kept/Photo.png' }] }, { entry: { ...entry, id: 'other' }, assets: [{ path: 'Else/Photo.png' }] }];
  const copies = (offline: boolean) => ({ access: { offline }, items }) as never;
  const props = { client: {}, data: { ...data, entries: [] }, path: entry.path, content: '![[Photo.png]]', raw: false } as never;
  const page = (offline: boolean) => <CopyContext.Provider value={copies(offline)}>
    <AttachmentOwner.Provider value={entry}><NativeNote {...props as object as Parameters<typeof NativeNote>[0]} /></AttachmentOwner.Provider>
  </CopyContext.Provider>;
  const shown = await render(page(true));
  expect(blocks()).toMatchObject([{ kind: 'image', target: 0 }]);
  expect(note().images).toHaveLength(1);
  // With a connection the list of files decides, and this one has no such file.
  await shown.rerender(page(false));
  expect(blocks().some(block => block.kind === 'image')).toBe(false);
});

test('a link to an image that is saved with its note opens the saved image', async () => {
  const path = 'Journée/Photo.png';
  const text = '![x](Photo.png)\n\nSee the [full photo](Photo.png) now';
  // Only the note holds the image. It has no copy of its own.
  mockOffline.mockImplementation(async input => {
    const cmd = JSON.parse(input);
    if (cmd.entry.id !== entry.id) throw Object.assign(new Error(), { code: 'MISSING' });
    return JSON.stringify(cmd.op === 'read' ? { content: text, path: entry.path, checkedAt: 1 } : 'saved-image');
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

test('a link says whether its document is on this phone', async () => {
  const file = (id: string, path: string) => ({ ...entry, id, path, name: path, title: undefined, kind: 'file' as const });
  const [pass, map, guide, menu] = [file('pass', 'Pass.pdf'), file('map', 'Map.pdf'), file('guide', 'Guide.pdf'), file('menu', 'Menu.pdf')];
  const copy = (item: object, more = {}) => ({ entry: item, assets: [], partial: false, pending: false, ...more });
  const kept = [copy(map), copy(guide, { partial: true }), copy(menu, { pending: true })];
  const content = '[[Pass.pdf]] [[Map.pdf]] [[Guide.pdf]] [[Menu.pdf]] [[Shown.png]] [[Nowhere]]';
  const open = jest.fn(), unsaved = jest.fn();
  const page = (offline: boolean, items: object[], entries: object[]) =>
    <CopyContext.Provider value={{ access: { offline }, items } as never}><AttachmentOwner.Provider value={entry}>
      <NativeNote {...{ client: {}, data: { ...data, entries }, path: 'Trip.md', content, raw: false, open, unsaved } as object as Parameters<typeof NativeNote>[0]} />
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
  // With a connection an unsaved document still opens.
  await press('0');
  expect(open).toHaveBeenLastCalledWith('Pass.pdf');

  // Offline the list of files holds only the copies.
  const markdown = content + ' [Pass](Pass.pdf)';
  await shown.rerender(<CopyContext.Provider value={{ access: { offline: true }, items: [own, ...kept] } as never}>
    <AttachmentOwner.Provider value={entry}>
      <NativeNote {...{ client: {}, data: { ...data, entries: [entry, map, guide] }, path: 'Trip.md', content: markdown, raw: false, open, unsaved } as object as Parameters<typeof NativeNote>[0]} />
    </AttachmentOwner.Provider></CopyContext.Provider>);
  expect(links()).toEqual(['saved', 'partial', 'unsaved']);
  await press('0');
  expect(open).toHaveBeenLastCalledWith('Map.pdf');
  open.mockClear();
  // A wiki link without a target and a link to an unsaved file both say why they do not open.
  await press('missing');
  await press('2');
  expect(unsaved).toHaveBeenCalledTimes(2);
  expect(open).not.toHaveBeenCalled();
});
