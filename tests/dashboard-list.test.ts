import { gzipSync } from 'fflate';
import { Bridge, type Host } from '../src/dashboard/bridge';
import { readSelection } from '../src/reader/documents';
import type { Entry } from '../src/server/catalog';
import { data, entry, mockServer, page, response, snapshot, update } from './fixtures';

const make = (id: string, path: string): Entry => ({ ...entry, id, path, name: path.split('/').pop()! });
const folder = 'Tëam/Board';
const html = make('home', folder + '/Home.html');
const intro = make('intro', folder + '/A.md');
const detail = make('detail', folder + '/b/B.mdx');
const extra = make('text', folder + '/C.txt');
const nearby = make('other', folder + 's/D.md');
const hidden = make('hidden', folder + '/.hidden/E.md');
const entries = [html, detail, intro, extra, nearby, hidden];
const timestamp = '2026-01-01T00:00:01.000Z';
const rows = entries.map(note => ({ id: note.id, rel_path: note.path, updated_at: timestamp }));
const notes = response({ notes: rows });
const request = { folder, property: { key: 'type', value: 'timeline' }, limit: 200 };
const first = page(update('---\r\ntype: timeline\r\ntags: [one, "#zwölf"]\r\n---\r\n# First\r\nbody #one #3days'), intro);
const second = page(update('---\ntype: [task, other]\ntitle: Task\ncustom.key: 1\n---\n# Second'), detail);
const selection = response({ ...snapshot, docs: 2 });

function batch(...pages: Uint8Array[]) {
  const bytes = new Uint8Array(Buffer.concat([first.slice(0, 12), ...pages.map(p => p.slice(12))]));
  new DataView(bytes.buffer).setUint32(6, pages.length, true);
  return response(gzipSync(bytes), 200, {
    'x-baalda-docs': String(pages.length), 'x-baalda-bytes': String(bytes.length - 12),
  });
}

function setup(replies: ReturnType<typeof response>[] = [], items = entries, offline = false) {
  const { client, requests } = mockServer(...replies);
  const host = {
    client, offline, data: { ...data, entries: items }, entry: html, open: jest.fn(), expired: jest.fn(),
    permission: jest.fn(), theme: () => 'light', prompt: jest.fn(), openExternal: jest.fn(),
    invalidate: jest.fn(), notice: jest.fn(), onAccessError: jest.fn(),
  } satisfies Host;
  const bridge = new Bridge(host);
  const list = (params: unknown = request) => bridge.request('notes.list', params);
  function allow() {
    const result = list();
    bridge.decide(true);
    return result;
  }
  return { host, bridge, requests, list, allow };
}

test('only online, consented, local folder property queries may download bodies', async () => {
  const { list, requests, host, bridge } = setup();
  for (const folder of ['', '/', 'Tëam', 'Tëam/Boards', 'Tëam/Board/../Secret', 'Tëam/Board/.private', 'Tëam/Board/node_modules']) {
    await expect(list({ ...request, folder })).rejects.toThrow('Unsupported');
  }
  for (const params of [{ folder }, { ...request, tag: 'tag' }, { ...request, sort: 'modified-desc' },
    { ...request, property: { key: 'type', value: {} } }]) await expect(list(params)).rejects.toThrow();
  expect(host.permission).not.toHaveBeenCalled();
  const pending = list();
  expect(host.permission).toHaveBeenCalledWith('requested');
  bridge.decide(false);
  await expect(pending).rejects.toThrow('Permission denied');
  expect(requests).toHaveLength(0);
  const offline = setup([], entries, true);
  await expect(offline.list()).rejects.toThrow('connection');
  expect(offline.requests).toHaveLength(0);
});

test('three filters share just the selected Markdown download and recheck live access for each result', async () => {
  const { list, allow, requests, bridge } = setup([notes, selection, batch(second, first), notes, notes, notes]);
  const timeline = await allow();
  expect(timeline).toEqual([{
    id: intro.id, path: intro.path, title: 'First', tags: ['3days', 'one', 'zwölf'],
    mtime: Date.parse(timestamp) / 1000, frontmatter: JSON.stringify({ type: 'timeline', tags: ['one', '#zwölf'] }),
  }]);
  expect(JSON.stringify(timeline)).not.toContain('body');
  const task = await list({ folder: folder.normalize('NFD').toLowerCase() + '/', property: { key: 'type', value: 'task' } });
  expect(task).toMatchObject([{ id: detail.id, title: 'Task' }]);
  expect(await list({ folder, property: { key: 'custom.key', value: true } })).toEqual([]);
  expect(requests.filter(r => r.body).map(r => JSON.parse(r.body!).only)).toEqual([[detail.id, intro.id]]);
  expect(requests.filter(r => r.url.includes('/notes?'))).toHaveLength(4);
  bridge.close();
});

