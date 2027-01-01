import { Platform } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { Viewer } from '../src/dashboard/Viewer';
import { Reader } from '../src/viewers/Reader';
import { ReaderHeader } from '../src/screens/ReaderHeader';
import { Saved } from '../src/screens/Saved';
import { content, data, entry, mockServer, page, response, snapshot, update } from './fixtures';

jest.mock('../src/platform/io', () => ({ discard: jest.fn() }));
jest.mock('../src/storage/library', () => ({ searchSaved: jest.fn() }));
jest.mock('../src/dashboard/Surface', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Surface: (props: object) => <View testID="dashboard" {...props} /> };
});

test('the native header routes Home and document controls to the current screen', async () => {
  const home = { mode: 'home', title: 'Overview', detail: 'Personal', options: jest.fn(), full: jest.fn() } as const;
  const view = await render(<ReaderHeader {...home} />);
  const header = () => screen.getByTestId('ReaderHeaderView');
  const press = (action: string) => fireEvent(header(), 'onHeaderAction', { nativeEvent: { action } });
  expect(header().props.heading).toEqual({ mode: 'home', title: home.title, detail: home.detail });
  expect(header().props.noteAccess).toBe(false);
  await view.rerender(<ReaderHeader {...home} noteAccess />);
  expect(header().props.noteAccess).toBe(true);
  for (const action of ['options', 'full'] as const) {
    await press(action);
    expect(home[action]).toHaveBeenCalledTimes(1);
  }
  const back = jest.fn();
  await view.rerender(<ReaderHeader mode="document" title="Dashboard" detail="Work" noteAccess back={back} />);
  expect(header().props.noteAccess).toBe(true);
  await view.rerender(<ReaderHeader mode="document" title="Note" detail="Archive" back={back} />);
  expect(header().props.noteAccess).toBe(false);
  await press('back');
  expect(home.options).toHaveBeenCalledTimes(1);
  expect(back).toHaveBeenCalledTimes(1);
});

test('Home reserves the entire top bar for HTML and removes it in full screen without restarting the dashboard', async () => {
  const html = { ...entry, name: 'Plan.html', path: 'Plan.html' };
  const server = mockServer(response(snapshot), response(page(update('<button>Filter</button>'), html)));
  const home = { fullScreen: jest.fn(), bottomInset: 82 };
  await render(<SafeAreaInsetsContext.Provider value={{ top: 62, bottom: 34, left: 0, right: 0 }}>
    <Reader data={{ ...data, entries: [html] }} initial={html} client={server.client} home={home}
      expired={jest.fn()} close={jest.fn()} />
  </SafeAreaInsetsContext.Provider>);
  const surface = await screen.findByTestId('dashboard');
  const viewport = () => screen.getByTestId('ReaderViewportView');
  const header = () => screen.getByTestId('ReaderHeaderView');
  expect(header().props.statusInset).toBe(62);
  expect(viewport().props.headerInset).toBe(header().props.style.height);
  expect(viewport().props.headerInset).toBeGreaterThanOrEqual(120);
  await fireEvent(header(), 'onHeaderAction', { nativeEvent: { action: 'full' } });
  expect(screen.getByTestId('dashboard')).toBe(surface);
  expect(viewport().props.headerInset).toBe(0);
  await fireEvent(screen.getByTestId('ReaderScreenView'), 'onScreenAction', { nativeEvent: { action: 'done', value: '' } });
  expect(screen.getByTestId('dashboard')).toBe(surface);
  expect(viewport().props.headerInset).toBe(header().props.style.height);
  expect(server.requests).toHaveLength(2);
});

