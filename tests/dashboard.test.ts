import { Bridge, type Host } from '../src/dashboard/bridge';
import { schedule } from '../src/dashboard/scheduler';
import type { Entry } from '../src/server/catalog';
import { content, data, entry, mockServer, page, response, snapshot, update } from './fixtures';

const html: Entry = { kind: 'note', id: 'dashboard', name: 'Plan.html', path: 'Plan.html' };
const rows = [html, entry].map(item => ({ id: item.id, rel_path: item.path }));
const notes = response({ notes: rows });

function setup(offline = false, ...replies: ReturnType<typeof response>[]) {
  const { client, requests } = mockServer(...replies);
  const host = {
    client, offline, data: { ...data, entries: [...data.entries, html] }, entry: html,
    open: jest.fn(), expired: jest.fn(), permission: jest.fn(), theme: () => 'dark',
    prompt: jest.fn(), openExternal: jest.fn(), invalidate: jest.fn(), notice: jest.fn(), onAccessError: jest.fn(),
  } satisfies Host;
  return { host, bridge: new Bridge(host), requests };
}

test('ready, transient widget state and unsupported totals never download unrelated notes', async () => {
  const { bridge, host, requests } = setup();
  expect(await bridge.request('vault.info')).toMatchObject({
    name: data.vault.name, platform: 'ios', user: null, theme: 'dark', tokens: { '--bg': '#151619' },
  });
  for (const method of ['notes.list', 'notes.meta', 'properties.keys', 'properties.values', 'tags.list', 'vault.stats']) {
    await expect(bridge.request(method)).rejects.toThrow('Unsupported');
  }
  expect(host.notice).toHaveBeenCalledTimes(6);
  for (const key of ['', 'constructor', 'prototype', '__proto__', 'a'.repeat(101)]) {
    await expect(bridge.request('state.set', { key, value: 3 })).rejects.toThrow();
  }
  await bridge.request('state.set', { key: '__scroll', value: [1, 23] });
  expect(await bridge.request('state.get', { key: '__scroll' })).toEqual([1, 23]);
  expect(host.permission).not.toHaveBeenCalled();
  const result = bridge.request('notes.read', entry.path);
  expect(host.permission).toHaveBeenCalledWith('requested');
  bridge.decide(false);
  await expect(result).rejects.toThrow('Permission denied');
  expect(await bridge.request('state.get', { key: '__scroll' })).toBeNull();
  await expect(bridge.request('notes.read', { docId: entry.id })).rejects.toThrow('Permission denied');
  expect(host.permission).toHaveBeenCalledTimes(2);
  expect(requests).toHaveLength(0);
  bridge.close();
  await expect(bridge.request('vault.info')).rejects.toThrow('closed');
  expect(await setup().bridge.request('state.get', { key: '__scroll' })).toBeNull();
});

test('state limit is cumulative UTF-8, and rejected writes retain the last value', async () => {
  const { bridge } = setup();
  const read = (key: string) => bridge.request('state.get', { key });
  const write = (key: string, value: string) => bridge.request('state.set', { key, value });
  const value = '€'.repeat(100);
  const saved: Record<string, string> = {};
  for (let i = 0; i < 100; i++) {
    saved[String(i)] = value;
    await write(String(i), value);
  }
  saved.last = '';
  const room = 65536 - new TextEncoder().encode(JSON.stringify(saved)).length;
  const last = '€'.repeat(Math.floor(room / 3)) + 'x'.repeat(room % 3);
  expect(await write('last', last)).toBeNull();
  await expect(write('last', last + 'a')).rejects.toThrow('limit');
  await expect(write('a', '€'.repeat(22000))).rejects.toThrow('limit');
  expect(await read('last')).toEqual(last);
  expect(await read('a')).toBeNull();
  await Promise.all([write('last', 'A'), write('last', 'B')]);
  expect(await read('last')).toBe('B');
});

