import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { expo } from '../app.json';
import { Connect, SignIn, VaultChooser } from '../src/screens/Connect';
import { Settings } from '../src/screens/Settings';
import { HomeChooser } from '../src/screens/VaultTabs';
import { CLOUD } from '../src/server/client';
import { Reader } from '../src/viewers/Reader';
import { bookmark, resume, compile, preview, source as original } from '../src/viewers/blocks';
import type { Entry } from '../src/server/catalog';
import type { Kept, Target } from '../src/viewers/links';
import { embedded } from '../src/reader/assets';
import { chooseReturnLimit } from '../src/storage/secrets';
import { base, data, entry, mockServer, page, response, snapshot } from './fixtures';

jest.mock('../src/platform/io', () => ({ discard: jest.fn(() => Promise.resolve()), thumbnail: jest.fn(async () => null) }));
jest.mock('../src/storage/library', () => ({ searchSaved: jest.fn() }));
jest.mock('../src/storage/secrets', () => ({ returnLimit: jest.fn(async () => '8h'), chooseReturnLimit: jest.fn(async () => {}) }));
jest.mock('../src/dashboard/Surface', () => ({ Surface: () => null }));

const view = (name = 'ReaderScreenView') => screen.getByTestId(name);
const value = (name?: string) => JSON.parse(view(name).props.page);
const send = (action: string, item = '', detail = '', name?: string) =>
  fireEvent(view(name), 'onScreenAction', { nativeEvent: { action, value: item, detail } });
const sheet = (action: string, item = '') => send(action, item, '', 'ReaderSheetView');
const note = (action: string, item = '') =>
  fireEvent(view('ReaderNoteView'), 'onNoteAction', { nativeEvent: { action, value: item } });
const paths = (targets: Target[]) => targets.map(target => target.path);
const credentials = { base, account: 'a', email: 'reader@example.org', token: 'test-token' };

test('server and sign-in forms submit once and never show a password or token', async () => {
  const probe = jest.fn(), login = jest.fn(), back = jest.fn();
  await render(<Connect busy={false} probe={probe} initial={base} />);
  expect(value()).toMatchObject({ kind: 'connect', initial: base, cloud: false });
  await send('server', 'https://other.example.org');
  await send('cloud');
  expect(probe.mock.calls).toEqual([['https://other.example.org'], [CLOUD]]);
  await screen.rerender(<Connect busy probe={probe} initial={base} />);
  await send('server', base);
  expect(probe).toHaveBeenCalledTimes(2);

  const props = { server: { base, features: [] }, login, back, email: credentials.email, expired: true };
  await screen.rerender(<SignIn busy={false} {...props} />);
  await send('signIn', credentials.email, 'synthetic-password');
  expect(login).toHaveBeenCalledWith(credentials.email, 'synthetic-password');
  expect(view().props.page).not.toContain('synthetic-password');
  expect(value()).toMatchObject({ kind: 'signIn', expired: true, host: base.slice(8) });
});

test('the vault list opens only a listed vault and returns from the current one', async () => {
  const open = jest.fn(), back = jest.fn();
  const props = { credentials, options: [data.vault, { id: 'work', name: 'Work', org: 'org' }], open, back,
    signOut: jest.fn(), reload: jest.fn(), currentId: data.vault.id };
  await render(<VaultChooser busy={false} {...props} />);
  expect(view().props.page).not.toContain('test-token');
  await send('open', 'unknown');
  await send('open', data.vault.id);
  expect(open).not.toHaveBeenCalled();
  expect(back).toHaveBeenCalledTimes(1);
  await send('open', 'work');
  expect(open).toHaveBeenCalledWith(props.options[1]);
  await screen.rerender(<VaultChooser busy {...props} />);
  await send('open', 'work');
  expect(open).toHaveBeenCalledTimes(1);
});

