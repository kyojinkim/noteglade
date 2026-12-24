import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { BackHandler, Platform, Text } from 'react-native';
import { VaultTabs, type Destination } from '../src/screens/VaultTabs';
import type { Catalog } from '../src/server/catalog';
import { searchSaved } from '../src/storage/library';
import { base, data, entry, mockServer, response } from './fixtures';

jest.mock('../src/storage/library', () => ({ searchSaved: jest.fn() }));

const open = jest.fn();
const server = mockServer();
const scope = { base, account: 'synthetic', vault: data.vault.id };
const downloaded = [{ entry, checkedAt: 42, partial: false, pending: false, bytes: 22, assets: [] }];
const library = {
  client: server.client, open, recent: [], previews: new Map(), local: scope,
  reload: jest.fn(), expired: jest.fn(),
};

function App({ catalog = data, visible = true, reading = false, remote, items = downloaded, recent = [], previews = library.previews }: {
  previews?: ReadonlyMap<string, string>;
  reading?: boolean;
  items?: typeof downloaded;
  recent?: Catalog['entries'];
  catalog?: Catalog; visible?: boolean; remote?: ReturnType<typeof mockServer>;
}) {
  const [tab, select] = useState<Destination>('browse');
  const [reset, setReset] = useState(0);
  const source = remote ? { ...library, local: undefined, client: remote.client } : library;
  return <VaultTabs library={{ ...source, data: catalog, recent, previews }} selected={tab} active={visible && !reading} visible={visible}
    select={(next, reselect) => {
      if (reselect && next === 'browse') setReset(n => n + 1);
      select(next);
    }} visited={{ browse: reset, gallery: 0 }} fullScreen={false}
    downloads={{ scope, items }} home={<Text>Reader</Text>} settings={<Text>Settings</Text>} />;
}

const host = () => screen.getByTestId('VaultTabsView', { includeHiddenElements: true });
const page = (prop = 'browse') => JSON.parse(host().props[prop]);
const send = async (tab: Destination, action: string, value = '') =>
  fireEvent(host(), 'onVaultAction', { nativeEvent: { tab, action, value } });

beforeEach(() => jest.clearAllMocks());

test('the single search tab defaults to the open folder, then to the whole vault from Home or Gallery', async () => {
  const catalog = { ...data, entries: [...data.entries,
    { ...entry, id: 'nested', path: 'Journée/Sous/Réunion.md' },
    { ...entry, id: 'similar', path: 'Journées/Réunion.md' }] };
  const remote = mockServer(response({ results: [] }));
  await render(<App remote={remote} catalog={catalog} />);
  await send('browse', 'folder', 'Journée');
  await send('search', 'select');
  expect(page('results')).toMatchObject({ searchScope: 'folder', scopeFolder: 'Journée', prompt: 'Search Journée' });
  await send('search', 'query', 'Réunion');
  await waitFor(() => expect(page('results').count).toBe(2));
  expect(host().props.results).toContain('note:nested');
  expect(host().props.results).not.toContain('note:similar');
  await send('search', 'scope', 'vault');
  expect(page('results')).toMatchObject({ term: 'Réunion', count: 4 });
  await send('search', 'scope', 'folder');
  expect(page('results').count).toBe(2);
  await waitFor(() => expect(page('results').rows.at(-1).kind).not.toBe('notice'));
  expect(remote.requests).toHaveLength(1);
  for (const tab of ['gallery', 'home'] as const) {
    await send(tab, 'select');
    await send('search', 'select');
    expect(page('results')).toMatchObject({ searchScope: 'vault', term: '', prompt: 'Search this vault' });
  }
  expect(page().folder).toBe('Journée');
});

test('Saved search stays local online, follows pin changes and cannot reuse vault results', async () => {
  const remote = mockServer(response({ results: [] }));
  jest.mocked(searchSaved).mockResolvedValue(data.entries);
  await render(<App remote={remote} />);
  await send('saved', 'select');
  await send('search', 'select');
  expect(page('results')).toMatchObject({ searchScope: 'saved', offline: false, prompt: 'Search saved items' });
  await send('search', 'query', 'Réunion');
  await waitFor(() => expect(page('results').count).toBe(1));
  expect(searchSaved).toHaveBeenCalledWith(scope, 'Réunion');
  expect(remote.requests).toHaveLength(0);
  await send('search', 'scope', 'vault');
  // Names don't wait for the server, whose reply only adds to them.
  expect(page('results')).toMatchObject({ count: 2, loading: false });
  expect(page('results').rows.at(-1).notice).toMatchObject({ busy: true });
  await waitFor(() => expect(page('results').rows.at(-1).kind).toBe('hit'));
  await send('search', 'scope', 'saved');
  expect(page('results').count).toBe(1);
  await screen.rerender(<App remote={remote} items={[{ ...downloaded[0]!, pending: true }]} />);
  expect(page('results').count).toBe(0);
  expect(page('results').rows.map((row: { kind: string }) => row.kind)).toEqual(['heading', 'notice']);
  await send('search', 'open', 'note:doc-1');
  expect(open).not.toHaveBeenCalled();
  await send('home', 'select');
  await send('search', 'query', 'private');
  await send('search', 'select');
  expect(page('results')).toMatchObject({ term: '', searchScope: 'vault' });
  expect(remote.requests).toHaveLength(1);
});

