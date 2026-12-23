import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { discard } from '../src/platform/io';
import { AttachmentOwner, CopyContext, useCopies } from '../src/storage/Copies';
import { NativeNote } from '../src/viewers/NativeNote';
import { Reader } from '../src/viewers/Reader';
import { base, data, entry, mockServer, page, response, snapshot, update } from './fixtures';
import {
  answer, blocks, choices, choose, commands as media, follow, has, header, note, noteText, offline as mockOffline, send, sheet,
  tapHeader, tapNote, view,
} from './native';

jest.mock('../src/platform/io', () => ({ discard: jest.fn(), thumbnail: jest.fn(async () => null) }));

const homeProps = () => ({ fullScreen: jest.fn(), bottomInset: 80 });
const shown = (text: string) => waitFor(() => expect(noteText()).toContain(text));
const failed = () => waitFor(() => expect(note().error).toBeTruthy());

test('Home keeps the same note loaded under its size sheet, full screen and nested app controls', async () => {
  const text = 'Read on this phone';
  const s = mockServer(response(snapshot), response(page(update(text))));
  const home = homeProps(), onRead = jest.fn();
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()}
    onRead={onRead} home={home} />);
  await shown(text);
  expect(onRead).toHaveBeenCalledWith(entry, text);
  expect(note().home).toBe(true);
  await tapNote('options');
  expect(choices()).toEqual(['View source', 'Copy note', 'Text size', 'Refresh']);
  expect(sheet().choices.find((choice: { label: string }) => choice.label === 'Copy note').copy).toBe(text);
  await choose('Text size');
  await choose('Extra large');
  await tapNote('options');
  await choose('Text size');
  expect(sheet().choices.find((choice: { selected: boolean }) => choice.selected).label).toBe('Extra large');
  await answer('close');
  await tapNote('full');
  expect(home.fullScreen).toHaveBeenLastCalledWith(true);
  expect(note().full).toBe(true);
  await send('bar', 'done');
  expect(home.fullScreen).toHaveBeenLastCalledWith(false);
  expect(note()).toMatchObject({ full: false, fontSize: 24 });
  expect(noteText()).toBe(text);
  expect(onRead).toHaveBeenCalledTimes(1);
  expect(s.requests).toHaveLength(2);
});

test('a modal reader can set Home and exit to its originating list', async () => {
  const s = mockServer(response(snapshot), response(page(update('Review document'))));
  const setHome = jest.fn(), close = jest.fn();
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={close}
    canSetHome setHome={setHome} />);
  await shown('Review document');
  await tapNote('options');
  await choose('Set as Home');
  expect(setHome).toHaveBeenCalledWith(entry);
  await tapNote('back');
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['list', 'Home'])('linked notes return to the %s in one step', async from => {
  const [first, second] = data.entries as [typeof entry, typeof entry];
  const third = { ...entry, id: 'doc-3', path: 'Mémo.md', name: 'Mémo.md' };
  const read = (text: string, item = entry) => [response(snapshot), response(page(update(text), item))];
  const s = mockServer(...read('[Two](../Réunion.md)', first), ...read('[Three](Mémo.md)', second),
    ...read('Third note', third), ...read('Read again', first));
  const close = jest.fn(), atHome = from === 'Home';
  await render(<Reader client={s.client} data={{ ...data, entries: [first, second, third] }} initial={first}
    expired={jest.fn()} close={close} home={atHome ? homeProps() : undefined} />);
  await shown('Two');
  await tapNote('options');
  expect(choices()).not.toContain('Back to ' + from);
  await answer('close');
  await follow('Two');
  await shown('Three');
  await follow('Three');
  await shown('Third note');
  expect(note().home).toBe(false);
  await tapNote('options');
  await choose('Back to ' + from);
  expect(close).toHaveBeenCalledTimes(atHome ? 0 : 1);
  if (!atHome) return;
  await shown('Read again');
  expect(note().home).toBe(true);
});