test('simultaneous filters share a batch, limit the sorted result, and never retain a stale revision', async () => {
  const current = response({ notes: rows.map(row => row.id === intro.id ?
    { ...row, last_edited_at: '2026-01-01T00:00:03Z' } : row) });
  const updated = page(update('---\ntype: task\n---\n# Third'), intro);
  const { list, allow, requests, bridge } = setup([
    notes, selection, batch(first, second), notes, current, response(snapshot), batch(updated), current,
  ]);
  const [one, two] = await Promise.all([allow(), list({ ...request, property: { key: 'custom.key', value: 1 } })]);
  expect(one).toMatchObject([{ id: intro.id }]);
  expect(two).toMatchObject([{ id: detail.id }]);
  expect(await list({ ...request, limit: 1, property: { key: 'type', value: 'task' } }))
    .toMatchObject([{ id: intro.id, title: 'Third', mtime: Date.parse(timestamp) / 1000 + 2 }]);
  expect(requests.filter(r => r.body).map(r => JSON.parse(r.body!).only)).toEqual([[detail.id, intro.id], [intro.id]]);
  bridge.close();
});

test('a later refresh checks the current listing once when every row is already verified', async () => {
  jest.useFakeTimers();
  const { allow, list, requests, bridge } = setup([notes, selection, batch(first, second), notes, notes]);
  try {
    const result = await allow();
    jest.advanceTimersByTime(65_000);
    expect(await list()).toEqual(result);
    expect(requests.filter(r => r.body)).toHaveLength(1);
    expect(requests.filter(r => r.url.includes('/notes?'))).toHaveLength(3);
  } finally {
    bridge.close();
    jest.useRealTimers();
  }
});

test('registry timestamps invalidate individual notes even if the last editor timestamp is unchanged', async () => {
  const changed = response({ notes: rows.map(row => row.id === detail.id ?
    { ...row, last_edited_at: timestamp, updated_at: '2026-01-01T00:00:05Z' } : row) });
  const replacement = page(update('---\ntype: timeline\n---\n# Updated'), detail);
  const { allow, list, requests, bridge } = setup([
    notes, selection, batch(first, second), notes, changed, response(snapshot), batch(replacement), changed,
  ]);
  await allow();
  expect(await list()).toMatchObject([{ id: intro.id }, { id: detail.id, title: 'Updated' }]);
  expect(requests.filter(r => r.body).map(r => JSON.parse(r.body!).only)).toEqual([[detail.id, intro.id], [detail.id]]);
  bridge.close();
});

test('a new page cannot use an earlier page’s properties and a revoked cached row never escapes', async () => {
  const group = [notes, selection, batch(first, second), notes];
  const firstPage = setup(group);
  await firstPage.allow();
  firstPage.bridge.close();
  const revoked = response({ notes: rows.filter(row => row.id !== detail.id) });
  const next = setup([...group, revoked]);
  await next.allow();
  expect(next.requests.filter(r => r.body)).toHaveLength(1);
  await expect(next.list()).rejects.toThrow();
  expect(next.host.invalidate).toHaveBeenCalledWith('access');
  expect(next.host.onAccessError).toHaveBeenCalledWith(expect.objectContaining({ kind: 'denied' }), [detail]);
  expect(next.requests.filter(r => r.body)).toHaveLength(1);
});

test.each([true, false])('one listing holds every lost note and keeps Home and unrelated entries (cached=%s)', async cached => {
  const missing = response({ notes: rows.filter(row => row.id !== intro.id && row.id !== detail.id) });
  const read = [notes, selection, batch(first, second)];
  const { allow, list, host } = setup([...read, ...(cached ? [notes, notes] : []), missing]);
  if (cached) {
    await allow();
    await list();
  }
  const queries = await Promise.allSettled([cached ? list() : allow(), list()]);
  expect(queries.map(query => query.status)).toEqual(['rejected', 'rejected']);
  expect(host.invalidate).toHaveBeenCalledWith('access');
  expect(host.onAccessError).toHaveBeenCalledTimes(1);
  expect(host.onAccessError).toHaveBeenCalledWith(expect.objectContaining({ confirmed: false }), [intro, detail]);
});

test('cached results cannot be served if revalidation fails or an update loses access mid-read', async () => {
  const group = [notes, selection, batch(first, second), notes];
  const failed = setup([...group, response({}, 503)]);
  await failed.allow();
  await expect(failed.list()).rejects.toThrow();
  expect(failed.requests.filter(r => r.body)).toHaveLength(1);
  expect(failed.host.onAccessError).not.toHaveBeenCalled();
  failed.bridge.close();

  const revision = response({ notes: rows.map(row => row.id === intro.id ?
    { ...row, updated_at: '2026-01-02T00:00:00Z' } : row) });
  const revoked = response({ notes: rows.filter(row => row.id !== detail.id) });
  const changed = setup([...group, revision, response(snapshot), batch(first), revoked]);
  await changed.allow();
  await expect(changed.list()).rejects.toThrow();
  expect(changed.host.invalidate).toHaveBeenCalledWith('access');
  expect(changed.requests.filter(r => r.body).map(r => JSON.parse(r.body!).only))
    .toEqual([[detail.id, intro.id], [intro.id]]);
});