test('settings change in place, revoke a listed dashboard and leave the tab as asked', async () => {
  const approvals = { list: jest.fn(async () => [{ id: 'page', path: 'Old/Plan.html' }]), forget: jest.fn(async () => {}) };
  const calls: string[] = [];
  const log = (name: string) => () => { calls.push(name); };
  const change = jest.fn();
  await render(<Settings approvals={approvals as never} data={data} personal={false} recentCount={2}
    credentials={credentials} home={entry} downloads={{ allowed: true, usage: '3 KB', change, view: log('saved') }}
    chooseHome={log('home')} resetHome={log('reset')} switchVault={log('switch')}
    refresh={log('refresh')} signOut={log('signOut')} clearHistory={log('clear')} />);
  await waitFor(() => expect(value().access).toBe('ready'));
  expect(value()).toMatchObject({ kind: 'settings', recent: 2, dashboards: [{ title: 'Plan.html' }], home: 'Réunion', personal: false,
    vault: data.vault.name, host: base.slice(8), cloud: false, version: expo.name + ' · ' + expo.version });
  expect(view().props.page).not.toContain('test-token');
  await send('downloads', 'off');
  expect(change).toHaveBeenCalledWith(false);
  expect(value().returning).toMatchObject({ limit: '8h', choices: [{ id: 'never' }, { id: '1h' }, { id: '8h' }, { id: '1d' }, { id: 'always' }] });
  await send('return', 'sometimes');
  expect(chooseReturnLimit).not.toHaveBeenCalled();
  await send('return', 'always');
  expect(chooseReturnLimit).toHaveBeenCalledWith(credentials, 'always');
  expect(value().returning).toMatchObject({ limit: 'always', note: 'The app opens the page you were reading.' });
  const failed = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(chooseReturnLimit).mockRejectedValueOnce(new Error('locked'));
  await send('return', 'never');
  await waitFor(() => expect(failed).toHaveBeenCalled());
  expect(value().returning.limit).toBe('always');
  failed.mockRestore();
  await send('clear');
  await send('revoke', 'other');
  expect(approvals.forget).not.toHaveBeenCalled();
  await send('revoke', 'page');
  await waitFor(() => expect(value().dashboards).toEqual([]));
  expect(calls).toEqual(['clear']);
  await send('signOut');
  expect(calls).toEqual(['clear', 'signOut']);
});

test('a native note opens resolved links, changes its text size and loads images on demand', async () => {
  const server = mockServer(response(snapshot), response(page()), response({ blobs: [] }));
  await render(<Reader data={data} initial={entry} client={server.client} expired={jest.fn()} close={jest.fn()} />);
  await waitFor(() => expect(value('ReaderNoteView').loading).toBe(false));
  const blocks = JSON.parse(view('ReaderNoteView').props.blocks);
  expect(blocks.map((block: { kind: string }) => block.kind)).toEqual(['text', 'image', 'link']);
  // Vault paths stay in TypeScript.
  expect(view('ReaderNoteView').props.blocks).not.toContain('attachments/');
  expect(server.requests).toHaveLength(2);
  await note('load', '7');
  expect(server.requests).toHaveLength(2);
  await note('load', '0');
  await waitFor(() => expect(value('ReaderNoteView').images[0].error).toBeTruthy());
  expect(server.requests).toHaveLength(3);

  await note('options');
  expect(value('ReaderSheetView').kind).toBe('choices');
  await sheet('choose', 'Text size');
  expect(value('ReaderSheetView').title).toBe('Text size');
  await sheet('choose', 'Large');
  expect(value('ReaderNoteView').fontSize).toBe(21);
  expect(screen.queryByTestId('ReaderSheetView')).toBeNull();
  await note('full');
  expect(value('ReaderNoteView').full).toBe(true);
  await send('done');
  expect(value('ReaderNoteView').full).toBe(false);
});

test('choosing Home searches within notes and ignores files and unknown items', async () => {
  const open = jest.fn(), back = jest.fn();
  const server = mockServer(response({ results: [{ kind: 'note', docId: entry.id }, { kind: 'file', docId: 'file-1' }] }));
  await render(<HomeChooser active close={back} items={[
    { entry, checkedAt: 1, bytes: 1, partial: true, pending: false, assets: [] }]} library={{ mode: 'chooseHome', data, client: server.client, active: true, recent: [],
    open, reload: jest.fn(), expired: jest.fn(), reset: 0, previews: new Map() }} />);
  expect(value()).toMatchObject({ kind: 'home', title: 'Choose Home', count: 2 });
  expect(JSON.stringify(value())).toContain('"saved":"partial"');
  await send('open', 'file:file-1');
  expect(open).not.toHaveBeenCalled();
  await send('query', 'orchid');
  await waitFor(() => expect(value()).toMatchObject({ loading: false, count: 1 }));
  await send('open', 'note:doc-1');
  expect(open).toHaveBeenCalledWith(entry);
  await send('close');
  expect(back).toHaveBeenCalledTimes(1);
});