test('HTML keeps a single isolated native view in full screen and falls back to source on isolation failure', async () => {
  const html = { ...entry, path: 'demo.html', name: 'demo.html', title: 'Mockup' };
  const text = '<script>alert(1)</script><img src="https://example.org/photo">';
  const s = mockServer(response(snapshot), response(page(update(text), html)));
  await render(<Reader client={s.client} data={{ ...data, entries: [html] }} initial={html}
    home={homeProps()} expired={jest.fn()} close={jest.fn()} />);
  const original = await screen.findByTestId('DashboardView');
  expect(original.props.html).toBe(text);
  expect(header().heading).toMatchObject({ mode: 'home', title: 'Mockup' });
  await tapHeader('options');
  await choose('Original size');
  expect(view('DashboardView')).toBe(original);
  expect(original.props.fit).toBe(false);
  await tapHeader('full');
  expect(has('ReaderHeaderView')).toBe(false);
  expect(view('DashboardView')).toBe(original);
  await fireEvent(original, 'onFailure', { nativeEvent: { message: 'Not isolated' } });
  await screen.findByText('HTML source preview');
  expect(screen.getByText(text)).toBeTruthy();
  expect(has('DashboardView')).toBe(false);
  expect(s.requests).toHaveLength(2);
});

test.each([[403, 1], [404, 1], [500, 0]] as const)('refresh HTTP %d covers the body and invalidates only a rejected item', async (status, calls) => {
  const s = mockServer(response(snapshot), response(page(update('First read'))), response({}, status));
  const onUnavailable = jest.fn();
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()}
    onUnavailable={onUnavailable} />);
  await shown('First read');
  await tapNote('options');
  await choose('Refresh');
  await failed();
  expect(noteText()).toBe('');
  expect(onUnavailable).toHaveBeenCalledTimes(calls);
});

test('a PDF uses its single verified handle for page navigation and zoom, then releases it', async () => {
  const file = data.entries[2]!;
  const pdf = { id: 'pdf-1', docId: file.id, sha256: 'a'.repeat(64), size: 1234 };
  const s = mockServer(response({ blobs: [pdf] }), response({ direct: false }),
    { ...response(new Uint8Array()), handle: 'verified-pdf' });
  const onRead = jest.fn();
  const viewer = await render(<Reader client={s.client} data={data} initial={file} expired={jest.fn()} close={jest.fn()}
    onRead={onRead} />);
  const surface = await screen.findByTestId('ReaderIO');
  expect(onRead).toHaveBeenCalledWith(file);
  await fireEvent(surface, 'onViewportChange', { nativeEvent: { page: 1, pages: 4, percent: 100, metadata: '1 KB' } });
  await send('bar', 'in');
  expect(media.setZoom).toHaveBeenCalledWith(1.5);
  await send('bar', 'next');
  expect(media.showPage).toHaveBeenCalledWith(2);
  await send('bar', 'pages');
  expect(sheet()).toEqual({ kind: 'pages', count: 4, current: 1 });
  await answer('page', '5');
  expect(media.showPage).toHaveBeenCalledTimes(1);
  await send('bar', 'pages');
  await answer('page', '3');
  expect(media.showPage).toHaveBeenLastCalledWith(3);
  expect(s.requests).toHaveLength(3);
  await viewer.unmount();
  expect(discard).toHaveBeenCalledWith('verified-pdf');
});

test.each([
  [403, 'You do not have access to this attachment', true],
  [404, 'Blob not found', true],
  [403, 'Sign in to gateway', false],
] as const)('a standalone Markdown attachment handles HTTP %i (%s) without deleting its parent', async (status, error, revoke) => {
  const scope = { base, account: 'viewer', vault: data.vault.id };
  const image = { id: 'img', relPath: 'attachments/test.png', docId: null, sha256: 'a'.repeat(64), size: 12 };
  const text = 'Still readable\n\n![Phöto](../attachments/test.png)';
  const s = mockServer(response(snapshot), response(page(update(text))), response({ blobs: [image] }), response({ error }, status));
  const commands: { op: string; blob?: string }[] = [];
  mockOffline.mockImplementation(async input => {
    const command = JSON.parse(input);
    commands.push(command);
    return command.op === 'hasAsset' ? 'true' : command.op === 'items' ? '[]' : 'null';
  });
  const controller = new AbortController();
  function Page() {
    const copies = useCopies({
      access: { client: s.client, data, scope, offline: false }, items: [], controller, allowed: true, checking: false,
      expired: jest.fn(), denied: jest.fn(), doubt: jest.fn(), changed: jest.fn(),
    });
    return <CopyContext.Provider value={copies}>
      <Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />
    </CopyContext.Provider>;
  }
  await render(<Page />);
  await shown('Still readable');
  await tapNote('load', '0');
  await waitFor(() => expect(note().images[0].error).toBe('You no longer have access to this item.'));
  expect(noteText()).toContain('Still readable');
  expect(commands.filter(c => c.op === 'revokeAsset')).toEqual(revoke ? [{ ...scope, op: 'revokeAsset', blob: image.id }] : []);
  expect(commands.some(c => ['clearVault', 'remove', 'pending'].includes(c.op))).toBe(false);
});