test('suggestions respect scope and a stale local search hit cannot match a different path', async () => {
  jest.mocked(searchSaved).mockResolvedValue([{ ...entry, path: 'previous/file.md' }]);
  const recent = [entry, data.entries[1]!];
  await render(<App recent={recent} remote={server} />);
  await send('browse', 'folder', 'Journée');
  await send('search', 'select');
  expect(page('results')).toMatchObject({ heading: 'Recently opened', count: 1 });
  await send('search', 'scope', 'vault');
  expect(page('results').count).toBe(2);
  await send('search', 'scope', 'saved');
  expect(page('results').count).toBe(1);
  await send('search', 'query', 'prior text');
  await waitFor(() => expect(page('results').loading).toBe(false));
  expect(page('results').count).toBe(0);
  expect(server.requests).toHaveLength(0);
});

test('a saved document that moved is found by the copy on this phone', async () => {
  const old = { ...entry, path: 'previous/file.md' };
  jest.mocked(searchSaved).mockResolvedValue([old]);
  await render(<App items={[{ ...downloaded[0]!, entry: old }]} remote={server} />);
  await send('search', 'select');
  await send('search', 'scope', 'saved');
  await send('search', 'query', 'prior text');
  await waitFor(() => expect(page('results').count).toBe(1));
});

test('dismissing the keyboard under a full-screen result keeps the search ready for Back', async () => {
  jest.mocked(searchSaved).mockResolvedValue([entry]);
  await render(<App remote={server} />);
  await send('saved', 'select');
  await send('search', 'select');
  await send('search', 'query', 'orchid');
  await waitFor(() => expect(page('results').count).toBe(1));
  await send('search', 'open', 'note:doc-1');
  await screen.rerender(<App remote={server} reading />);
  expect(host().props.searchActive).toBe(false);
  await send('search', 'query', '');
  await screen.rerender(<App remote={server} />);
  expect(host().props.searchActive).toBe(true);
  expect(page('results')).toMatchObject({ term: 'orchid', searchScope: 'saved', count: 1, loading: false });
  expect(searchSaved).toHaveBeenCalledTimes(1);
  expect(server.requests).toHaveLength(0);
});

test('Settings and online saved items scroll below the bars while the offline banner keeps its top inset', async () => {
  await render(<App remote={server} />);
  const edges = (text: string) => screen.getByText(text).parent?.props.edges;
  expect(edges('Reader').top).toBe('additive');
  expect(edges('Settings')).toMatchObject({ top: 'off', bottom: 'off' });
  await screen.rerender(<App />);
  expect(edges('Settings').top).toBe('off');
  await send('saved', 'select');
  expect(host().props.selected).toBe('settings');
  expect(edges('Settings').top).toBe('additive');
});

test('a native tab preserves the folder and filter until its tab is selected a second time', async () => {
  await render(<App />);
  expect(page().rows[1].folder).toEqual({ name: 'Journée', path: 'Journée', count: 2 });
  await send('browse', 'folder', 'Journée');
  await send('browse', 'filter', 'PDF');
  expect(page().count).toBe(1);
  await send('gallery', 'select');
  await send('gallery', 'layout');
  expect(page('gallery').grid).toBe(false);
  await send('browse', 'select');
  expect(page()).toMatchObject({ folder: 'Journée', filter: 'PDF', grid: true });
  await send('browse', 'reselect');
  expect(page()).toMatchObject({ folder: '', filter: 'All types', reset: 1 });
  expect(page('gallery').grid).toBe(false);
  expect(server.requests).toHaveLength(0);
});

test('offline search resolves only current entries, opens the original reader and can jump to Browse', async () => {
  jest.mocked(searchSaved).mockResolvedValue([entry, { ...entry, id: 'no-access' }]);
  await render(<App />);
  await send('search', 'select');
  await send('search', 'scope', 'vault');
  expect(page('results')).toMatchObject({ searchScope: 'saved', offline: true });
  await send('search', 'query', ' orchid ');
  await waitFor(() => expect(page('results').count).toBe(1));
  expect(searchSaved).toHaveBeenCalledWith(scope, 'orchid');
  expect(host().props.results).not.toContain('no-access');
  expect(host().props.results).not.toContain(scope.account);
  await send('search', 'open', 'note:doc-1');
  expect(open).toHaveBeenCalledWith(entry);
  await send('search', 'folder', 'Journée');
  expect(host().props.selected).toBe('browse');
  expect(page().folder).toBe('Journée');
  expect(server.requests).toHaveLength(0);
});