test('the block compiler keeps list, quote, table and code structure without losing text', () => {
  const source = '## Plan\n\n1. One\n   - Inner **bold**\n2. Two\n\n> Quoted [note](../Réunion.md)\n\n| A | B |\n|---|---|\n| 1 | `x` |\n\n```\ncode\n```\n\n---\n\n[bad](https://example.org) end';
  const { blocks, links } = compile(source, entry.path, data.entries);
  expect(blocks).toEqual([
    { kind: 'text', heading: 2, runs: [{ text: 'Plan' }] },
    { kind: 'text', depth: 1, marker: '1.', runs: [{ text: 'One' }] },
    { kind: 'text', depth: 2, marker: '•', runs: [{ text: 'Inner ' }, { text: 'bold', bold: true }] },
    { kind: 'text', depth: 1, marker: '2.', runs: [{ text: 'Two' }] },
    { kind: 'text', quote: true, runs: [{ text: 'Quoted ' }, { text: 'note', link: 0 }] },
    { kind: 'table', rows: [[[{ text: 'A' }], [{ text: 'B' }]], [[{ text: '1' }], [{ text: 'x', code: true }]]] },
    { kind: 'code', text: 'code' },
    { kind: 'rule' },
    { kind: 'text', runs: [{ text: 'bad', web: 0 }, { text: ' end' }] },
  ]);
  expect(paths(links)).toEqual(['Réunion.md']);
  const long = Array.from({ length: 30000 }, (_, i) => 'Line ' + i + ' with some filler').join('\n') + '\n' + 'x'.repeat(9000);
  const raw = compile(long, entry.path, data.entries).blocks.slice(1);
  expect(raw.length).toBeGreaterThan(100);
  expect(raw.map(block => block.runs![0]!.text).join('').replace(/\n/g, '')).toBe(long.replace(/\n/g, ''));
});

test('a task shows a box in place of its bullet and its brackets', () => {
  const { blocks } = compile('- [ ] Read [[Réunion]]\n- [x] **Done**\n- [ ]\n- [link] text\n- `[ ]` code\n1. [ ] Step\n\n[ ] Text', entry.path, data.entries);
  expect(blocks).toEqual([
    { kind: 'text', depth: 1, marker: '•', checked: false, runs: [{ text: 'Read ' }, { text: 'Réunion', link: 0 }] },
    { kind: 'text', depth: 1, marker: '•', checked: true, runs: [{ text: 'Done', bold: true }] },
    { kind: 'text', depth: 1, marker: '•', checked: false, runs: [] },
    { kind: 'text', depth: 1, marker: '•', runs: [{ text: '[link] text' }] },
    { kind: 'text', depth: 1, marker: '•', runs: [{ text: '[ ]', code: true }, { text: ' code' }] },
    { kind: 'text', depth: 1, marker: '1.', checked: false, runs: [{ text: 'Step' }] },
    { kind: 'text', runs: [{ text: '[ ] Text' }] },
  ]);
});

test('the copy of a note follows the document that an ordinary link named, like that of [[…]], and an image stays at its path', () => {
  const at = (id: string, name: string) => ({ ...entry, id, name, path: 'Journée/' + name });
  const text = '[One](Before.md) [[Before]] [Gone](Nowhere.md)\n\n![x](Before.png)';
  const photo = { kind: 'file' as const, id: 'photo', name: 'Before.png', path: 'Journée/Before.png' };
  const saved = compile(text, entry.path, [entry, at('target', 'Before.md'), photo]);
  expect(Object.fromEntries(saved.wiki!)).toEqual({
    Before: { path: 'Journée/Before.md', id: 'note:target' }, '|Journée/Before.md': { path: 'Journée/Before.md', id: 'note:target' },
  });
  // The document moved, and another one has its path now. So has the image.
  const now = [entry, at('target', 'Moved.md'), at('other', 'Before.md'), { ...photo, id: 'new' }];
  expect(compile(text, entry.path, now).links.map(link => link.id)).toEqual(['note:other', undefined]);
  const kept = compile(text, entry.path, now, { assets: [{ path: photo.path, file: 'photo' }], wiki: saved.wiki });
  expect(kept.links.map(link => link.id)).toEqual(['note:target', undefined]);
  expect(kept.images.map(image => image.path)).toEqual([photo.path]);
  // A link alone on its line, or in a list, is drawn as a row. It leads to the same document.
  for (const alone of ['[One](Before.md)', '- [One](Before.md)', '[One](Before.md)\n\nSee [One](Before.md)']) {
    const wiki = compile(alone, entry.path, [entry, at('target', 'Before.md')]).wiki;
    expect([...wiki!.keys()]).toEqual(['|Journée/Before.md']);
    expect(compile(alone, entry.path, now, { assets: [], wiki }).links.map(link => link.id)).toEqual(['note:target']);
  }
});