test('creation dates cannot establish that a property is unchanged', async () => {
  const old = response({ notes: rows.map(row => ({ ...row, updated_at: undefined, created_at: timestamp })) });
  const group = [old, selection, batch(first, second), old];
  const { allow, list, bridge, requests } = setup([...group, ...group]);
  await allow();
  await list();
  expect(requests.filter(r => r.body)).toHaveLength(2);
  bridge.close();
});

test('a changed, newly visible or revoked note invalidates results including cached metadata', async () => {
  const revoked = response({ notes: rows.filter(row => row.id !== intro.id) });
  const added = response({ notes: [...rows, { id: 'new', rel_path: folder + '/new.md', updated_at: timestamp }] });
  const edited = response({ notes: rows.map(row => row.id === intro.id ? { ...row, updated_at: '2026-01-02' } : row) });
  for (const after of [revoked, added, edited]) {
    const { allow, host } = setup([notes, selection, batch(first, second), after]);
    await expect(allow()).rejects.toThrow();
    if (after === revoked) expect(host.invalidate).toHaveBeenCalledWith('access');
    else expect(host.notice).toHaveBeenCalledWith(expect.stringContaining('changed'));
  }
  const { host, allow, list, requests } = setup([notes, selection, batch(first, second), notes, revoked]);
  await allow();
  await expect(list()).rejects.toThrow();
  expect(host.invalidate).toHaveBeenCalledWith('access');
  expect(requests.filter(r => r.body)).toHaveLength(1);
  const omitted = setup([notes, response(snapshot), revoked]);
  await expect(omitted.allow()).rejects.toThrow();
  expect(omitted.host.invalidate).toHaveBeenCalledWith('access');
});

test('missing dates, excess files or invalid YAML cannot produce a partial count', async () => {
  const many = [html, ...Array.from({ length: 101 }, (_, i) => make('n' + i, folder + '/' + i + '.md'))];
  const manyRows = many.map(note => ({ id: note.id, rel_path: note.path, updated_at: timestamp }));
  const missing = rows.map(r => r.id === intro.id ? { ...r, updated_at: undefined } : r);
  for (const test of [setup([response({ notes: manyRows })], many), setup([response({ notes: missing })])]) {
    await expect(test.allow()).rejects.toThrow('Unsupported');
    expect(test.requests).toHaveLength(1);
  }
  for (const yaml of ['type: [', 'type: &x hello\nother: *x']) {
    const malformed = page(update('---\n' + yaml + '\n---\n'), detail);
    const test = setup([notes, selection, batch(first, malformed), notes]);
    await expect(test.allow()).rejects.toThrow('Unsupported');
  }
});

test('multi-note decoding accepts explicit empty notes and verifies every ID and path across pages', async () => {
  const read = (...replies: ReturnType<typeof response>[]) => {
    const { client, signal } = mockServer(...replies);
    return readSelection(client, { ...data, entries }, [detail, intro], signal, (item, body) => [item.id, !!body]);
  };
  const next = response(first, 200, { 'x-baalda-cursor': '1' });
  await expect(read(selection, next, response(second))).resolves.toEqual([[detail.id, true], [intro.id, true]]);
  await expect(read(response({ ...snapshot, emptyDocs: [detail.id] }), response(first)))
    .resolves.toEqual([[detail.id, false], [intro.id, true]]);
  await expect(read(response({ ...snapshot, docs: 2, bytes: 17 * 1024 * 1024 }))).rejects.toMatchObject({ kind: 'limit' });
  for (const replies of [[selection, next, response(first)], [selection, batch(first, first)],
    [selection, batch(first, page(update(), nearby))], [selection, batch(first, page(update(), { ...detail, path: 'moved.md' }))],
    [selection, response(first)], [response(snapshot)], [response({ ...snapshot, emptyDocs: [intro.id], emptyTruncated: true })]]) {
    await expect(read(...replies)).rejects.toThrow();
  }
});

test.each([502, 503])('one note that the server leaves out is held, also when the list that follows fails (%i)', async status => {
  const listed = response({ notes: rows.filter(row => [html.id, intro.id].includes(row.id)) });
  const { allow, requests, host } = setup([listed, response({ ...snapshot, docs: 0 }), response({}, status)], [html, intro]);
  await expect(allow()).rejects.toThrow();
  expect(JSON.parse(requests[1]!.body!)).toEqual({ only: [intro.id] });
  expect(requests).toHaveLength(2);
  expect(host.onAccessError).toHaveBeenCalledWith(expect.anything(), [intro]);
});