test('enlarging an inline image keeps its protected handle and previous note intact until exit', async () => {
  const image = { id: 'img', relPath: 'attachments/test.png', docId: null, sha256: 'a'.repeat(64), size: 12 };
  const text = 'Original note\n\n![Phöto](../attachments/test.png)';
  const s = mockServer(response(snapshot), response(page(update(text))), response({ blobs: [image] }),
    response({ direct: false }), { ...response(new Uint8Array()), handle: 'protected-image' });
  const home = homeProps();
  const viewer = await render(<Reader client={s.client} data={data} initial={entry} home={home}
    expired={jest.fn()} close={jest.fn()} />);
  await shown('Original note');
  await tapNote('image', '0');
  expect(has('ReaderIO')).toBe(false);
  await tapNote('load', '0');
  await waitFor(() => expect(note().images[0].handle).toBe('protected-image'));
  // The note sends the index, then the caption of the image that was tapped.
  await tapNote('image', '0\nRuelle photo');
  expect(home.fullScreen).toHaveBeenLastCalledWith(true);
  expect(view('ReaderIO').props.handle).toBe('protected-image');
  expect(screen.getByText('Ruelle photo')).toBeTruthy();
  await tapHeader('back');
  expect(home.fullScreen).toHaveBeenLastCalledWith(false);
  expect(has('ReaderIO')).toBe(false);
  expect(noteText()).toContain('Original note');
  expect(note().images[0].handle).toBe('protected-image');
  expect(s.requests).toHaveLength(5);
  expect(discard).not.toHaveBeenCalledWith('protected-image');
  await viewer.unmount();
  expect(discard).toHaveBeenCalledWith('protected-image');
});

test('a note can switch between its formatted text and its stored source', async () => {
  const text = '---\ntype: index\n---\n# Plan\n\n**Bold** text';
  const s = mockServer(response(snapshot), response(page(update(text))));
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />);
  await shown('type: index');
  expect(blocks()[1]).toMatchObject({ heading: 1, runs: [{ text: 'Plan' }] });
  await tapNote('options');
  await choose('View source');
  expect(note().raw).toBe(true);
  expect(noteText()).toBe(text);
  await tapNote('options');
  await choose('View formatted');
  expect(noteText()).toBe('type: index\nPlan\nBold text');
  expect(s.requests).toHaveLength(2);
});

test('a linked PDF waits for a tap and remote Markdown images never issue requests', async () => {
  const text = '# Títre accentué\n\n![remote](https://images.example.org/spy.png)\n\n[Rapport détaillé PDF](Données.pdf)';
  const s = mockServer(response(snapshot), response(page(update(text))), response({ blobs: [] }));
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />);
  await shown('Títre accentué');
  expect(s.requests).toHaveLength(2);
  expect(noteText()).toContain('Image unavailable');
  await follow('Rapport détaillé PDF');
  expect(header().heading.title).toBe('Données.pdf');
  await waitFor(() => expect(s.requests).toHaveLength(3));
  expect(s.requests[2]?.url).toContain('/personal/blobs?');
});

test('failed refresh hides text but keeps the previous check time and retry control', async () => {
  const s = mockServer(response(snapshot), response(page(update('Known note'))), response({}, 500));
  await render(<Reader client={s.client} data={data} initial={entry} expired={jest.fn()} close={jest.fn()} />);
  await shown('Known note');
  const { detail, info } = note();
  // The check time belongs to the details, so the folder name has room.
  expect(detail).toBe('Journée');
  expect(info).toEqual({ path: 'Journée/Réunion.md', facts: 'Note', offline: false, saved: false, checked: expect.stringMatching(/\d/) });
  await tapNote('options');
  expect(sheet().info).toEqual(info);
  await choose('Refresh');
  await failed();
  expect(noteText()).toBe('');
  expect(note()).toMatchObject({ detail, info });
});