test('only the first text of a list item can make it a task', () => {
  const kinds = (text: string) => compile(text, entry.path, data.entries).blocks
    .map(({ kind, marker, checked, heading, quote }) => ({ kind, marker, checked, heading, quote }));
  expect(kinds('1. [x]\n\n   [Doc](Réunion.md)\n\n# Heading')).toEqual([
    { kind: 'text', marker: '1.', checked: true }, { kind: 'link' }, { kind: 'text', heading: 1 }]);
  expect(kinds('1. [ ]\n\n   [Doc](Réunion.md)\n2. plain')).toEqual([
    { kind: 'text', marker: '1.', checked: false }, { kind: 'link' }, { kind: 'text', marker: '2.' }]);
  expect(kinds('1. ```\n   code\n   ```\n   [x] after')).toEqual([{ kind: 'code', marker: '1.' }, { kind: 'text' }]);
  expect(kinds('1. > [ ] quoted')).toEqual([{ kind: 'text', marker: '1.', quote: true }]);
  expect(kinds('- # [x] title')).toEqual([{ kind: 'text', marker: '•', heading: 1 }]);
  expect(kinds('> - [x] done')).toEqual([{ kind: 'text', marker: '•', checked: true, quote: true }]);
  expect(kinds('- [x] a\n  - [ ] b')).toEqual([
    { kind: 'text', marker: '•', checked: true }, { kind: 'text', marker: '•', checked: false }]);
});

test('a list item shows its number or box before content that is not text', () => {
  const kinds = (text: string) => compile(text, entry.path, data.entries).blocks
    .map(({ kind, marker, checked, runs }) => ({ kind, marker, checked, text: runs?.map(run => run.text).join('') }));
  expect(kinds('1. ```\n   code\n   ```\n   after\n2. next')).toEqual([
    { kind: 'code', marker: '1.' }, { kind: 'text', text: 'after' },
    { kind: 'text', marker: '2.', text: 'next' }]);
  expect(kinds('- [x] ![Phöto](Trip/Photo.png) seen')).toEqual([
    { kind: 'text', marker: '•', checked: true, text: '' }, { kind: 'image' }, { kind: 'text', text: 'seen' }]);
  expect(kinds('- ![Phöto](Trip/Photo.png)')).toEqual([{ kind: 'text', marker: '•', text: '' }, { kind: 'image' }]);
  expect(kinds('- text ![Phöto](Trip/Photo.png)')).toEqual([{ kind: 'text', marker: '•', text: 'text' }, { kind: 'image' }]);
  expect(kinds('1. | a |\n   | - |\n   | b |')).toEqual([{ kind: 'text', marker: '1.', text: '' }, { kind: 'table' }]);
  // A list that starts an item does not take the number of that item.
  expect(kinds('1. - a\n2. b')).toEqual([{ kind: 'text', marker: '1.', text: '' },
    { kind: 'text', marker: '•', text: 'a' }, { kind: 'text', marker: '2.', text: 'b' }]);
  expect(compile('- - a', entry.path, data.entries).blocks.map(block => block.depth)).toEqual([1, 2]);
});

test('text beside an image keeps no space or line break from that side', () => {
  const texts = (text: string) => compile(text, entry.path, data.entries).blocks.map(block => block.runs?.map(run => run.text).join('') ?? block.kind);
  expect(texts('before\n![Phöto](Trip/Photo.png)\nafter')).toEqual(['before', 'image', 'after']);
  // Spaces inside code are part of the code.
  expect(texts('`  b  ` ![Phöto](Trip/Photo.png)')).toEqual([' b ', 'image']);
});

test('every block inside a quote is marked as part of it', () => {
  const quoted = (text: string) => compile(text, entry.path, data.entries).blocks.map(({ kind, quote }) => [kind, quote]);
  expect(quoted('> 1. ```\n>    code\n>    ```\n> ![Phöto](Trip/Photo.png)\n>\n> ---\n\nafter')).toEqual([
    ['code', true], ['image', true], ['rule', true], ['text', undefined]]);
});

test('without a connection a [[link]] never opens a document of the same name in another folder', () => {
  const report = { ...entry, id: 'b', path: 'Work/B/Report.md', name: 'Report.md' };
  const links = (kept?: Kept) => ['[[A/Report]]', '[[B/Report]]', '[[Work/B/Report.md]]', '[[Report]]']
    .map(text => compile(text + ' x', entry.path, [report], kept).links.length);
  expect(links({ assets: [], offline: true })).toEqual([0, 1, 1, 1]);
  // With a connection the list is complete, and Baalda follows the name, also from a saved text.
  expect(links({ assets: [] })).toEqual([1, 1, 1, 1]);
  expect(links()).toEqual([1, 1, 1, 1]);
});

