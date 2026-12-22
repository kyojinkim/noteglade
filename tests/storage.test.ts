import {
  clearAccount, hasAsset, markAccountPending, openSaved, openVerified, putItem, readAsset, readSaved,
  savedItems, searchSaved, setPending, unpin,
} from '../src/storage/library';

const mockOffline = jest.fn<Promise<string>, [string]>();
const mockRead = jest.fn<Promise<string>, [string]>();
jest.mock('expo', () => ({ requireNativeModule: () => ({ offline: mockOffline, readAsset: mockRead }) }));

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
  await setPending(scope, entry);
  await unpin(scope, entry);
  await markAccountPending(scope);
  await clearAccount(scope);
  const account = { account: 'me', base: 'https://example.invalid/personal' };
  expect(mockOffline.mock.calls.map(([text]) => JSON.parse(text))).toEqual([
    { op: 'items', ...account, vault: 'vault' },
    { op: 'pending', ...account, vault: 'vault', entry },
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
  mockRead.mockRejectedValueOnce({ code: 'LIMIT' });
  await expect(readSaved(scope, entry)).rejects.toMatchObject({ kind: 'missing' });
  await expect(openSaved(scope, entry, 'img/a.png')).rejects.toMatchObject({ kind: 'integrity' });
  await expect(searchSaved(scope, 'text')).rejects.toMatchObject({ kind: 'storage' });
  await expect(readAsset('bad')).rejects.toMatchObject({ kind: 'limit' });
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
