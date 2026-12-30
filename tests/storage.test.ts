import {
  approvedDashboards, clearAccount, clearVault, dashboardApproval, hasAsset, markAccountPending, markPending, openSaved, openVerified, putItem, readAsset, readSaved,
  removeItem, revokeAsset, savedItems, savedVaults, searchSaved, setPending, unpin,
} from '../src/storage/library';

const mockOffline = jest.fn<Promise<string>, [string]>();
const mockRead = jest.fn<Promise<string>, [string]>();
const mockDiscard = jest.fn(async () => {});
const mockRequest = jest.fn();
// The file that keeps refusals for the next start.
let mockOwed = '';
const mockReadOwed = jest.fn(async () => mockOwed), mockWriteOwed = jest.fn(async (text: string) => { mockOwed = text; });
jest.mock('expo', () => ({ requireNativeModule: () => ({
  request: (...args: unknown[]) => mockRequest(...args), offline: mockOffline, readAsset: mockRead, discard: mockDiscard, readOwed: () => mockReadOwed(), writeOwed: (text: string) => mockWriteOwed(text),
}) }));

const scope = {
  base: 'https://example.invalid/personal///', account: 'me', vault: 'vault', token: 'secret', email: 'me@example.invalid',
};
const entry = { id: '1', kind: 'note' as const, path: 'Travel/Page.HTML', name: 'Page.HTML' };

beforeEach(() => {
  mockOffline.mockReset().mockResolvedValue('null');
  mockRead.mockReset().mockResolvedValue('AA==');
});

it('normalizes the server path and never sends session data to storage', async () => {
  mockOffline.mockResolvedValueOnce('[]');
  expect(await savedItems(scope)).toEqual([]);
  await setPending(scope, 'note', [entry.id]);
  await unpin(scope, entry);
  await markAccountPending(scope);
  await clearAccount(scope);
  const account = { account: 'me', base: 'https://example.invalid/personal' };
  expect(mockOffline.mock.calls.map(([text]) => JSON.parse(text))).toEqual([
    { op: 'items', ...account, vault: 'vault' },
    { op: 'pending', ...account, vault: 'vault', kind: 'note', ids: [entry.id] },
    { op: 'unpin', ...account, vault: 'vault', entry },
    { op: 'pendingAccount', ...account },
    { op: 'clearAccount', ...account },
  ]);
});

it('indexes static HTML while preserving source and blocking script, template and hidden text', async () => {
  const html = '<head><title>title</title><style>.black{color:red}</style></head>' +
    '<body><article>Voyagé&nbsp;plán <b>Genève</b></article><p hidden>hidden</p><template>template</template>' +
    '<sCrIpT>globalThis.injected = 1; window.fetch("secret")</sCrIpT><iframe>iframe</iframe><!--comment--></body>';
  await putItem(scope, entry, html, [], 100, false, true);
  await putItem(scope, entry, html, [], 200, false, false);
  const requests = mockOffline.mock.calls.map(([text]) => JSON.parse(text));
  expect(requests[0]).toMatchObject({ content: html, htmlText: 'Voyagé plán Genève', pinned: true });
  expect(requests[1]).not.toHaveProperty('htmlText');
  expect(globalThis).not.toHaveProperty('injected');
});

it('tells a download that found no space from another failure', async () => {
  const { transfer } = jest.requireActual<typeof import('../src/platform/io')>('../src/platform/io');
  const load = () => transfer({ url: 'https://example.invalid' } as never, new AbortController().signal);
  for (const [code, kind] of [['FULL', 'full'], ['STORAGE', 'storage'], ['OTHER', 'network']] as const) {
    mockRequest.mockRejectedValueOnce({ code });
    await expect(load()).rejects.toMatchObject({ kind });
  }
});

it('keeps online reuse bound to digest, relative path and kind', async () => {
  mockOffline.mockResolvedValueOnce('true').mockResolvedValueOnce('"handle"');
  const digest = '0'.repeat(64);
  expect(await hasAsset(scope, 'blob', digest, 'img/a.png')).toBe(true);
  expect(await openVerified(scope, 'blob', digest, 'img/a.png', 'image')).toBe('handle');
  expect(JSON.parse(mockOffline.mock.calls[1]![0])).toMatchObject({
    op: 'openVerified', blob: 'blob', digest, path: 'img/a.png', kind: 'image',
  });
  expect(await readAsset('handle')).toBe('AA==');
  expect(mockRead).toHaveBeenCalledWith('handle');
});