test('a hidden, missing or revoked collection cannot open stale documents', async () => {
  await render(<App />);
  await send('browse', 'folder', 'Journée');
  await screen.rerender(<App visible={false} />);
  expect(host().props.browse).toBe('');
  expect(host().props.gallery).toBe('');
  expect(host().props.results).toBe('');
  await send('browse', 'open', 'note:doc-1');
  await screen.rerender(<App catalog={{ ...data, entries: [data.entries[1]!] }} />);
  expect(page()).toMatchObject({ missing: true, rows: [] });
  await send('browse', 'open', 'note:doc-1');
  await send('browse', 'open', 'note:doc-2');
  await send('browse', 'root');
  await send('browse', 'open', 'note:doc-1');
  expect(open).not.toHaveBeenCalled();
});

test('native search can retry the server and never passes credentials or unlisted results to SwiftUI', async () => {
  const remote = mockServer(response({}, 500), response({ results: [
    { kind: 'note', docId: entry.id }, { kind: 'file', docId: 'no-access' },
  ] }));
  await render(<App remote={remote} />);
  await send('search', 'select');
  await send('search', 'query', 'orchid');
  await waitFor(() => expect(page('results').error).toBeTruthy());
  await send('search', 'retry');
  await waitFor(() => expect(page('results').count).toBe(1));
  expect(page('results').offline).toBe(false);
  expect(host().props.results).not.toMatch(/test-token|no-access|notes\.example\.org/);
  expect(remote.requests).toHaveLength(2);
  expect(searchSaved).not.toHaveBeenCalled();
  await send('search', 'open', 'note:doc-2');
  expect(open).not.toHaveBeenCalled();
  await send('search', 'open', 'note:doc-1');
  expect(open).toHaveBeenCalledWith(entry);
});

test('a vault search lists folders above files and opens them in Browse, but a saved search does not', async () => {
  jest.mocked(searchSaved).mockResolvedValue([]);
  await render(<App recent={[entry]} remote={mockServer(response({ results: [] }))} />);
  await send('search', 'select');
  expect(page('results').rows.find((row: { item?: object }) => row.item).item.updatedAt).toBeUndefined();
  await send('search', 'query', 'Journée');
  expect(page('results').rows.slice(0, 2)).toMatchObject([
    { kind: 'places', count: 1 }, { kind: 'folder', folder: { path: 'Journée', place: 'Vault root' } }]);
  await send('search', 'filter', 'PDF');
  expect(page('results').rows.map((row: { kind: string }) => row.kind)).not.toContain('places');
  await send('search', 'filter', 'All types');
  await send('search', 'scope', 'saved');
  expect(page('results').rows.map((row: { kind: string }) => row.kind)).not.toContain('places');
  await send('search', 'scope', 'vault');
  await send('search', 'folder', 'Journée');
  expect(host().props.selected).toBe('browse');
  expect(page().folder).toBe('Journée');
});

test('root items stay visible when folders collapse and never appear twice in Recent', async () => {
  const [nested, root] = data.entries as [typeof entry, typeof entry];
  await render(<App recent={[root, nested]} />);
  const rows = () => page().rows.map(({ kind, item }: { kind: string; item?: { id: string } }) => [kind, item?.id]);
  const rest = [['heading'], ['list', 'note:doc-2'], ['recent'], ['grid', 'note:doc-1']].map(([kind, id]) => [kind, id]);
  expect(rows()).toEqual([['folders', undefined], ['folder', undefined], ...rest]);
  await send('browse', 'fold');
  expect(rows()).toEqual([['folders', undefined], ...rest]);
  expect(server.requests).toHaveLength(0);
});

test('Gallery shows only previews that were read and drops a revoked note whose ID matches a file', async () => {
  const file = { ...data.entries[2]!, id: entry.id };
  const previews = new Map([['note:' + entry.id, 'Previously opened text']]);
  await render(<App previews={previews} catalog={{ ...data, entries: [entry, file] }} />);
  expect(host().props.gallery.match(/Previously opened text/g)).toHaveLength(1);
  await screen.rerender(<App previews={previews} catalog={{ ...data, entries: [file] }} />);
  expect(host().props.gallery).not.toContain('Previously opened text');
  expect(page('gallery').count).toBe(1);
  expect(server.requests).toHaveLength(0);
});

test('a folder opened from a list returns to that list, its filter included', async () => {
  await render(<App />);
  await send('browse', 'filter', 'Notes');
  await send('browse', 'folder', 'Journée');
  expect(page()).toMatchObject({ folder: 'Journée', filter: 'All types' });
  await send('browse', 'ancestor', '');
  expect(page()).toMatchObject({ folder: '', filter: 'Notes' });
});