test('![[image]] shows the image, and with another file it is a link', () => {
  const entries = [{ ...entry, id: 'p', path: 'Trip/Photo.png', kind: 'file' as const }, { ...entry, id: 'n', path: 'Trip/Plan.md' }];
  const made = (text: string) => {
    const { blocks, images, links } = compile(text, 'Trip/Now.md', entries);
    return blocks.map(block => block.kind === 'image' ? ['image', images[block.target!]!.path, block.text] :
      block.runs!.map(run => run.missing ? [run.text, null] : run.link === undefined ? run.text : [run.text, links[run.link]!.path]));
  };
  expect(made('1. see ![[Photo.png]] here')).toEqual([['see'], ['image', 'Trip/Photo.png', ''], ['here']]);
  expect(made('![[Photo.png|300]]')).toEqual([['image', 'Trip/Photo.png', '']]);
  expect(made('![[Photo.png|The view]]')).toEqual([['image', 'Trip/Photo.png', 'The view']]);
  // An ordinary Markdown image stays one, even when its text is in brackets.
  expect(made('![[1]](Photo.png)')).toEqual([['image', 'Trip/Photo.png', '[1]']]);
  expect(made('![[Plan]] and ![[Gone.png]]')).toEqual([[['Plan', 'Trip/Plan.md'], ' and ', ['Gone.png', null]]]);
  // A width is not the text of a link.
  expect(made('![[Plan|300]] ![[Gone.png|100x200]] [[Plan|300]]')).toEqual([
    [['Plan', 'Trip/Plan.md'], ' ', ['Gone.png', null], ' ', ['300', 'Trip/Plan.md']]]);
  // Inside a link the image opens that link, and another file is part of the link text.
  const linked = compile('[![[Photo.png]]](Plan.md) [see ![[Plan]] now](Plan.md) [![a](Photo.png)](Plan.md)', 'Trip/Now.md', entries);
  expect(linked.blocks.map(({ kind, link, runs }) => [kind, link, runs?.map(run => [run.text, run.link])])).toEqual([
    ['image', 0, undefined], ['text', undefined, [['see ', 0], ['Plan', 0], [' now', 0]]], ['image', 0, undefined]]);
  expect(paths(linked.links)).toEqual(['Trip/Plan.md']);
  // In a table an image stays in its cell.
  const table = compile('| a | b |\n| - | - |\n| lead ![[Photo.png]] | ![in](Photo.png) and ![out](https://example.com/x.png) |', 'Trip/Now.md', entries);
  expect(table.blocks.map(block => block.kind)).toEqual(['table']);
  expect(table.blocks[0]!.rows![1]).toEqual([[{ text: 'lead' }, { text: '', image: 0 }], [{ text: 'in', image: 0 }, { text: 'and ' }, { text: 'out' }]]);
  expect(made('![alt](Photo.png) \\![[Photo.png]]')).toEqual([['image', 'Trip/Photo.png', 'alt'], ['!', ['Photo.png', 'Trip/Photo.png']]]);
});

test('a space written as an entity stays at the ends of a paragraph', () => {
  expect(compile('&nbsp;&nbsp;indented&nbsp;', entry.path, data.entries).blocks[0]!.runs).toEqual([{ text: '\u00a0\u00a0indented\u00a0' }]);
  expect(compile('a&#32;', entry.path, data.entries).blocks[0]!.runs).toEqual([{ text: 'a ' }]);
});

test('a paragraph after an empty list item is not a task', () => {
  expect(compile('-\n\n[x] not a task', entry.path, data.entries).blocks.map(block => block.checked)).toEqual([undefined, undefined]);
});

test('an image that cannot be shown is the text of the link around it', () => {
  const { blocks, links } = compile('[![map](https://example.com/x.png)](Lisbon.md)', 'Trip/Now.md', data.entries);
  expect(blocks).toEqual([{ kind: 'text', runs: [{ text: 'map', link: 0 }] }]);
  expect(paths(links)).toEqual(['Trip/Lisbon.md']);
});

test('without a connection a missing image of a note is not another one of the same name', () => {
  const text = '![[A/Photo.png]]\n\n![[B/Photo.png]]\n\n[[B/Photo.png]] and [[A/Photo.png]]';
  const { images, links } = compile(text, 'Trip/Now.md', [], { assets: [{ path: 'Trip/B/Photo.png' }], offline: true });
  // The link opens the image that is saved with the note.
  expect([images, links].map(paths)).toEqual([['Trip/B/Photo.png'], ['Trip/B/Photo.png']]);
  expect(compile('![[A/Photo.png]]', 'Trip/Now.md', [], { assets: [{ path: 'Trip/B/Photo.png' }], offline: true }).images).toEqual([]);
});

