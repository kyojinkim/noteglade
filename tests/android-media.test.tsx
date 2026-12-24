import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { targetOf } from '../src/viewers/links';
import { data, mockServer } from './fixtures';
import { commands, send } from './native';

test('Android binds PDF controls to the named media view regardless of Expo registration order', async () => {
  const original = Platform.OS;
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    // The native component is resolved when the viewer module loads.
    const { FullScreen } = jest.requireActual<typeof import('../src/viewers/Media')>('../src/viewers/Media');
    const file = data.entries[2]!;
    await render(<FullScreen client={mockServer().client} data={data} handle="verified-pdf"
      target={targetOf(file)} name={file.name} expired={jest.fn()} close={jest.fn()} />);
    const surface = screen.getByTestId('ReaderMediaView');
    expect(surface.props.handle).toBe('verified-pdf');
    await fireEvent(surface, 'onViewportChange', { nativeEvent: { page: 1, pages: 2, percent: 100, metadata: '' } });
    await send('bar', 'next');
    expect(commands.showPage).toHaveBeenCalledWith(2);
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});