it('maps missing and corrupt data to reader errors without exposing native messages', async () => {
  mockOffline.mockRejectedValueOnce({ code: 'MISSING' }).mockRejectedValueOnce({ code: 'INTEGRITY' })
    .mockResolvedValueOnce('invalid response');
  mockRead.mockRejectedValueOnce({ code: 'LIMIT' }).mockRejectedValueOnce({ code: 'FULL' });
  await expect(readSaved(scope, entry)).rejects.toMatchObject({ kind: 'missing' });
  await expect(openSaved(scope, entry, 'img/a.png')).rejects.toMatchObject({ kind: 'integrity' });
  await expect(searchSaved(scope, 'text')).rejects.toMatchObject({ kind: 'storage' });
  await expect(readAsset('bad')).rejects.toMatchObject({ kind: 'limit' });
  await expect(readAsset('large')).rejects.toMatchObject({ kind: 'full' });
});

it('audits missing images on old long notes without reading pending or refreshed copies', async () => {
  const item = { entry: { ...entry, path: 'old.md' }, assets: [], partial: false, pending: false };
  const content = '- [ ] item\n'.repeat(1100) + '\n![](attachments/p.png)';
  mockOffline.mockResolvedValueOnce(JSON.stringify([
    item, { ...item, pending: true }, { ...item, entry: { ...item.entry, longNoteAssets: true } },
    { ...item, assets: [{ path: 'attachments/p.png' }] }, item,
  ])).mockResolvedValueOnce(JSON.stringify({ content })).mockResolvedValueOnce('null')
    .mockResolvedValueOnce(JSON.stringify({ content })).mockResolvedValueOnce('null')
    .mockResolvedValueOnce(JSON.stringify({ content: content.replace('![](attachments/p.png)', '![[p.png]]') }));
  expect((await savedItems(scope)).map(row => row.partial)).toEqual([true, false, false, false, true]);
  expect(mockOffline.mock.calls.map(([raw]) => JSON.parse(raw).op)).toEqual([
    'items', 'auditRead', 'auditResult', 'auditRead', 'auditResult', 'auditRead', 'auditResult',
  ]);
});

it('finishes the legacy audit when a concurrent removal invalidates the first entry', async () => {
  const old = { entry: { ...entry, path: 'old.md' }, checkedAt: 1, assets: [], partial: false, pending: false };
  const next = { ...old, entry: { ...old.entry, id: '2', path: 'next.md' } };
  const updated = { ...next, partial: true, entry: { ...next.entry, longNoteAssets: false } };
  mockOffline.mockResolvedValueOnce(JSON.stringify([old, next])).mockRejectedValueOnce({ code: 'MISSING' })
    .mockResolvedValueOnce(JSON.stringify({ content: '- [ ] task\n'.repeat(1100) + '\n![[p.png]]' }))
    .mockResolvedValueOnce('null').mockResolvedValueOnce(JSON.stringify([updated]));
  expect(await savedItems(scope)).toEqual([updated]);
  expect(JSON.parse(mockOffline.mock.calls[3]![0])).toMatchObject({ op: 'auditResult', entry: next.entry, partial: true });
});