test('a saved note keeps where its [[links]] lead, for the time without a connection', () => {
  const file = (id: string, path: string) => ({ ...entry, id, path, name: path, title: undefined, kind: 'file' as const });
  const [here, archive, pass] = [file('1', 'A/Photo.png'), file('2', 'Archive/A/Photo.png'), file('3', 'Trip/Pass.pdf')];
  const text = '[[A/Photo.png|Small]] [[Pass.pdf#2]] [[Archive/A/Photo.png]] [[Nowhere]] x';
  const { wiki } = compile(text, 'Now.md', [here, archive, pass]);
  expect([...wiki!]).toEqual([['A/Photo.png', { path: 'A/Photo.png', id: 'file:1' }], ['Pass.pdf', { path: 'Trip/Pass.pdf', id: 'file:3' }],
    ['Archive/A/Photo.png', { path: 'Archive/A/Photo.png', id: 'file:2' }]]);
  const kept: Kept = { assets: [{ path: 'Archive/A/Photo.png' }], offline: true,
    wiki: new Map([['A/Photo.png', { path: 'A/Photo.png', id: 'file:1' }], ['Pass.pdf', { path: 'Trip/Pass.pdf', id: 'file:3' }]]) };
  const targets = (saved: Entry[]) => compile(text, 'Now.md', saved, kept).links, links = (saved: Entry[]) => paths(targets(saved));
  // The first image is not on the phone, and another one in a folder of the same name does not take its place.
  expect(links([pass])).toEqual(['A/Photo.png', 'Trip/Pass.pdf', 'Archive/A/Photo.png']);
  // A saved document can have moved. Another one at its old path is not the same.
  expect(links([{ ...pass, path: 'Done/Pass.pdf' }])[1]).toBe('Done/Pass.pdf');
  expect(targets([{ ...pass, id: 'new' }])[1]).toEqual({ path: 'Trip/Pass.pdf', id: 'file:3' });
  // A document that is newer than the copy of the note is found by its name.
  expect(links([file('4', 'Nowhere.pdf'), { ...entry, id: '5', path: 'Nowhere.md', name: 'Nowhere.md' }])).toContain('Nowhere.md');
});

// What the server lists now decides which document a path names. The files that a note was saved with do not.
describe('an image of a saved note is the file at the path that the text names', () => {
  const at = 'attachments/a.png', file = (id: string, path: string) => ({ ...entry, kind: 'file' as const, id, path, name: path });
  const text = `![[a.png]] ![x](${at}) ![y](attachments/b.png)`;
  test.each([
    ['the same file', [file('pic', at)], [{ path: at, id: 'file:pic' }, { path: 'attachments/b.png' }]],
    ['the file moved', [file('pic', 'attachments/moved.png')], [{ path: at }, { path: 'attachments/b.png' }]],
    ['another file took the path', [file('other', at)], [{ path: at, id: 'file:other' }, { path: 'attachments/b.png' }]],
    ['the file moved to the other path', [file('pic', 'attachments/b.png')], [{ path: at }, { path: 'attachments/b.png', id: 'file:pic' }]],
    ['no file is listed', [], [{ path: at }, { path: 'attachments/b.png' }]],
  ])('%s', (_, entries, images) => {
    const wiki = new Map([['a.png', { path: at, id: 'file:pic' as const }]]);
    const copies: Kept[] = [
      { assets: [{ path: at, file: 'pic' }, { path: 'attachments/b.png' }], wiki },
      // The copy that version 0.0.1 made has no ID and no saved names.
      { assets: [{ path: at }, { path: 'attachments/b.png' }] },
      // A file that left its path stays with the note, hidden, beside the one that is there now.
      { assets: [{ path: at, file: 'pic', pending: true }, { path: at, file: 'other' }, { path: 'attachments/b.png', file: 'pic' }], wiki },
    ];
    for (const kept of copies) for (const offline of [true, false]) expect(compile(text, 'Now.md', entries, { ...kept, offline }).images).toEqual(images);
    // The text from the server, without a copy, names the same files.
    expect(compile(text, 'Now.md', entries).images).toEqual(images);
  });

  test('a link that was saved with the ID of its document follows that document', () => {
    const wiki = new Map([['a.png', { path: at, id: 'file:pic' as const }]]), kept = { assets: [{ path: at, file: 'pic' }], wiki };
    const { links, images } = compile('[[a.png]] ![[a.png]]', 'Now.md', [file('pic', 'attachments/moved.png')], kept);
    expect(links).toEqual([{ path: 'attachments/moved.png', id: 'file:pic' }]);
    expect(images).toEqual([{ path: at }]);
  });
});