test('offline mockups can use ready and state, never a live read, navigation or external dispatch', async () => {
  const { host, requests, bridge } = setup(true);
  expect(await bridge.request('vault.info')).toMatchObject({ platform: 'ios' });
  await bridge.request('state.set', { key: 'section', value: 2 });
  expect(await bridge.request('state.get', { key: 'section' })).toBe(2);
  for (const method of ['notes.read', 'app.open', 'notes.search', 'graph.edges', 'app.openExternal']) {
    await expect(bridge.request(method, { path: entry.path })).rejects.toThrow('Unsupported');
  }
  expect(host.notice).toHaveBeenCalledWith(expect.stringContaining('including ones saved'));
  expect(host.open).not.toHaveBeenCalled();
  expect(host.prompt).not.toHaveBeenCalled();
  expect(host.permission).not.toHaveBeenCalled();
  expect(host.openExternal).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

test('only a confirmed external URL can open an app, never a credential or an unexpected scheme', async () => {
  const { bridge, host } = setup();
  const launch = (url: string) => bridge.request('app.openExternal', { url });
  for (const url of ['file:///x', 'https://u:p@notes.test/', 'https://@notes.test/', 'https://notes.test?x@y', 'https:\\broken', 'mailto:x@y.test%0abcc:z', 'javascript:alert(1)', 'http://test.org/']) {
    await expect(launch(url)).rejects.toThrow();
  }
  expect(host.prompt).not.toHaveBeenCalled();
  const cancel = launch('https://notes.test/');
  bridge.confirm('https://notes.test/', false);
  await expect(cancel).rejects.toThrow();
  expect(host.openExternal).not.toHaveBeenCalled();
  for (const url of ['https://notes.test/#section', 'mailto:user@notes.test?subject=Vault']) {
    const link = launch(url);
    expect(host.prompt).toHaveBeenLastCalledWith(url);
    bridge.confirm('https://stale.example.org/', true);
    expect(host.openExternal).not.toHaveBeenCalledWith(url);
    bridge.confirm(url, true);
    await expect(link).resolves.toBeNull();
    expect(host.openExternal).toHaveBeenLastCalledWith(url);
  }
  expect(host.permission).not.toHaveBeenCalled();
});

test('validate note paths and message shape before consent', async () => {
  const { bridge, host, requests } = setup();
  const args = ['.git/notes.md', 'before/../after.md', 'vendor/private.txt', 'https://outside.org/file.md',
    'file.pdf', 'bad\\name.md', { docId: '../doc' }, { docId: entry.id, path: entry.path }, { path: entry.path, token: 'attempt' }];
  for (const arg of args) await expect(bridge.request('notes.read', arg)).rejects.toThrow();
  for (const method of ['constructor', 'toString', 'notes.write']) await expect(bridge.request(method)).rejects.toThrow();
  expect(host.permission).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

test('share consent and an in-flight listing, read exactly the authorized document, then recheck', async () => {
  const { bridge, host, requests } = setup(false, notes, response(snapshot), response(page(update())), notes, notes);
  const result = bridge.request('notes.read', { path: entry.path });
  const opened = bridge.request('app.open', { docId: entry.id });
  expect(host.permission).toHaveBeenCalledTimes(1);
  expect(requests).toHaveLength(0);
  bridge.decide(true);
  expect(await result).toBe(content);
  expect(await opened).toBeNull();
  expect(host.open).toHaveBeenCalledWith(entry.path);
  expect(requests).toHaveLength(4);
  expect(requests[1]?.body).toBe(JSON.stringify({ only: [entry.id] }));
  await expect(bridge.request('app.open', entry.path)).resolves.toBeNull();
  expect(requests).toHaveLength(5);
});

test.each([0, 1])('dropping the page or target at recheck closes the dashboard (index %d)', async removed => {
  const { bridge, host } = setup(false, notes, response(snapshot), response(page()), response({ notes: rows.filter((_, i) => i !== removed) }));
  const result = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(result).rejects.toThrow();
  expect(host.invalidate).toHaveBeenCalledWith('access');
  expect(host.onAccessError).toHaveBeenCalledWith(expect.objectContaining({ kind: 'denied' }), [removed ? entry : html]);
  await expect(bridge.request('vault.info')).rejects.toThrow('closed');
});

test.each([true, false])('a note that a list in several pages lacks is lost only if a second reading lacks it too (found: %s)', async found => {
  const last = { id: 'doc-2', rel_path: 'Réunion.md' }, moved = { ...rows[1]!, rel_path: 'A/Moved.md' };
  const pages = (start: object[]) => [response({ notes: [...start, rows[0]], nextAfter: rows[0]!.rel_path }), response({ notes: [last] })];
  const { bridge, host, requests } = setup(false, notes, response(snapshot), response(page()), ...pages([]), ...pages(found ? [moved] : []));
  const result = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(result).rejects.toThrow();
  expect(requests).toHaveLength(7);
  // A note that only moved ends the page, but nobody takes it for removed.
  expect(host.onAccessError.mock.calls.flatMap(([, lost]) => lost ?? [])).toEqual(found ? [] : [entry]);
});

test('losing a previously displayed note invalidates the page before another request', async () => {
  const { bridge, host } = setup(false, notes, response(snapshot), response(page()), notes, response({ notes: [rows[0]] }));
  const result = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(result).resolves.toBe(content);
  await expect(bridge.request('app.open', html.path)).rejects.toThrow();
  expect(host.invalidate).toHaveBeenCalledWith('access');
  expect(host.onAccessError).toHaveBeenCalledWith(expect.objectContaining({ kind: 'denied' }), [entry]);
  expect(host.open).not.toHaveBeenCalled();
});

test('a targeted snapshot failure holds only the requested note', async () => {
  const { host, bridge } = setup(false, notes, response({ error: 'You do not have access to this attachment' }, 403));
  const result = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(result).rejects.toThrow();
  expect(host.onAccessError).toHaveBeenCalledWith(expect.objectContaining({ confirmed: false }), [entry]);
  expect(host.invalidate).toHaveBeenCalledWith('access');
});

test.each([['notes.search', { q: 'plan' }], ['graph.edges', undefined]])('a dashboard goes on when an older server does not know %s', async (method, params) => {
  const { host, bridge } = setup(false, notes, response('404 Not Found', 404));
  const result = bridge.request(method, params);
  bridge.decide(true);
  await expect(result).rejects.toThrow('Unsupported');
  expect(host.notice).toHaveBeenCalledTimes(1);
  expect(host.invalidate).not.toHaveBeenCalled();
});

test.each([403, 404])('a page of a proxy (%i) holds no note', async status => {
  const { host, bridge } = setup(false, notes, response('<html>Sign in</html>', status));
  const result = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(result).rejects.toThrow();
  expect(host.onAccessError).not.toHaveBeenCalled();
  expect(host.invalidate).toHaveBeenCalledWith('network');
});

test.each([
  ['vault', 404, { error: 'Unknown vault' }], ['version', 426, { error: 'Update', code: 'client_outdated' }], ['deviceKey', 409, { error: 'Key', code: 'key_required' }],
])('a refusal of the whole vault is passed on as one (%s)', async (kind, status, body) => {
  const { host, bridge } = setup(false, notes, response(body, status));
  const result = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(result).rejects.toThrow();
  expect(host.onAccessError).toHaveBeenCalledTimes(1);
  expect(jest.mocked(host.onAccessError!).mock.calls[0]).toEqual([expect.objectContaining({ kind })]);
  expect(host.invalidate).toHaveBeenCalledWith('access');
});

test.each(['Moved.md', '.trash/Moved.md'])('a note that moved to %s keeps its copy, and the dashboard does not read it', async path => {
  const moved = response({ notes: [rows[0], { ...rows[1], rel_path: path }] });
  const asked = setup(false, moved);
  const early = asked.bridge.request('notes.read', { docId: entry.id });
  asked.bridge.decide(true);
  await expect(early).rejects.toThrow('listing changed');
  expect(asked.host.invalidate).not.toHaveBeenCalled();
  // The page already has text from the old path.
  const read = setup(false, notes, response(snapshot), response(page()), notes, moved);
  const result = read.bridge.request('notes.read', entry.path);
  read.bridge.decide(true);
  await expect(result).resolves.toBe(content);
  await expect(read.bridge.request('app.open', html.path)).rejects.toThrow();
  expect(read.host.invalidate).toHaveBeenCalledWith('access');
  for (const { host } of [asked, read]) expect(host.onAccessError).not.toHaveBeenCalled();
});

test('a dashboard that moved closes and keeps its copy', async () => {
  const { host, bridge } = setup(false, response({ notes: [{ ...rows[0], rel_path: 'Moved.html' }, rows[1]] }));
  const result = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(result).rejects.toThrow();
  expect(host.invalidate).toHaveBeenCalledWith('access');
  expect(host.onAccessError).not.toHaveBeenCalled();
});

test('a confirmed vault denial still reaches the vault cleanup path', async () => {
  const denial = response({ code: 'not_a_member', error: 'Not a member of this vault' }, 403);
  const { host, bridge } = setup(false, notes, denial);
  const result = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(result).rejects.toThrow();
  expect(host.onAccessError).toHaveBeenCalledWith(expect.objectContaining({ kind: 'denied', confirmed: true }));
});

test('session and transport failures stop the guest without forwarding server responses', async () => {
  for (const status of [401, 503, 500]) {
    const { bridge, host } = setup(false, response({ error: status === 401 ? 'Authentication required' : 'SECRET' }, status));
    const result = bridge.request('notes.read', entry.path);
    bridge.decide(true);
    await expect(result).rejects.toThrow(/closed|unavailable/);
    if (status === 401) expect(host.expired).toHaveBeenCalledTimes(1);
    if (status === 500) expect(host.invalidate).toHaveBeenCalledWith('network');
    if (status === 503) expect(host.notice).toHaveBeenCalledTimes(1);
  }
});

test('graph and backlinks discard unresolved and inaccessible endpoints', async () => {
  const links = response({ links: [
    { fromDoc: html.id, toDocId: entry.id, toTitle: 'Réunion' },
    { fromDoc: 'doc-2', toDocId: entry.id },
    { fromDoc: entry.id, toDocId: 'doc-2' },
    { fromDoc: entry.id, toDocId: null },
  ] });
  const renamed = response({ notes: [{ id: html.id, rel_path: html.path, title: ' New title ' }, { id: entry.id, rel_path: entry.path }] });
  const { bridge } = setup(false, notes, links, notes, notes, links, notes, renamed, links, renamed);
  const edges = bridge.request('graph.edges');
  bridge.decide(true);
  expect(await edges).toEqual([{ source: html.id, target: entry.id }]);
  expect(await bridge.request('notes.backlinks', entry.path)).toEqual([
    { id: html.id, path: html.path, title: html.name, linkText: 'Réunion' },
  ]);
  expect(await bridge.request('notes.backlinks', entry.path)).toMatchObject([{ title: 'New title' }]);
});

test('search preserves rank, filters unapproved hits, and refuses caps and missing snippets', async () => {
  const hit = { kind: 'note', docId: entry.id, relPath: entry.path, title: entry.name, snippet: 'A' };
  const hits = response({ results: [{ ...hit, docId: 'doc-2' }, { kind: 'file' }, hit, { ...hit, docId: html.id, relPath: html.path }] });
  const capped = response({ results: Array.from({ length: 100 }, () => ({ kind: 'file' })) });
  const incomplete = response({ results: [{ ...hit, snippet: undefined }] });
  const { bridge, requests } = setup(false, notes, hits, notes, notes, capped, notes, notes, incomplete, notes);
  const search = (limit?: number) => bridge.request('notes.search', { q: 'A', limit });
  const result = search();
  bridge.decide(true);
  expect(await result).toEqual([expect.objectContaining({ id: entry.id }), expect.objectContaining({ id: html.id })]);
  expect(requests[1]?.url).toContain('k=100');
  await expect(search(101)).rejects.toThrow('Unsupported');
  await expect(search()).rejects.toThrow('Unsupported');
  expect(requests.every(r => !r.body)).toBe(true);
});

test('the consent sheet can stay open beyond the old SDK timeout and resolve exactly once', async () => {
  jest.useFakeTimers();
  const { bridge, host, requests } = setup(false, notes, response(snapshot), response(page()), notes);
  try {
    const read = bridge.request('notes.read', entry.path);
    const opened = bridge.request('app.open', { docId: entry.id });
    await jest.advanceTimersByTimeAsync(61_000);
    expect(host.permission.mock.calls).toEqual([['requested']]);
    expect(host.notice).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    expect(bridge.decide(true)).toBe(true);
    expect(bridge.decide(false)).toBe(false);
    await expect(read).resolves.toBe(content);
    await expect(opened).resolves.toBeNull();
    expect(host.permission.mock.calls).toEqual([['requested'], ['allowed']]);
  } finally {
    bridge.close();
    jest.useRealTimers();
  }
});

test('closing or expiring a prompt cancels pending reads and ignores late taps', async () => {
  jest.useFakeTimers();
  try {
    for (const expire of [true, false]) {
      const { bridge, host, requests } = setup();
      const pending = bridge.request('notes.read', entry.path).catch(error => error.message);
      if (expire) await jest.advanceTimersByTimeAsync(300_000);
      else bridge.close();
      expect(await pending).toContain(expire ? 'unavailable' : 'closed');
      expect(bridge.decide(true)).toBe(false);
      expect(host.permission).not.toHaveBeenCalledWith('allowed');
      expect(host.permission).not.toHaveBeenCalledWith('denied');
      expect(requests).toHaveLength(0);
      bridge.close();
    }
  } finally {
    jest.useRealTimers();
  }
});

test('one bounded prompt is shared without using the network slots', async () => {
  const { bridge, host, requests } = setup();
  const pending = Array.from({ length: 36 }, () =>
    bridge.request('notes.read', entry.path).catch((error: Error) => error.message));
  await expect(bridge.request('notes.read', entry.path)).rejects.toThrow('unavailable');
  expect(host.permission).toHaveBeenCalledTimes(1);
  await expect(bridge.request('vault.info')).resolves.toMatchObject({ name: data.vault.name });
  bridge.decide(false);
  expect(await Promise.all(pending)).toEqual(Array(36).fill('Permission denied'));
  expect(requests).toHaveLength(0);
  bridge.close();
});

test('the load limit spans closed pages until stalled work stops, with a single deadline from arrival', async () => {
  jest.useFakeTimers();
  try {
    const scope = new AbortController();
    const stalled: ((v: number) => void)[] = [];
    const run = jest.fn(() => new Promise<number>(resolve => { stalled.push(resolve); }));
    const errors: string[] = [];
    const tasks = Array.from({ length: 100 }, () => schedule(scope.signal, run).catch(e => errors.push(e.message)));
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(4);
    expect(errors.filter(e => e.includes('busy'))).toHaveLength(64);
    await jest.advanceTimersByTimeAsync(14000);
    await Promise.all(tasks);
    expect(errors.filter(e => e.includes('timed out'))).toHaveLength(36);
    expect(run).toHaveBeenCalledTimes(4);
    scope.abort();
    const next = jest.fn(async () => 'done');
    const fresh = schedule(new AbortController().signal, next);
    expect(next).not.toHaveBeenCalled();
    stalled.forEach(done => done(0));
    await expect(fresh).resolves.toBe('done');
  } finally { jest.useRealTimers(); }
});

test('101 authorized notes and files preserve the default first 50, without guessing past the server cap', async () => {
  const docs = Array.from({ length: 101 }, (_, i) => ({
    ...entry, id: 'n' + i, path: 'Folder/n' + i + '.md', name: 'n' + i + '.md',
  }));
  const items = [html, ...docs];
  const all = response({ notes: items.map(doc => ({ id: doc.id, rel_path: doc.path })) });
  const hits = response({ results: [
    { kind: 'file', docId: 'file-1' },
    ...docs.slice(0, 99).map(doc => ({ kind: 'note', docId: doc.id, relPath: doc.path, title: doc.name, snippet: 'hit' })),
  ] });
  const { host, requests } = setup(false, all, hits, all, all, hits, all);
  const bridge = new Bridge({ ...host, data: { ...data, entries: items } });
  const result = bridge.request('notes.search', { q: 'hit' });
  bridge.decide(true);
  await expect(result).resolves.toHaveLength(50);
  const ranked = await result as { id: string }[];
  expect(ranked.map(r => r.id)).toEqual(docs.slice(0, 50).map(doc => doc.id));
  await expect(bridge.request('notes.search', { q: 'hit', limit: 101 })).rejects.toThrow('Unsupported');
  expect(requests.every(r => !r.body)).toBe(true);
});

test('page version changes and access changes during a graph query both prevent disclosure', async () => {
  const changed = response({ notes: [{ ...rows[0], updated_at: '2026-06-01T00:00:00Z' }, rows[1]] });
  const { host, requests } = setup(false, changed);
  const bridge = new Bridge({ ...host, entry: { ...html, updatedAt: 1000 } });
  const read = bridge.request('notes.read', entry.path);
  bridge.decide(true);
  await expect(read).rejects.toThrow('closed');
  expect(requests).toHaveLength(1);
  expect(host.invalidate).toHaveBeenCalledWith('access');
  expect(host.onAccessError).not.toHaveBeenCalled();

  const other = setup(false, notes, response({ links: [{ fromDoc: entry.id, toDocId: html.id }] }),
    response({ notes: [rows[0]] }));
  const graph = other.bridge.request('graph.edges');
  other.bridge.decide(true);
  await expect(graph).rejects.toThrow('closed');
  expect(other.host.invalidate).toHaveBeenCalledWith('access');
  expect(other.host.onAccessError).toHaveBeenCalledWith(expect.objectContaining({ kind: 'denied' }), [entry]);
});

test('closing while permissions are in flight aborts the shared listing and all waiters', async () => {
  const { bridge, host, requests } = setup();
  let started!: (signal: AbortSignal) => void;
  const checkout = new Promise<AbortSignal>(resolve => { started = resolve; });
  const list = jest.spyOn(host.client, 'list').mockImplementation((_name, _vault, _after, signal) =>
    new Promise(resolve => {
      started(signal);
      signal.addEventListener('abort', () => resolve({ notes: rows }));
    }));
  const callers = Array.from({ length: 8 }, () => bridge.request('app.open', entry.path).catch((e: Error) => e.message));
  bridge.decide(true);
  const signal = await checkout;
  bridge.close();
  expect(signal.aborted).toBe(true);
  expect(await Promise.all(callers)).toEqual(Array(8).fill('Dashboard closed'));
  expect(list).toHaveBeenCalledTimes(1);
  expect(requests).toHaveLength(0);
  expect(host.open).not.toHaveBeenCalled();
});

test('Android dashboards receive the correct platform without exposing the account', async () => {
  const { host, requests } = setup(true);
  const bridge = new Bridge({ ...host, platform: 'android' });
  expect(await bridge.request('vault.info')).toMatchObject({ platform: 'android', user: null });
  await expect(bridge.request('notes.read', { path: entry.path })).rejects.toThrow();
  expect(requests).toHaveLength(0);
});