test('Android Back leaves a removed nested folder even when its parent also disappeared', async () => {
  const original = Platform.OS;
  const listen = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    const nested = { ...entry, path: 'Parent/Child/Réunion.md' };
    await render(<App catalog={{ ...data, entries: [nested] }} />);
    const panel = () => screen.getAllByTestId('ReaderScreenView')[0]!;
    await fireEvent(panel(), 'onScreenAction', { nativeEvent: { action: 'folder', value: 'Parent/Child' } });
    expect(JSON.parse(panel().props.page).folder).toBe('Parent/Child');
    await screen.rerender(<App />);
    expect(JSON.parse(panel().props.page)).toMatchObject({ missing: true, rows: [] });
    await act(() => { listen.mock.calls.at(-1)?.[1]({ type: 'hardwareBackPress', timeStamp: 1 }); });
    expect(JSON.parse(panel().props.page)).toMatchObject({ missing: false, folder: '' });
  } finally {
    listen.mockRestore();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

test('Android Back returns from Recent to the original browse folder', async () => {
  const original = Platform.OS;
  const listen = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    await render(<App />);
    const panel = () => screen.getAllByTestId('ReaderScreenView')[0]!;
    const tap = (action: string, value = '') => fireEvent(panel(), 'onScreenAction', { nativeEvent: { action, value } });
    await tap('filter', 'Notes');
    await tap('folder', 'Journée');
    await act(() => { listen.mock.calls.at(-1)?.[1]({ type: 'hardwareBackPress', timeStamp: 1 }); });
    expect(JSON.parse(panel().props.page)).toMatchObject({ folder: '', filter: 'Notes' });
    await tap('folder', 'Journée');
    expect(JSON.parse(panel().props.page).grid).toBe(false);
    await tap('layout');
    expect(JSON.parse(panel().props.page).grid).toBe(true);
    await tap('recent');
    expect(JSON.parse(panel().props.page).history).toBe(true);
    await act(() => { listen.mock.calls.at(-1)?.[1]({ type: 'hardwareBackPress', timeStamp: 1 }); });
    expect(JSON.parse(panel().props.page)).toMatchObject({ history: false, folder: 'Journée' });
    await fireEvent(screen.getAllByTestId('ReaderScreenView')[1]!, 'onScreenAction',
      { nativeEvent: { action: 'select', value: 'gallery' } });
    expect(JSON.parse(panel().props.page)).toMatchObject({ tab: 'gallery', grid: false });
    await tap('recent');
    expect(JSON.parse(panel().props.page)).toMatchObject({ tab: 'gallery', history: true });
    await act(() => { listen.mock.calls.at(-1)?.[1]({ type: 'hardwareBackPress', timeStamp: 1 }); });
    expect(JSON.parse(panel().props.page)).toMatchObject({ tab: 'gallery', history: false });
  } finally {
    listen.mockRestore();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

test('lists mark the documents saved on this phone, and only the partial ones where every row is saved', async () => {
  // In catalog order: a whole copy, a partial one and one that waits for its access check.
  const items = downloaded.flatMap(copy => data.entries.map((item, index) =>
    ({ ...copy, entry: item, partial: index === 1, pending: index === 2 })));
  const marks = (prop: string) => Object.fromEntries((page(prop).rows as { item?: { id: string; saved?: string }; other?: { id: string; saved?: string } }[])
    .flatMap(row => [row.item, row.other]).filter(doc => !!doc).map(doc => [doc.id, doc.saved]));
  const remote = mockServer(response({ results: [] }));
  const view = await render(<App remote={remote} items={items} />);
  await send('gallery', 'select');
  expect(marks('gallery')).toEqual({ 'note:doc-1': 'saved', 'note:doc-2': 'partial', 'file:file-1': undefined });
  expect(marks('browse')).toEqual({ 'note:doc-2': 'partial' });
  await view.rerender(<App remote={remote} items={[]} />);
  expect(marks('gallery')).toEqual({ 'note:doc-1': undefined, 'note:doc-2': undefined, 'file:file-1': undefined });
  await view.rerender(<App remote={remote} items={items} />);
  jest.mocked(searchSaved).mockResolvedValue(data.entries);
  await send('search', 'select');
  await send('search', 'scope', 'saved');
  await send('search', 'query', 'Réunion');
  await waitFor(() => expect(page('results').count).toBe(2));
  expect(marks('results')).toEqual({ 'note:doc-1': undefined, 'note:doc-2': 'partial' });
  await view.rerender(<App items={items} />);
  expect(marks('gallery')).toEqual({ 'note:doc-1': undefined, 'note:doc-2': 'partial', 'file:file-1': undefined });
});
