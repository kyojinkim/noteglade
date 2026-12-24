import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, Platform } from 'react-native';
import { Viewer } from '../src/dashboard/Viewer';
import { ReaderError } from '../src/server/client';
import { holdAccess } from '../src/storage/access';
import { CopyContext } from '../src/storage/Copies';
import type { PageFiles } from '../src/storage/downloads';
import { base, data, entry, mockServer, page, response, snapshot, update } from './fixtures';
import { consent, decide, offline } from './native';

const mockMount = jest.fn();
jest.mock('../src/dashboard/Surface', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Surface: (props: object) => {
    React.useEffect(() => { mockMount(); }, []);
    return <View testID="interactive" {...props} />;
  } };
});

const html = { ...entry, id: 'plan', name: 'Plan.html', path: 'Design/Plan.html' };
const note = { content: '<script>1</script>', path: html.path, checkedAt: 42 };
function props() {
  const { client, requests } = mockServer(response({ notes: [html, entry].map(e => ({ id: e.id, rel_path: e.path })) }));
  return { client, requests, entry: html, note, fit: true, offline: false, full: false, data: { ...data, entries: [entry, html] },
    open: jest.fn(), reopen: jest.fn(), expired: jest.fn(), loadAsset: jest.fn(), onNoteAccessChange: jest.fn() };
}
beforeEach(() => { offline.mockResolvedValue('null'); });
const surface = () => screen.getByTestId('interactive').props;
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('the non-interactive approval notice lasts two seconds without changing access or the page', async () => {
  jest.useFakeTimers();
  const p = props();
  await render(<Viewer {...p} bottomInset={84} />);
  let pending!: Promise<unknown>;
  await act(() => { pending = surface().onRequest('app.open', { path: entry.path }); });
  await decide('allow');
  await expect(pending).resolves.toBeNull();
  const notice = screen.getByText('Note access on').parent!;
  expect(notice.props.pointerEvents).toBe('none');
  expect(notice).toHaveStyle({ position: 'absolute' });
  await act(() => { jest.advanceTimersByTime(1999); });
  expect(screen.getByText('Note access on')).toBeTruthy();
  await act(() => { jest.advanceTimersByTime(1); });
  expect(screen.queryByText('Note access on')).toBeNull();
  expect(p.onNoteAccessChange).toHaveBeenLastCalledWith({ turnOff: expect.any(Function) });
  expect(mockMount).toHaveBeenCalledTimes(1);
});

test('full screen, sizing and consent preserve the interactive page, revocation destroys its contents', async () => {
  const p = props();
  const view = await render(<Viewer {...p} />);
  expect(surface().html).toBe(note.content);
  expect(surface().fit).toBe(true);
  await view.rerender(<Viewer {...p} fit={false} />);
  expect(surface().fit).toBe(false);
  await view.rerender(<Viewer {...p} fit={false} full />);
  expect(surface().fit).toBe(false);
  let pending!: Promise<unknown>;
  const request = surface().onRequest;
  await act(() => { pending = request('app.open', { path: entry.path }); });
  expect(p.requests).toHaveLength(0);
  await decide('allow');
  await expect(pending).resolves.toBeNull();
  expect(p.open).toHaveBeenCalledWith(entry.path);
  await view.rerender(<Viewer {...p} />);
  expect(mockMount).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Note access on')).toBeTruthy();
  const prompt = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const turnOff = () => p.onNoteAccessChange.mock.lastCall?.[0]?.turnOff();
  turnOff();
  const actions = () => prompt.mock.lastCall?.[2];
  expect(actions()?.map(item => item.style)).toEqual(['cancel', 'destructive']);
  await act(() => { actions()?.[0]?.onPress?.(); });
  expect(screen.getByText('Note access on')).toBeTruthy();
  expect(mockMount).toHaveBeenCalledTimes(1);
  await expect(request('vault.info')).resolves.toMatchObject({ name: data.vault.name });
  turnOff();
  await act(() => { actions()?.[1]?.onPress?.(); });
  expect(mockMount).toHaveBeenCalledTimes(2);
  expect(p.onNoteAccessChange).toHaveBeenLastCalledWith(undefined);
  expect(screen.getByText('Note access turned off.')).toBeTruthy();
  expect(screen.queryByText('Note access on')).toBeNull();
  await expect(request('vault.info')).rejects.toThrow('closed');
  await expect(surface().onRequest('notes.read', entry.path)).rejects.toThrow('denied');
  expect(consent()).toBe(false);
});

