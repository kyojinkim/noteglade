import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { useSearch } from '../src/search/useSearch';
import type { Catalog, Entry } from '../src/server/catalog';
import { ReaderError, type Reply } from '../src/server/client';
import { holdAccess } from '../src/storage/access';
import { CopyContext } from '../src/storage/Copies';
import { searchSaved, type SavedItem } from '../src/storage/library';
import { base, data, entry, mockServer, page, response, snapshot, update } from './fixtures';

jest.mock('../src/storage/library', () => ({ searchSaved: jest.fn(), setPending: jest.fn() }));

const others = Array.from({ length: 100 }, (_, i): Entry =>
  ({ kind: 'note', id: 'n' + i, path: 'Other/n' + i + '.md', name: 'n' + i + '.md' }));
const pdf: Entry = { kind: 'file', id: 'f', path: 'Journée/Données.pdf', name: 'Données.pdf' };
const catalog: Catalog = { ...data, entries: [entry, pdf, ...others] };
const full = response({ results: others.map(item => ({ kind: 'note', docId: item.id, score: 0.9 })) });
const options = (server: ReturnType<typeof mockServer>, term: string, scope?: Entry[]) =>
  ({ client: server.client, data: catalog, active: true, term, scope, expired: jest.fn(), refused: jest.fn() });

beforeEach(() => jest.clearAllMocks());

test('finds a folder note that the server left out of its 100 results', async () => {
  const server = mockServer(full, response(snapshot), response(page(update('Genève bistrós'))));
  const { result } = await renderHook(() => useSearch(options(server, 'Genève', scope)));
  await waitFor(() => expect(result.current.hits).toContain(entry), { timeout: 3000 });
  expect(result.current.hits.at(-1)).toBe(entry);
  expect(server.requests.filter(r => r.body).map(r => r.body)).toEqual(['{"only":["doc-1"]}']);
  // PDF text only exists on the server. Say so instead of implying a full search.
  expect(result.current.notice?.text).toMatch(/some files/);
});
const scope = [entry, pdf];

test.each([[entry, others[0]!], [others[0]!, entry]])('a refused note leaves the results, and is read once more ($path)', async (gone, left) => {
  const server = mockServer(full, response(snapshot), response(page(update('Genève bistrós'))), response({ ...snapshot, docs: 0 }));
  const lease = new AbortController().signal, vault = { base, account: 'r', vault: data.vault.id };
  // No words from another test.
  const props = { ...options(server, 'Genève', [...scope, others[0]!]), data: { ...catalog } };
  const { result } = await renderHook(() => useSearch(props), { wrapper: ({ children }: { children: ReactNode }) =>
    <CopyContext.Provider value={{ access: { lease }, items: [] } as never}>{children}</CopyContext.Provider> });
  await waitFor(() => expect(result.current.hits).toContain(entry), { timeout: 3000 });
  await act(() => holdAccess(vault, others[50]!, new ReaderError('redirect'), lease));
  expect(result.current.hits).toContain(gone);
  await act(() => holdAccess(vault, gone, new ReaderError('missing'), lease));
  const check = () => {
    expect(result.current.hits).not.toContain(gone);
    expect(result.current.hits).toContain(left);
  };
  check();
  await waitFor(() => expect(server.requests).toHaveLength(4));
  await act(() => new Promise(resolve => setTimeout(resolve, 400)));
  check();
  expect(server.requests).toHaveLength(4);
});

test('a refusal does not repeat a search that failed', async () => {
  const server = mockServer(response({ error: 'Internal error' }, 500));
  const lease = new AbortController().signal, vault = { base, account: 'r', vault: data.vault.id };
  const props = options(server, 'Genève', scope);
  const { result } = await renderHook(() => useSearch(props), { wrapper: ({ children }: { children: ReactNode }) =>
    <CopyContext.Provider value={{ access: { lease }, items: [] } as never}>{children}</CopyContext.Provider> });
  await waitFor(() => expect(result.current.notice?.action).toBe('retry'));
  await act(() => holdAccess(vault, entry, new ReaderError('missing'), lease));
  await act(() => new Promise(resolve => setTimeout(resolve, 400)));
  expect(result.current.notice?.action).toBe('retry');
  expect(server.requests).toHaveLength(1);
});

