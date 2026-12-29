import { Alert, Platform } from 'react-native';
import { useCopies } from '../src/storage/Copies';
import { act, render, renderHook } from '@testing-library/react-native';
import { Saved, usage } from '../src/screens/Saved';
import { ReaderError } from '../src/server/client';
import * as downloads from '../src/storage/downloads';
import type { SavedItem, StoredAsset } from '../src/storage/library';
import { base, data, entry, mockServer } from './fixtures';
import { answer, has, saved, sheet, tapSaved } from './native';

const image: StoredAsset = { path: 'Map.png', blob: 'map', digest: 'abc', size: 2000, kind: 'image' };
const shared: StoredAsset = { ...image, path: 'Photos/Map.png' };
const held: StoredAsset = { ...image, blob: 'other', size: 8000, pending: true };
const note: SavedItem = {
  entry, assets: [image, shared, held], bytes: 11000, pending: false, partial: true, checkedAt: Date.now(),
};
const photo: SavedItem = {
  ...note, entry: { kind: 'file', id: 'photo', path: image.path, name: image.path },
  assets: [image], bytes: image.size, partial: false,
};
const pending: SavedItem = {
  ...photo, pending: true, entry: { ...photo.entry, id: 'held', name: 'Private.png', path: 'Private.png' },
};
function props(items: SavedItem[] = [photo, pending, note]) {
  return {
    items, vault: 'Personal', offline: false, allowed: true, busy: false, full: false,
    retry: jest.fn(), open: jest.fn(), manage: jest.fn(), settings: jest.fn(), browse: jest.fn(), back: jest.fn(),
  };
}
const ids = () => saved().rows.map((row: { id: string }) => row.id);

test('the empty state sends readers to Browse, Settings or a connection retry', async () => {
  const p = props([]);
  const view = await render(<Saved {...p} />);
  expect(saved()).toMatchObject({ total: 0, hidden: 0, rows: [], allowed: true });
  await tapSaved('empty');
  expect(p.browse).toHaveBeenCalledTimes(1);
  await view.rerender(<Saved {...p} allowed={false} />);
  await tapSaved('empty');
  expect(p.settings).toHaveBeenCalledTimes(1);
  await view.rerender(<Saved {...p} offline />);
  await tapSaved('empty');
  expect(p.retry).toHaveBeenCalledTimes(1);
  await tapSaved('back');
  expect(p.back).toHaveBeenCalledTimes(1);
});

test('pending records remain hidden and unavailable even when they are the only download', async () => {
  const p = props([pending]);
  await render(<Saved {...p} />);
  expect(saved()).toMatchObject({ hidden: 1, total: 0, rows: [] });
  expect(JSON.stringify(saved())).not.toContain('Private');
  await tapSaved('storage');
  expect(has('ReaderSheetView')).toBe(false);
  await tapSaved('empty');
  expect(p.browse).not.toHaveBeenCalled();
  await tapSaved('retry');
  expect(p.retry).toHaveBeenCalledTimes(1);
});

test('a phone without space for a newer copy says so, with a way to try again', async () => {
  const p = props();
  const view = await render(<Saved {...p} />);
  expect(saved().full).toBe(false);
  await view.rerender(<Saved {...p} full />);
  expect(saved().full).toBe(true);
  await tapSaved('retry');
  expect(p.retry).toHaveBeenCalledTimes(1);
});

test('a file that this phone cannot show is not called a text', async () => {
  await render(<Saved {...props([{ ...photo, assets: [], partial: true }])} />);
  expect(saved().rows[0]).toMatchObject({ warning: 'This phone can’t show this file', status: expect.stringMatching(/^Image · /) });
  expect(saved().rows[0].label).not.toContain('Text saved');
});

test('partial text comes first, and each download opens apart from its management controls', async () => {
  const p = props();
  await render(<Saved {...p} />);
  expect(ids()).toEqual(['note:' + entry.id, 'file:photo']);
  expect(saved().rows[0].warning).toBe('Some files need an access check');
  expect(saved().rows[1].warning).toBeUndefined();
  await tapSaved('open', 'note:' + entry.id);
  expect(p.open).toHaveBeenCalledWith(entry);
  await tapSaved('manage', 'file:photo');
  expect(p.manage).toHaveBeenCalledWith(photo);
  await tapSaved('filter', 'Images');
  expect(ids()).toEqual(['file:photo']);
  expect(saved().matches).toBe('1 match');
  await tapSaved('open', 'note:' + entry.id);
  expect(p.open).toHaveBeenCalledTimes(1);
  await tapSaved('clear');
  expect(ids()).toHaveLength(2);
});

test('usage excludes pending bytes and counts each shared blob only once across downloads', async () => {
  const p = props();
  expect(usage([pending])).toBe('0 B');
  expect(usage(p.items)).toBe('3 KB');
  expect(usage([note])).toBe('3 KB');
  await render(<Saved {...p} />);
  expect(saved().summary).toBe('2 items · 3 KB');
  await tapSaved('storage');
  expect(sheet()).toMatchObject({ kind: 'storage', title: 'Available items', amount: '3 KB', count: '2 items',
    parts: [{ size: '0 B' }, { size: '2 KB' }, { size: '1 KB' }] });
  await answer('settings');
  expect(has('ReaderSheetView')).toBe(false);
  expect(p.settings).toHaveBeenCalledTimes(1);
});

test.each(['ios', 'android'])('download management preserves the %s message and button count', async os => {
  const original = Platform.OS;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    const scope = { base, account: 'test', vault: data.vault.id };
    const access = { scope, data, client: mockServer().client, offline: false };
    const { result } = await renderHook(() => useCopies({ access, items: [note], allowed: true,
      controller: new AbortController(), checking: false, changed: jest.fn(), denied: jest.fn(), doubt: jest.fn(), expired: jest.fn() }));
    result.current.manage(note);
    const [, message, buttons] = alert.mock.calls[0]!;
    expect(message).toBe(os === 'ios' ? 'Changes only affect this iPhone. The original stays in your vault.' :
      'Changes only affect this phone. The original stays in your vault.');
    expect(buttons).toHaveLength(os === 'ios' ? 4 : 3);
  } finally {
    alert.mockRestore();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

test.each([['ios', 'full'], ['android', 'full'], ['ios', 'storage']] as const)('a copy that cannot be stored says why (%s, %s)', async (os, kind) => {
  const original = Platform.OS;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    const scope = { base, account: 'test', vault: data.vault.id }, server = mockServer();
    const reason = new ReaderError(kind), denied = jest.fn(), doubt = jest.fn();
    jest.spyOn(downloads, 'saveCopy').mockRejectedValue(reason);
    const { result } = await renderHook(() => useCopies({ access: { scope, data, client: server.client, offline: false }, items: [], allowed: true,
      controller: new AbortController(), checking: false, changed: jest.fn(), denied, doubt, expired: jest.fn() }));
    await act(async () => { result.current.save(entry); });
    expect(alert.mock.calls).toEqual([kind === 'full' ?
      ['Not enough storage', `Free up some space on this ${os === 'ios' ? 'iPhone' : 'phone'}, then try again.`] :
      ['Couldn’t update download', reason.message]]);
    expect(denied).not.toHaveBeenCalled();
    expect(doubt).not.toHaveBeenCalled();
  } finally {
    jest.restoreAllMocks();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});