test('denial, switching offline and source fallback never run a live read', async () => {
  const p = props();
  const view = await render(<Viewer {...p} />);
  let pending!: Promise<unknown>;
  await act(() => { pending = surface().onRequest('notes.read', entry.path).catch((e: Error) => e.message); });
  await decide('deny');
  expect(await pending).toContain('denied');
  expect(screen.getByText('Note access declined.')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Reopen'));
  expect(p.reopen).toHaveBeenCalledTimes(1);
  expect(p.requests).toHaveLength(0);
  const request = surface().onRequest;
  await view.rerender(<Viewer {...p} offline />);
  await expect(request('vault.info')).rejects.toThrow('closed');
  await act(async () => { await expect(surface().onRequest('notes.read', entry.path)).rejects.toThrow('Unsupported'); });
  expect(screen.getByText(/needs a connection/)).toBeTruthy();
  await act(() => surface().onError('private diagnostic'));
  expect(screen.queryByTestId('interactive')).toBeNull();
  expect(screen.queryByText('private diagnostic')).toBeNull();
  expect(screen.getByText('HTML source preview')).toBeTruthy();
  expect(screen.getByText(note.content)).toBeTruthy();
  expect(p.requests).toHaveLength(0);
});

test('a new page version drops old replies even if its path and timestamp match', async () => {
  const p = props();
  const view = await render(<Viewer {...p} />);
  const request = surface().onRequest;
  let pending!: Promise<unknown>;
  await act(() => { pending = request('notes.read', entry.path).catch((e: Error) => e.message); });
  await view.rerender(<Viewer {...p} note={{ ...note, content: '<b>New</b>' }} />);
  expect(await pending).toContain('closed');
  expect(consent()).toBe(false);
  expect(surface().html).toBe('<b>New</b>');
  expect(p.requests).toHaveLength(0);
});

test('a newer version in the list leaves the page and its state until the new body is here', async () => {
  const p = props();
  const view = await render(<Viewer {...p} entry={{ ...html, updatedAt: 1 }} />);
  await act(() => surface().onRequest('state.set', { key: 'filter', value: 'open' }));
  const newer = { ...html, updatedAt: 2 };
  await view.rerender(<Viewer {...p} entry={newer} data={{ ...p.data, entries: [entry, newer] }} />);
  expect(mockMount).toHaveBeenCalledTimes(1);
  expect(await surface().onRequest('state.get', { key: 'filter' })).toBe('open');
  await view.rerender(<Viewer {...p} entry={newer} data={{ ...p.data, entries: [entry, newer] }} note={{ ...note, checkedAt: 43 }} />);
  expect(mockMount).toHaveBeenCalledTimes(2);
  expect(await surface().onRequest('state.get', { key: 'filter' })).toBeNull();
});

test('the page of an older version pauses when it asks for notes, until the body of the newer one is here', async () => {
  const at = (day: number) => `2026-01-0${day}T00:00:00Z`;
  const [old, newer] = [1, 2].map(day => ({ ...html, updatedAt: Date.parse(at(day)) })) as [typeof html, typeof html];
  const rows = response({ notes: [html, entry].map(e => ({ id: e.id, rel_path: e.path, updated_at: at(2) })) });
  const p = { ...props(), ...mockServer(rows, rows, rows) }, listed = { ...p.data, entries: [entry, newer] };
  const more = { ...listed, entries: [...listed.entries, { ...entry, id: 'more', path: 'More.md' }] };
  const view = await render(<Viewer {...p} entry={old} data={{ ...p.data, entries: [entry, old] }} />);
  // Another catalog also keeps the version of the body.
  await view.rerender(<Viewer {...p} entry={newer} data={listed} />);
  await view.rerender(<Viewer {...p} entry={newer} data={more} />);
  let asked!: Promise<unknown>;
  await act(() => { asked = surface().onRequest('notes.read', entry.path).catch((e: Error) => e.message); });
  await decide('allow');
  await act(async () => { await asked; });
  expect(screen.getByText('Access or the page has changed. Refresh to check again.')).toBeTruthy();
  await view.rerender(<Viewer {...p} entry={newer} data={more} note={{ ...note, checkedAt: 43 }} />);
  expect(screen.queryByText('Dashboard paused')).toBeNull();
  expect(screen.getByTestId('interactive')).toBeTruthy();
});

test('a newer catalog reloads the page only when items were added, moved or removed', async () => {
  const p = props();
  const view = await render(<Viewer {...p} />);
  const [a, b] = p.data.entries as [typeof entry, typeof entry];
  await view.rerender(<Viewer {...p} data={{ ...p.data, entries: [b, { ...a, updatedAt: 9 }] }} />);
  expect(mockMount).toHaveBeenCalledTimes(1);
  await view.rerender(<Viewer {...p} data={{ ...p.data, entries: [b, { ...a, path: 'Moved.md' }] }} />);
  expect(mockMount).toHaveBeenCalledTimes(2);
  await view.rerender(<Viewer {...p} data={{ ...p.data, entries: [b] }} />);
  expect(mockMount).toHaveBeenCalledTimes(3);
});

test('a page tells that some of its files are saved copies until the server gives the same ones', async () => {
  const p = props();
  let page!: PageFiles;
  p.loadAsset.mockImplementation(async (path, signal, files) => {
    page = files;
    page.saved(path);
    return { mime: 'text/css', base64: 'AA==' };
  });
  await render(<Viewer {...p} />);
  const text = 'Some page files are saved copies and may be old.', { signal } = new AbortController();
  await act(async () => { await surface().onAsset('a.css', signal); await surface().onAsset('b.css', signal); });
  await fireEvent.press(screen.getByText('Refresh'));
  expect(p.reopen).toHaveBeenCalledTimes(1);
  await act(() => page.confirmed('a.css'));
  expect(screen.getByText(text)).toBeTruthy();
  await act(() => page.confirmed('b.css'));
  expect(screen.queryByText(text)).toBeNull();
  expect(mockMount).toHaveBeenCalledTimes(1);
});

test('a page that misses one file still tells that another one is a saved copy', async () => {
  const p = props(), { signal } = new AbortController();
  p.loadAsset.mockImplementation(async (path, _, files: PageFiles) => {
    if (path === 'lost.css') throw new ReaderError('network');
    files.saved(path);
    return { mime: 'text/css', base64: 'AA==' };
  });
  await render(<Viewer {...p} />);
  await act(async () => {
    await surface().onAsset('a.css', signal);
    await surface().onAsset('lost.css', signal).catch(() => {});
  });
  expect(screen.getByText('Some page files are unavailable. Some page files are saved copies and may be old.')).toBeTruthy();
  await fireEvent.press(screen.getByText('Refresh'));
  expect(p.reopen).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByLabelText('Dismiss notice'));
  expect(screen.queryByText(/Some page files/)).toBeNull();
});

