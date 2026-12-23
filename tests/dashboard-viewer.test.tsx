import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, Platform } from 'react-native';
import { Viewer } from '../src/dashboard/Viewer';
import { ReaderError } from '../src/server/client';
import type { PageFiles } from '../src/storage/downloads';
import { data, entry, mockServer, response } from './fixtures';
import { consent, decide } from './native';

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
    page.old(path, true);
    return { mime: 'text/css', base64: 'AA==' };
  });
  await render(<Viewer {...p} />);
  const text = 'Some page files are saved copies and may be old.', { signal } = new AbortController();
  await act(async () => { await surface().onAsset('a.css', signal); await surface().onAsset('b.css', signal); });
  await fireEvent.press(screen.getByText('Refresh'));
  expect(p.reopen).toHaveBeenCalledTimes(1);
  await act(() => page.old('a.css', false));
  expect(screen.getByText(text)).toBeTruthy();
  await act(() => page.old('b.css', false));
  expect(screen.queryByText(text)).toBeNull();
  expect(mockMount).toHaveBeenCalledTimes(1);
});

test.each([[new ReaderError('denied', 1000, false, 'blob'), true], [new ReaderError('missing'), true], [new ReaderError('network'), false]])(
  'a page with a saved file closes only when the server refuses that file (%s)', async (reason, closed) => {
    const p = { ...props(), onAccessError: jest.fn() };
    let page!: PageFiles;
    p.loadAsset.mockImplementation(async (path, signal, files) => {
      page = files;
      page.old(path, true);
      return { mime: 'text/css', base64: 'AA==' };
    });
    await render(<Viewer {...p} />);
    await act(async () => { await surface().onAsset('a.css', new AbortController().signal); });
    await act(() => page.failed(reason));
    expect(!!screen.queryByText('Dashboard paused')).toBe(closed);
    expect(!!screen.queryByTestId('interactive')).toBe(!closed);
    expect(p.onAccessError).toHaveBeenCalledTimes(reason.revokedBlob ? 1 : 0);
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