test('the preview of a note is plain text without its images', () => {
  expect(preview('---\ntype: a\n---\n# Title\n- [x] done ![[Photo.png|300]] [[Plan|the plan]] ![[Plan]]')).toBe('Title - done the plan Plan');
  expect(preview('![[1]](x.png) and [[2]](note.md) ![alt](y.png) [link](z.md)')).toBe('[1] and [2] alt link');
  // A link may span lines, and text in brackets before other brackets is not a link.
  expect(preview('[a\nb](x.md) [[Note]](some words) tail')).toBe('a b Note(some words) tail');
  expect(preview('[Foo](https://example.com/Foo_(bar)) x [a]( x.md ) b ![[Doc.pdf|300]]')).toBe('Foo x a b Doc.pdf');
  expect(preview('1. [ ] b [![alt](a.png)](b.md) x')).toBe('1. b alt x');
});

test('a saved note keeps the images of ![[…]] too', () => {
  const entries = [{ ...entry, id: 'p', path: 'Trip/Photo.png', kind: 'file' as const }];
  expect([...embedded('Trip/Now.md', '![[Photo.png]] ![a](Other.png) [doc](File.pdf)', entries).paths]).toEqual(['Trip/Photo.png', 'Trip/Other.png']);
  // Without a connection only the saved images are known.
  const offline = compile('![[Photo.png]] ![[Other.png]]', 'Trip/Now.md', [], { assets: [{ path: 'Trip/Photo.png' }, { path: 'Old/Photo.png' }], offline: true });
  expect(paths(offline.images)).toEqual(['Trip/Photo.png']);
  // The image saved with the note comes before a file of the same name that another saved document brought.
  const other = [{ ...entry, id: 'o', path: 'Other/Photo.png', kind: 'file' as const }];
  expect(paths(compile('![[Photo.png]]', 'Now.md', other, { assets: [{ path: 'Kept/Photo.png' }], offline: true }).images)).toEqual(['Kept/Photo.png']);
  expect(paths(compile('![[Photo.png]]', 'Now.md', other).images)).toEqual(['Other/Photo.png']);
  // A file in attachments/ needs no entry, as with a Markdown image. Other paths and other kinds do.
  expect(paths(compile('![[attachments/a.png]] ![[attachments/../b.png]] ![[Lost/c.png]] ![[attachments/d.pdf]]', 'Trip/Now.md', []).images))
    .toEqual(['attachments/a.png']);
  expect([...embedded('Trip/Now.md', '![[attachments/a.png|200]]').paths]).toEqual(['attachments/a.png']);
  expect(embedded('Trip/Now.md', '![a](Other.png)').partial).toBe(false);
  expect(embedded('Trip/Now.md', '![a](https://example.com/x.png)').partial).toBe(true);
  expect(embedded('Trip/Now.md', '![]() ![](#top) ![](data:image/png;base64,AAAA)').partial).toBe(false);
});

test('long runs of spaces and of [[ do not slow a note down', () => {
  const began = Date.now();
  compile('a' + ' '.repeat(100000) + 'b', entry.path, data.entries);
  compile('![[a'.repeat(40000), entry.path, data.entries);
  compile('[['.repeat(40000), entry.path, data.entries);
  compile('\\\n'.repeat(100000) + 'text', entry.path, data.entries);
  compile('| a |\n| - |\n| ' + '*a*![](Trip/Photo.png)'.repeat(20000) + ' |', entry.path, data.entries);
  expect(Date.now() - began).toBeLessThan(3000);
});

test('properties at the top of a note stay apart from its text', () => {
  expect(compile('---\ntype: index\ntags: [a, b]\n---\nText', entry.path, data.entries).blocks).toEqual([
    { kind: 'caption', text: 'type: index\ntags: [a, b]' }, { kind: 'text', runs: [{ text: 'Text' }] },
  ]);
  // A rule at the start of ordinary text is not a property block.
  expect(compile('---\n\nText\n\n---\n', entry.path, data.entries).blocks.map(block => block.kind)).toEqual(['rule', 'text', 'rule']);
});