test.each([['before', 0], ['just after', 1]])('a refusal that comes %s the answer to an earlier search takes the note out of it', async (_, late) => {
  const found = response({ results: [entry, others[1]!].map(item => ({ kind: 'note', docId: item.id, score: 0.9 })) });
  let finish!: (reply: Reply) => void;
  const server = mockServer(new Promise<Reply>(resolve => { finish = resolve; }));
  const lease = new AbortController().signal, vault = { base, account: 'r', vault: data.vault.id };
  const props = options(server, 'Genève', scope);
  const { result } = await renderHook(() => useSearch(props), { wrapper: ({ children }: { children: ReactNode }) =>
    <CopyContext.Provider value={{ access: { lease }, items: [] } as never}>{children}</CopyContext.Provider> });
  await waitFor(() => expect(server.requests).toHaveLength(1));
  await act(async () => {
    if (late) { finish(found); await new Promise(resolve => setTimeout(resolve, 20)); }
    await holdAccess(vault, entry, new ReaderError('missing'), lease);
    finish(found);
  });
  await waitFor(() => expect(result.current.hits).toContain(others[1]));
  expect(result.current.hits).not.toContain(entry);
});

test('a refused note is read again, and a second refusal ends the search', async () => {
  const server = mockServer(full, response(snapshot), response(page(update('Genève bistrós'))), response({ ...snapshot, docs: 0 }));
  const lease = new AbortController().signal, vault = { base, account: 'r', vault: data.vault.id };
  const props = { ...options(server, 'Genève', scope), data: { ...catalog } };
  const { result } = await renderHook(() => useSearch(props), { wrapper: ({ children }: { children: ReactNode }) =>
    <CopyContext.Provider value={{ access: { lease }, items: [] } as never}>{children}</CopyContext.Provider> });
  await waitFor(() => expect(result.current.hits).toContain(entry), { timeout: 3000 });
  await act(() => holdAccess(vault, entry, new ReaderError('missing'), lease));
  await waitFor(() => expect(props.refused).toHaveBeenCalledTimes(1), { timeout: 3000 });
  // The hold can arrive after the result of the reading.
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
  await act(() => holdAccess(vault, entry, new ReaderError('missing'), lease));
  await act(() => new Promise(resolve => setTimeout(resolve, 700)));
  expect(result.current.hits).not.toContain(entry);
  expect(server.requests).toHaveLength(4);
});

test('does not read any note for a whole vault, or when the server found everything', async () => {
  const server = mockServer(full, response({ results: [{ kind: 'note', docId: 'n1', score: 0.4 }] }));
  const { result, rerender } = await renderHook(({ term, scope }: { term: string; scope?: Entry[] }) =>
    useSearch(options(server, term, scope)), { initialProps: { term: 'x' } as { term: string; scope?: Entry[] } });
  await waitFor(() => expect(result.current.notice?.text).toMatch(/closest/));
  await rerender({ term: 'y', scope });
  await waitFor(() => expect(result.current.hits).toEqual([others[1]]));
  expect(result.current.notice).toBeUndefined();
  expect(server.requests).toHaveLength(2);
});

test('names survive a failed search inside documents, which can be retried on its own', async () => {
  const server = mockServer(response({}, 404), response({ results: [] }));
  const { result } = await renderHook(() => useSearch(options(server, 'Réunion')));
  expect(result.current.hits).toEqual([entry]);
  await waitFor(() => expect(result.current.notice).toMatchObject({ action: 'retry' }));
  expect(result.current.hits).toEqual([entry]);
  expect(result.current.error).not.toMatch(/item is unavailable/);
  await act(() => result.current.retry());
  await waitFor(() => expect(result.current.notice).toBeUndefined());
});

test('an expired session and lost vault access are not search failures', async () => {
  const server = mockServer(response({ error: 'Authentication required' }, 401));
  const props = options(server, 'Réunion');
  await renderHook(() => useSearch(props));
  await waitFor(() => expect(props.expired).toHaveBeenCalled());
  const denied = options(mockServer(response({ error: 'Not a member of this vault' }, 403)), 'Réunion');
  await renderHook(() => useSearch(denied));
  await waitFor(() => expect(denied.refused).toHaveBeenCalled());
});

test('saved results stay while items are confirmed, and names come first', async () => {
  const saved = (item: Entry, pending: boolean): SavedItem =>
    ({ entry: item, checkedAt: 1, bytes: 1, partial: false, pending, assets: [] });
  jest.mocked(searchSaved).mockResolvedValue([others[0]!, entry]);
  const place = { base, account: 'one', vault: data.vault.id };
  const server = mockServer();
  const { result, rerender } = await renderHook(({ items }: { items: SavedItem[] }) =>
    useSearch({ ...options(server, 'Réunion'), savedSearch: { scope: place, items } }),
  { initialProps: { items: [saved(entry, true), saved(others[0]!, true)] } });
  await waitFor(() => expect(result.current.hits).toEqual([entry, others[0]]));
  expect(result.current.notice?.text).toBe('2 saved items hidden until access is confirmed.');
  await rerender({ items: [saved(entry, false), saved(others[0]!, true)] });
  expect(result.current).toMatchObject({ loading: false, hits: [entry, others[0]] });
  await waitFor(() => expect(searchSaved).toHaveBeenCalledTimes(2));
  expect(result.current.loading).toBe(false);
  expect(server.requests).toHaveLength(0);
});