describe('a refusal that a full disk does not let this phone store', () => {
  const other = { ...entry, id: '2' }, photo = { kind: 'file' as const, id: 'photo', path: 'Photo.png', name: 'Photo.png' };
  const asset = { path: photo.path, blob: 'last', digest: 'a'.repeat(64), size: 1, kind: 'image' as const, file: photo.id };
  const item = (saved: object, assets: object[] = []) => ({ entry: { ...saved, longNoteAssets: true }, checkedAt: 1, bytes: 1, partial: false, pending: false, assets });
  const writes = ['pending', 'pendingAll', 'pendingAccount', 'clearVault', 'revokeAsset', 'put'];
  const sent = () => mockOffline.mock.calls.map(([text]) => JSON.parse(text)).filter(({ op }) => writes.includes(op)).map(({ op }) => op);
  let full: boolean | string = true;
  beforeEach(() => {
    full = true;
    mockDiscard.mockClear();
    mockOffline.mockImplementation(async text => {
      const { op, entry } = JSON.parse(text);
      if (full === op || (full === true && writes.includes(op))) throw Object.assign(new Error('disk full'), { code: 'FULL' });
      return JSON.stringify({
        items: [item(entry ?? { ...other, id: '1' }), item(other, [asset]), item(photo, [asset])], vaults: [{ id: 'vault', name: 'A' }, { id: 'second', name: 'B' }],
        dashboards: [{ id: 'plan', path: 'Plan.html' }], dashboardApproval: { id: 'plan', path: 'Plan.html', digest: 'd', scripts: [] },
        read: { content: 'text', path: 'x', checkedAt: 1, assets: [{ path: photo.path, file: photo.id }] }, open: { handle: 'copy', blob: 'last', digest: asset.digest, file: photo.id }, search: [entry ?? other, photo],
      }[op as string] ?? null);
    });
  });
  // What is still owed must not reach the next test.
  afterEach(async () => { full = false; await clearAccount(scope); });
  const hidden = async (at = scope) => (await savedItems(at)).filter(row => row.pending).map(row => row.entry.id);

  it('hides that document and no other one, until it can be stored', async () => {
    await setPending(scope, 'note', ['1']);
    expect(await hidden()).toEqual(['1']);
    await expect(readSaved(scope, entry)).rejects.toMatchObject({ kind: 'missing' });
    await expect(readSaved(scope, other)).resolves.toMatchObject({ content: 'text' });
    expect(await hidden({ ...scope, vault: 'second' })).toEqual([]);
    expect(await hidden({ ...scope, account: 'you' })).toEqual([]);
    await setPending(scope, 'file', ['2']);
    expect(await hidden()).toEqual(['1']);
    // A new copy would be readable, although the older refusal is not stored yet.
    full = 'pending';
    await expect(putItem(scope, other, 'text', [], 1, false, true)).rejects.toMatchObject({ kind: 'full' });
    full = false;
    mockOffline.mockClear();
    await Promise.all([putItem(scope, entry, 'text', [], 1, false, true), putItem(scope, other, 'text', [], 1, false, true)]);
    expect(sent()).toEqual(['pending', 'pending', 'put', 'put']);
    await expect(readSaved(scope, entry)).resolves.toMatchObject({ content: 'text' });
  });

  it.each([
    ['a file', () => setPending(scope, 'file', ['photo'])], ['a version', () => revokeAsset(scope, 'last')],
  ])('hides %s also in the notes that show it', async (_, refuse) => {
    await refuse();
    const items = await savedItems(scope);
    expect(items.map(row => [row.entry.id, row.pending, row.partial, row.assets.map(row => row.pending)])).toEqual(
      [['1', false, false, []], ['2', false, true, [true]], ['photo', true, true, [true]]]);
    await expect(openSaved(scope, other, photo.path)).rejects.toMatchObject({ kind: 'missing' });
    expect(mockDiscard.mock.calls).toEqual([['copy']]);
    // The text of a note names the file without its version, so it follows the list of copies.
    await expect(readSaved(scope, other)).resolves.toMatchObject({ content: 'text', assets: [{ path: photo.path, pending: true }] });
    expect((await readSaved(scope, entry)).assets).toEqual([{ path: photo.path, file: photo.id }]);
    expect((await readSaved({ ...scope, vault: 'second' }, other)).assets).toEqual([{ path: photo.path, file: photo.id }]);
    // The search of the storage still finds the file.
    expect(await searchSaved(scope, 'photo')).toEqual([other]);
    expect((await savedVaults(scope)).map(vault => vault.id)).toEqual(['vault', 'second']);
  });

  it('leaves no vault to choose whose last document it took', async () => {
    const store = mockOffline.getMockImplementation()!;
    mockOffline.mockImplementation(async text => {
      const { op, vault } = JSON.parse(text);
      return op === 'items' ? JSON.stringify(vault === 'vault' ? [item(photo, [asset])] : [item(other)]) : store(text);
    });
    expect((await savedVaults(scope)).map(vault => vault.id)).toEqual(['vault', 'second']);
    await revokeAsset(scope, 'last');
    expect((await savedVaults(scope)).map(vault => vault.id)).toEqual(['second']);
    expect((await savedVaults({ ...scope, account: 'you' })).map(vault => vault.id)).toEqual(['vault', 'second']);
  });

  it.each([
    ['a vault', () => markPending(scope), ['second']], ['a membership', () => clearVault(scope), ['second']],
    ['an account', () => markAccountPending(scope), []],
  ])('hides all copies of %s', async (_, refuse, left) => {
    await refuse();
    expect(await hidden()).toEqual(['1', '2', 'photo']);
    expect(await searchSaved(scope, 'page')).toEqual([]);
    expect((await savedVaults(scope)).map(vault => vault.id)).toEqual(left);
  });

  it('takes the approvals of the pages of a vault that is to be deleted, and of no other vault', async () => {
    await markPending(scope);
    expect(await approvedDashboards(scope)).toHaveLength(1);
    await clearVault(scope);
    expect(await approvedDashboards(scope)).toEqual([]);
    expect(await dashboardApproval(scope, 'plan')).toBeNull();
    expect(await approvedDashboards({ ...scope, vault: 'second' })).toHaveLength(1);
    expect(await dashboardApproval({ ...scope, account: 'you' }, 'plan')).not.toBeNull();
  });

  it('lets no file go before the command that names it, which waits for the refusal', async () => {
    await setPending(scope, 'note', ['1']);
    full = false;
    const order: string[] = [];
    const store = mockOffline.getMockImplementation()!;
    mockOffline.mockImplementation(async text => { order.push(JSON.parse(text).op); return store(text); });
    mockDiscard.mockImplementation(async () => { order.push('discard'); });
    // The viewer closes right after it asked to save its file.
    const { discard } = jest.requireActual<typeof import('../src/platform/io')>('../src/platform/io');
    const put = putItem(scope, photo, null, [{ ...asset, handle: 'shown' } as never], 1, false, true);
    await Promise.all([put, discard('shown')]);
    expect(order).toEqual(['pending', 'put', 'discard']);
    mockDiscard.mockReset();
  });

  describe('and then the app starts again', () => {
    const restart = () => {
      let next!: typeof import('../src/storage/library');
      jest.isolateModules(() => { next = jest.requireActual('../src/storage/library'); });
      return next;
    };
    const putItemOf = (next: ReturnType<typeof restart>) => next.putItem(scope, other, 'text', [], 1, false, true);
    const after = async ({ savedItems }: ReturnType<typeof restart>, at = scope) =>
      (await savedItems(at)).filter(row => row.pending).map(row => row.entry.id);

    it('still hides the document, until the refusal is stored', async () => {
      await setPending(scope, 'note', ['1']);
      const second = restart();
      expect(await after(second)).toEqual(['1']);
      await second.setPending(scope, 'note', ['2']);
      expect(await after(restart())).toEqual(['1', '2']);
      full = false;
      mockOffline.mockClear();
      expect(await after(restart())).toEqual([]);
      expect(sent()).toEqual(['pending', 'pending']);
      mockOffline.mockClear();
      await after(restart());
      expect(sent()).toEqual([]);
    });

    it('forgets it when the account leaves this phone', async () => {
      await setPending(scope, 'note', ['1']);
      await restart().clearAccount(scope);
      expect(await after(restart())).toEqual([]);
    });

    it('hides the whole vault when there are too many documents to name', async () => {
      await setPending(scope, 'note', Array.from({ length: 10_000 }, (_, i) => `document-${i}-of-the-vault`));
      expect(await hidden()).toEqual([]);
      expect(mockOwed.length).toBeLessThan(1000);
      const next = restart();
      expect(await after(next)).toEqual(['1', '2', 'photo']);
      expect(await after(next, { ...scope, vault: 'second' })).toEqual([]);
    });

    it('hides everything when the file is damaged, and shows nothing while it cannot be read', async () => {
      await setPending(scope, 'note', ['1']);
      mockOwed = mockOwed.slice(4);
      expect(await after(restart())).toEqual(['1', '2', 'photo']);
      await setPending(scope, 'note', ['2']);
      const before = mockOwed, next = restart();
      mockReadOwed.mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error());
      await expect(next.savedItems(scope)).rejects.toMatchObject({ kind: 'storage' });
      await next.setPending(scope, 'file', ['photo']);
      expect(mockOwed).toBe(before);
      expect(await after(next)).toEqual(['1', '2', 'photo']);
      expect(JSON.parse(mockOwed)).toHaveLength(3);
    });

    it('still lets copies and the account go while the file cannot be read', async () => {
      const next = restart();
      full = false;
      mockReadOwed.mockRejectedValue(new Error());
      mockOffline.mockClear();
      await next.removeItem(scope, entry);
      await next.unpin(scope, entry);
      await next.knownVaultIds(scope);
      await next.clearAccount(scope);
      expect(mockOffline.mock.calls.map(([text]) => JSON.parse(text).op)).toEqual(['remove', 'unpin', 'vaultIds', 'clearAccount']);
      for (const work of [next.savedVaults(scope), next.readSaved(scope, entry), putItemOf(next)]) await expect(work).rejects.toMatchObject({ kind: 'storage' });
      expect(mockOffline).toHaveBeenCalledTimes(4);
      mockReadOwed.mockReset().mockImplementation(async () => mockOwed);
    });

    it('hides every account when the file is damaged', async () => {
      await setPending(scope, 'note', ['1']);
      mockOwed = mockOwed.slice(4);
      const next = restart(), second = { ...scope, account: 'you' };
      expect(await after(next, second)).toEqual(['1', '2', 'photo']);
      await next.clearAccount(second);
      expect(await after(next)).toEqual(['1', '2', 'photo']);
    });

    it('tries a refusal also when the file cannot be read', async () => {
      const next = restart();
      full = false;
      mockReadOwed.mockRejectedValueOnce(new Error());
      mockOffline.mockClear();
      await next.setPending(scope, 'note', ['1']);
      expect(sent()).toEqual(['pending']);
    });
  });

  it('keeps the order of the commands that come while it is stored', async () => {
    await setPending(scope, 'note', ['1']);
    full = false;
    let end!: () => void;
    mockWriteOwed.mockImplementationOnce(() => new Promise<void>(resolve => { end = resolve; }));
    mockOffline.mockClear();
    const put = putItem(scope, other, 'text', [], 1, false, true);
    while (!end) await Promise.resolve();
    // The older refusal is stored, but its file still names it. This one is about the copy that waits.
    const refusal = setPending(scope, 'note', ['2']);
    end();
    await Promise.all([put, refusal]);
    expect(sent()).toEqual(['pending', 'put', 'pending']);
  });

  it('lets no copy overtake a refusal that then fails, nor the end of an account', async () => {
    const put = () => putItem(scope, other, 'text', [], 1, false, true);
    let fail!: () => void;
    full = false;
    mockOffline.mockClear();
    mockOffline.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(Object.assign(new Error(), { code: 'FULL' })); }));
    const refusal = clearVault(scope), copy = put();
    await new Promise(resolve => setImmediate(resolve));
    expect(sent()).toEqual(['clearVault']);
    fail();
    await Promise.all([refusal, copy]);
    expect(sent()).toEqual(['clearVault', 'clearVault', 'put']);
    full = true;
    await clearVault(scope);
    full = false;
    mockOffline.mockClear();
    mockWriteOwed.mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error());
    const [, stored] = await Promise.allSettled([clearAccount(scope), put()]);
    expect(stored.status).toBe('rejected');
    expect(sent()).toEqual([]);
  });

  it('lists an older copy as it is when the result of its check cannot be stored', async () => {
    full = 'auditResult';
    const store = mockOffline.getMockImplementation()!;
    mockOffline.mockImplementation(async text => {
      const { op } = JSON.parse(text);
      if (op === 'items') return JSON.stringify([{ ...item(entry), entry }]);
      return op === 'auditRead' ? JSON.stringify({ content: 'text' }) : store(text);
    });
    expect(await savedItems(scope)).toMatchObject([{ partial: false, pending: false }]);
  });

  it('stores no new copy while the file still names what is done', async () => {
    await clearVault(scope);
    full = false;
    mockWriteOwed.mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error());
    mockOffline.mockClear();
    await expect(putItem(scope, other, 'text', [], 1, false, true)).rejects.toMatchObject({ kind: 'storage' });
    // Reading and a new refusal do not wait for that.
    await expect(readSaved(scope, other)).resolves.toMatchObject({ content: 'text' });
    await putItem(scope, other, 'text', [], 1, false, true);
    expect(JSON.parse(mockOwed)).toEqual([]);
    expect(sent()).toEqual(['clearVault', 'put']);
  });

  it('lets the reader remove a copy to make room, and tries a new refusal', async () => {
    await setPending(scope, 'note', ['1']);
    full = 'pending';
    mockOffline.mockClear();
    await removeItem(scope, other);
    await unpin(scope, other);
    await clearVault(scope);
    expect(sent()).toContain('clearVault');
    expect(JSON.parse(mockOwed)).toMatchObject([{ op: 'pending', ids: ['1'] }]);
  });

  it('hides the whole account when even its vaults are too many for the file', async () => {
    for (let i = 0; i < 1300; i++) void revokeAsset(scope, `${i}`.padEnd(200, 'x'));
    await revokeAsset(scope, 'last');
    expect(JSON.parse(mockOwed)).toEqual([{ op: 'pendingAccount', base: 'https://example.invalid/personal', account: 'me' }]);
  });

  it('ends when nothing is left of it on this phone', async () => {
    await setPending(scope, 'note', ['1']);
    const store = mockOffline.getMockImplementation()!;
    mockOffline.mockImplementation(async text => {
      if (JSON.parse(text).op === 'pending') throw Object.assign(new Error(), { code: 'MISSING' });
      return store(text);
    });
    expect(await hidden()).toEqual([]);
  });
});