test('the source keeps every line, including blank ones', () => {
  const text = '\n\n# One\n\n\n' + Array.from({ length: 900 }, (_, i) => i % 7 ? '- item ' + i : '').join('\n');
  expect(original(text).blocks.map(block => block.text).join('\n')).toBe(text);
});

test('wiki links follow Baalda: path, file name, then title, with gray text when nothing matches', () => {
  const note = (path: string, title?: string) => ({ ...entry, id: path, path, title });
  const entries = [note('Work/Café.md'), note('Café.md'), note('Büro/Büro Übersicht.html'.normalize('NFD')), note('A/Plan.md', 'Roadmap'),
    note('B/Plan.md'), { ...note('Files/Carté.pdf'), kind: 'file' as const }];
  const run = (text: string, from = 'B/Now.md') => {
    const { blocks, links } = compile(text, from, entries);
    return blocks[0]!.runs!.map(({ text, link, missing }) => missing ? [text, null] : link === undefined ? text : [text, links[link]!.path]);
  };
  expect(run('See [[work/café]] and [[Café.md|première page]].')).toEqual(['See ', ['work/café', 'Work/Café.md'], ' and ', ['première page', 'Café.md'], '.']);
  expect(run('[[Büro Übersicht]]en')).toEqual([['Büro Übersicht', 'Büro/Büro Übersicht.html'.normalize('NFD')], 'en']);
  expect(run('[[ROADMAP#Next]] · [[Carté.pdf]]')).toEqual([['ROADMAP › Next', 'A/Plan.md'], ' · ', ['Carté.pdf', 'Files/Carté.pdf']]);
  // The note in the same folder wins over another of the same name.
  expect(run('- **[[Plan]]**')).toEqual([['Plan', 'B/Plan.md']]);
  expect(run('[[Plan]]', 'A/Now.md')).toEqual([['Plan', 'A/Plan.md']]);
  expect(run('[[Fehlende Notiz]] `[[Café]]` [[1]](Plan.md)')).toEqual([['Fehlende Notiz', null], ' ', '[[Café]]', ' ', ['[1]', 'B/Plan.md']]);
  expect(compile('| A |\n|---|\n| [[Café\\|première page]] |', 'x.md', entries).blocks[0]!.rows![1]).toEqual([[{ text: 'première page', link: 0 }]]);
});

test('a long note keeps its structure, and a long table stays in one block', () => {
  const tasks = compile('- [ ] item\n'.repeat(3000) + '\nlast', 'a.md', []);
  expect(tasks.blocks).toHaveLength(3001);
  expect(tasks.blocks[2999]).toMatchObject({ kind: 'text', checked: false });
  const row = (at: number) => [[{ text: String(at) }], [{ text: 'v' }]];
  const table = (count: number) => compile('| n | v |\n| - | - |\n' + Array.from({ length: count }, (_, at) => `| ${at} | v |\n`).join(''), 'a.md', []).blocks;
  expect(table(100).map(block => block.rows!.length)).toEqual([101]);
  const blocks = table(1000);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.rows).toEqual([[[{ text: 'n' }], [{ text: 'v' }]], ...Array.from({ length: 1000 }, (_, i) => row(i))]);
  expect(compile('| n |\n| - |', 'a.md', []).blocks).toEqual([{ kind: 'table', rows: [[[{ text: 'n' }]]] }]);
  // A very large heading row comes once, regardless of the row count.
  const wide = compile('| ' + 'h'.repeat(5000) + ' |\n| - |\n' + '| r |\n'.repeat(250), 'a.md', []).blocks;
  expect(wide.map(block => block.rows!.length)).toEqual([251]);
  expect(JSON.stringify(wide).length).toBeLessThan(12000);
});

test('legacy chunk positions and new source bookmarks restore the same content', () => {
  const list = Array.from({ length: 3000 }, (_, i) => '- [ ] task ' + (i + 1) + '\n').join('');
  const note = compile(list, 'a.md', []);
  expect(resume(note, list, 10)).toEqual({ start: 1200 });
  expect(resume(note, list, bookmark(note, 1200))).toEqual({ start: 1200 });
  const table = '| a | b |\n| - | - |\n' + '| x | y |\n'.repeat(1000);
  const grid = compile(table, 'a.md', []);
  expect(resume(grid, table, 2)).toEqual({ start: 0, startRow: 200 });
  expect(resume(grid, table, bookmark(grid, 0, 750))).toEqual({ start: 0, startRow: 750 });
  const small = compile('one\n\ntwo', 'a.md', []);
  expect(resume(small, 'one\n\ntwo', 1)).toEqual({ start: 1 });
});
