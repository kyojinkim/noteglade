import { BackHandler, Platform } from 'react-native';
import { act as perform, render, waitFor } from '@testing-library/react-native';
import { note, screenPage, send as act } from './native';
import { Connect } from '../src/screens/Connect';
import { NativeNote } from '../src/viewers/NativeNote';
import { data, entry, mockServer } from './fixtures';

test('the preview works without sending any requests', async () => {
  const probe = jest.fn();
  await render(<Connect busy={false} probe={probe} />);

  await waitFor(() => expect(screenPage('connect').busy).toBe(false));
  await act('connect', 'preview', 'notes.example.org', 'server');
  expect(screenPage('reader').blocks[0].runs[0].text).toBe('Welcome to NoteGlade');
  await act('reader', 'position', '0:0');
  await act('reader', 'source');
  expect(screenPage('reader').blocks[0].text).toContain('# Welcome to NoteGlade');
  await act('reader', 'back');
  expect(screenPage('connect').busy).toBe(false);
  expect(screenPage('connect')).toMatchObject({ initial: 'notes.example.org', cloud: false });
  expect(probe).not.toHaveBeenCalled();
});

test('Android Back closes the sample and releases its listener', async () => {
  const original = Platform.OS;
  const remove = jest.fn();
  const listen = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove });
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    await render(<Connect busy={false} probe={jest.fn()} />);
    await act('connect', 'preview', 'draft.example.org', 'cloud');
    const handler = listen.mock.calls.at(-1)?.[1];
    await perform(() => { expect(handler?.({ type: 'hardwareBackPress', timeStamp: 1 })).toBe(true); });
    expect(screenPage('connect').busy).toBe(false);
    expect(screenPage('connect')).toMatchObject({ initial: 'draft.example.org', cloud: true });
    expect(remove).toHaveBeenCalledTimes(1);
  } finally {
    listen.mockRestore();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

test.each(['ios', 'android'] as const)('%s identifies a replacement image before either file has loaded', async os => {
  const original = Platform.OS;
  const props = { client: mockServer().client, data, path: entry.path, raw: false } as Parameters<typeof NativeNote>[0];
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    const page = (name: string) => <NativeNote {...props} text={{ content: `![photo](../attachments/${name}.png)`, checkedAt: 1, path: entry.path }} />;
    const images = () => (os === 'ios' ? note() : screenPage('reader')).images;
    const shown = await render(page('first'));
    expect(images()).toEqual([{ key: 'attachments/first.png' }]);
    await shown.rerender(page('second'));
    expect(images()).toEqual([{ key: 'attachments/second.png' }]);
    // The same path, from a copy without an ID and then from the list.
    const photo = { kind: 'file' as const, id: 'photo', name: 'second.png', path: 'attachments/second.png' };
    props.data = { ...data, entries: [...data.entries, photo] };
    await shown.rerender(page('second'));
    expect(images()).toEqual([{ key: 'file:photo' }]);
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});

test('preview keeps a failed probe tied to the submitted server after editing the draft', async () => {
  const probe = jest.fn();
  const view = await render(<Connect busy={false} probe={probe} />);
  await act('connect', 'server', 'https://first.example.org');
  await view.rerender(<Connect busy={false} error="Unavailable" probe={probe} />);
  await act('connect', 'preview', 'second.example.org', 'server');
  await act('reader', 'back');
  expect(screenPage('connect')).toMatchObject({
    initial: 'second.example.org', submitted: 'server:https://first.example.org',
  });
  expect(probe).toHaveBeenCalledTimes(1);
});