test.each([
  ['its version', new ReaderError('denied', 1000, false, 'last'), true], ['a newer version', new ReaderError('denied', 1000, false, 'next'), false],
  ['the path', new ReaderError('missing'), true], ['no answer', new ReaderError('network'), false],
])(
  'a page with a saved file closes only when the server refuses that file (%s)', async (_, reason, closed) => {
    const p = { ...props(), onAccessError: jest.fn() };
    let page!: PageFiles;
    p.loadAsset.mockImplementation(async (path, signal, files) => {
      page = files;
      page.given(['blob:last', 'file:photo']);
      page.saved(path);
      return { mime: 'text/css', base64: 'AA==' };
    });
    await render(<Viewer {...p} />);
    await act(async () => { await surface().onAsset('a.css', new AbortController().signal); });
    await act(() => page.failed(reason));
    expect(!!screen.queryByText('Dashboard paused')).toBe(closed);
    expect(!!screen.queryByTestId('interactive')).toBe(!closed);
    expect(p.onAccessError).toHaveBeenCalledTimes(reason.revokedBlob ? 1 : 0);
  });

test('a page closes when another request finds one of its files refused, also a file that came from the server', async () => {
  const p = props(), scope = { base, account: 'r', vault: data.vault.id }, lease = new AbortController().signal;
  p.loadAsset.mockImplementation(async (_path, _signal, files: PageFiles) => {
    files.given(['blob:live']);
    return { mime: 'text/css', base64: 'AA==' };
  });
  await render(<CopyContext.Provider value={{ access: { client: p.client, data: p.data, scope, offline: false, lease }, items: [] } as never}>
    <Viewer {...p} /></CopyContext.Provider>);
  await act(async () => { await surface().onAsset('a.css', new AbortController().signal); });
  expect(screen.queryByText('Some page files are saved copies and may be old.')).toBeNull();
  await act(() => holdAccess(scope, html, new ReaderError('denied', 1000, false, 'other'), lease));
  expect(screen.queryByTestId('interactive')).toBeTruthy();
  await act(() => holdAccess(scope, html, new ReaderError('denied', 1000, false, 'live'), lease));
  expect(screen.queryByTestId('interactive')).toBeNull();
});

test('a page closes when another request finds a note refused that it has read', async () => {
  const p = props(), scope = { base, account: 'r', vault: data.vault.id }, lease = new AbortController().signal;
  const listed = () => response({ notes: [html, entry].map(e => ({ id: e.id, rel_path: e.path })) });
  const { client } = mockServer(listed(), response(snapshot), response(page(update('Private text'))), listed());
  await render(<CopyContext.Provider value={{ access: { client, data: p.data, scope, offline: false, lease }, items: [] } as never}>
    <Viewer {...p} client={client} /></CopyContext.Provider>);
  let read!: Promise<unknown>;
  await act(() => { read = surface().onRequest('notes.read', { path: entry.path }); });
  await decide('allow');
  await act(async () => { expect(await read).toBe('Private text'); });
  await act(() => holdAccess(scope, data.entries[1]!, new ReaderError('missing'), lease));
  expect(screen.queryByTestId('interactive')).toBeTruthy();
  await act(() => holdAccess(scope, entry, new ReaderError('missing'), lease));
  expect(screen.queryByTestId('interactive')).toBeNull();
});

test.each(['ios', 'android'])('offline dashboard notices use the %s device name', async os => {
  const original = Platform.OS;
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    const p = props();
    const missing = new Error('Missing asset');
    p.loadAsset.mockRejectedValue(missing);
    await render(<Viewer {...p} offline />);
    await act(async () => {
      await expect(surface().onAsset('photo.png', new AbortController().signal)).rejects.toBe(missing);
    });
    expect(screen.getByText(os === 'ios' ? 'Some files aren’t saved on this iPhone.' :
      'Some files aren’t saved on this phone.')).toBeTruthy();
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});