test('without a connection a note draws the ![[image]] saved with it', async () => {
  const items = [{ entry, assets: [{ path: 'Kept/Photo.png' }] }, { entry: { ...entry, id: 'other' }, assets: [{ path: 'Else/Photo.png' }] }];
  const copies = (offline: boolean) => ({ access: { offline }, items }) as never;
  const props = { client: {}, data: { ...data, entries: [] }, path: entry.path, content: '![[Photo.png]]', raw: false } as never;
  const page = (offline: boolean) => <CopyContext.Provider value={copies(offline)}>
    <AttachmentOwner.Provider value={entry}><NativeNote {...props as object as Parameters<typeof NativeNote>[0]} /></AttachmentOwner.Provider>
  </CopyContext.Provider>;
  const shown = await render(page(true));
  expect(blocks()).toMatchObject([{ kind: 'image', target: 0 }]);
  expect(note().images).toHaveLength(1);
  // With a connection the list of files decides, and this one has no such file.
  await shown.rerender(page(false));
  expect(blocks().some(block => block.kind === 'image')).toBe(false);
});

test('a link says whether its document is on this phone', async () => {
  const file = (id: string, path: string) => ({ ...entry, id, path, name: path, title: undefined, kind: 'file' as const });
  const [pass, map, guide, menu] = [file('pass', 'Pass.pdf'), file('map', 'Map.pdf'), file('guide', 'Guide.pdf'), file('menu', 'Menu.pdf')];
  const copy = (item: object, more = {}) => ({ entry: item, assets: [], partial: false, pending: false, ...more });
  const kept = [copy(map), copy(guide, { partial: true }), copy(menu, { pending: true })];
  const content = '[[Pass.pdf]] [[Map.pdf]] [[Guide.pdf]] [[Menu.pdf]] [[Shown.png]] [[Nowhere]]';
  const open = jest.fn(), unsaved = jest.fn();
  const page = (offline: boolean, items: object[], entries: object[]) =>
    <CopyContext.Provider value={{ access: { offline }, items } as never}><AttachmentOwner.Provider value={entry}>
      <NativeNote {...{ client: {}, data: { ...data, entries }, path: 'Trip.md', content, raw: false, open, unsaved } as object as Parameters<typeof NativeNote>[0]} />
    </AttachmentOwner.Provider></CopyContext.Provider>;
  const press = (value: string) => fireEvent(screen.getByTestId('ReaderNoteView'), 'onNoteAction', { nativeEvent: { action: 'link', value } });
  const all = [entry, pass, map, guide, menu, file('shown', 'Shown.png')];
  const own = copy(entry, { assets: [{ path: 'Shown.png' }] });
  const links = () => (note() as unknown as { links: string[] }).links;

  // Almost no link of an unsaved note is saved, so only the copies are marked.
  const shown = await render(page(false, kept, all));
  expect(links()).toEqual(['', 'saved', 'partial', '', '']);
  // In a saved note the missing ones matter. A file shown in the note is saved with it.
  await shown.rerender(page(false, [own, ...kept], all));
  expect(links()).toEqual(['unsaved', 'saved', 'partial', 'unsaved', 'saved']);
  // With a connection an unsaved document still opens.
  await press('0');
  expect(open).toHaveBeenLastCalledWith('Pass.pdf');

  // Offline the list of files holds only the copies.
  const markdown = content + ' [Pass](Pass.pdf)';
  await shown.rerender(<CopyContext.Provider value={{ access: { offline: true }, items: [own, ...kept] } as never}>
    <AttachmentOwner.Provider value={entry}>
      <NativeNote {...{ client: {}, data: { ...data, entries: [entry, map, guide] }, path: 'Trip.md', content: markdown, raw: false, open, unsaved } as object as Parameters<typeof NativeNote>[0]} />
    </AttachmentOwner.Provider></CopyContext.Provider>);
  expect(links()).toEqual(['saved', 'partial', 'unsaved']);
  await press('0');
  expect(open).toHaveBeenLastCalledWith('Map.pdf');
  open.mockClear();
  // A wiki link without a target and a link to an unsaved file both say why they do not open.
  await press('missing');
  await press('2');
  expect(unsaved).toHaveBeenCalledTimes(2);
  expect(open).not.toHaveBeenCalled();
});