test('on Android the end of a note stays clear of the system buttons and of the exit button', async () => {
  const original = Platform.OS;
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    const shown = async (home?: { fullScreen: () => void; bottomInset: number }) => {
      const other = { ...entry, id: 'doc-2', path: 'Other.md', name: 'Other.md' };
      const server = mockServer(response(snapshot), response(page(update('[[Other]]'))), response(snapshot), response(page(update('Linked text'))));
      await render(<SafeAreaInsetsContext.Provider value={{ top: 30, bottom: 48, left: 0, right: 0 }}>
        <Reader data={{ ...data, entries: [entry, other] }} initial={entry} client={server.client} expired={jest.fn()} close={jest.fn()} home={home} />
      </SafeAreaInsetsContext.Provider>);
    };
    const bottom = () => JSON.parse(screen.getAllByTestId('ReaderScreenView')[0]!.props.page).bottom;
    await shown();
    expect(bottom()).toBe(48);
    await fireEvent(screen.getAllByTestId('ReaderScreenView')[0]!, 'onScreenAction', { nativeEvent: { action: 'full', value: '' } });
    expect(bottom()).toBe(50);
    await screen.unmount();
    // The tab bar is below Home, not over it.
    await shown({ fullScreen: jest.fn(), bottomInset: 80 });
    expect(bottom()).toBe(0);
    // It stays there below a note that a link opened.
    const note = () => screen.getByTestId('ReaderScreenView').props;
    await waitFor(() => expect(JSON.parse(note().page).loading).toBe(false));
    await fireEvent(screen.getByTestId('ReaderScreenView'), 'onScreenAction', { nativeEvent: { action: 'link', value: '0' } });
    await waitFor(() => expect(JSON.parse(note().page)).toMatchObject({ title: 'Other', home: false }));
    expect(bottom()).toBe(0);
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

test('a pushed note uses the same top edge as Home and keeps Back', async () => {
  const server = mockServer(response(snapshot), response(page(update('Note text'))));
  const close = jest.fn();
  await render(<SafeAreaInsetsContext.Provider value={{ top: 62, bottom: 34, left: 0, right: 0 }}>
    <Reader data={data} initial={entry} client={server.client} expired={jest.fn()} close={close} />
  </SafeAreaInsetsContext.Provider>);
  const note = () => screen.getByTestId('ReaderNoteView');
  await waitFor(() => expect(JSON.parse(note().props.page).loading).toBe(false));
  expect(JSON.parse(note().props.blocks)).toEqual([{ kind: 'text', runs: [{ text: 'Note text' }] }]);
  expect(JSON.parse(note().props.page)).toMatchObject({ home: false, full: false, title: 'Réunion' });
  expect(note().props.style).toContainEqual({ marginTop: -62 });
  await fireEvent(note(), 'onNoteAction', { nativeEvent: { action: 'back', value: '' } });
  expect(close).toHaveBeenCalledTimes(1);
});

test('the native Saved list excludes pending entries and rejects actions after access changes', async () => {
  const item = { entry, assets: [], checkedAt: 42, partial: false, pending: false, bytes: 21 };
  const props = {
    vault: data.vault.name, offline: true, allowed: true,
    retry: jest.fn(), open: jest.fn(), manage: jest.fn(), back: jest.fn(),
    settings: jest.fn(), browse: jest.fn(), busy: false, full: false,
  };
  const view = await render(<Saved {...props} items={[item]} />);
  const list = () => screen.getByTestId('SavedListView');
  const page = () => JSON.parse(list().props.page);
  const value = page().rows[0].id;
  const press = (action: string) => fireEvent(list(), 'onSavedAction', { nativeEvent: { action, value } });
  expect(page().summary).toBe('1 item · 21 B');
  expect(page()).not.toHaveProperty('searchLabel');
  await press('open');
  expect(props.open).toHaveBeenCalledWith(entry);
  await view.rerender(<Saved {...props} items={[{ ...item, pending: true }]} />);
  expect(page()).toMatchObject({ hidden: 1, total: 0, rows: [] });
  expect(list().props.page).not.toContain(entry.name);
  await press('open');
  await press('manage');
  expect(props.open).toHaveBeenCalledTimes(1);
  expect(props.manage).not.toHaveBeenCalled();
});

test.each<[string, string]>([
  ['allow', 'Note access on'],
  ['deny', 'Note access declined.'],
  ['dismiss', 'Closed without allowing access.'],
  ['unexpected', 'Couldn’t confirm your choice.'],
])('the native dashboard handles a single %s decision', async (decision, notice) => {
  const html = { ...entry, id: 'page', name: 'Plan.html', path: 'Plan.html' };
  const listing = response({ notes: [entry, html].map(item => ({ id: item.id, rel_path: item.path })) });
  const { client, requests } = mockServer(listing, response(snapshot), response(page()), listing);
  const note = { content: '<p>Plan</p>', path: html.path, checkedAt: 42 };
  let result!: Promise<string>;
  await render(<Viewer client={client} data={{ ...data, entries: [entry, html] }} entry={html} note={note}
    fit full={false} offline={false} open={jest.fn()} reopen={jest.fn()} expired={jest.fn()} loadAsset={jest.fn()} />);
  await act(() => {
    result = screen.getByTestId('dashboard').props.onRequest('notes.read', entry.path)
      .catch((e: Error) => e.message);
  });
  const prompt = screen.getByTestId('ReaderConsentView');
  expect(prompt.props).toMatchObject({ document: html.name, vault: data.vault.name });
  expect(requests).toHaveLength(0);
  const reply = prompt.props.onDecision;
  await fireEvent(prompt, 'onDecision', { nativeEvent: { decision } });
  await act(() => { reply({ nativeEvent: { decision: decision === 'allow' ? 'dismiss' : 'allow' } }); });
  await act(async () => { await result; });
  expect(screen.getByText(notice)).toBeTruthy();
  if (decision === 'allow') {
    expect(await result).toEqual(content);
    expect(screen.queryByLabelText('Reopen')).toBeNull();
  } else {
    expect(screen.getByLabelText('Reopen')).toBeTruthy();
    expect(requests).toHaveLength(0);
    expect(await result).toContain('denied');
  }
});
