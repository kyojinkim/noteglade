import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, View, useColorScheme } from 'react-native';
import { Action, Icon, useUI } from '../src/screens/ui';

jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true, default: jest.fn(),
}));

function Panel({ dismiss }: { dismiss: () => void }) {
  const { s, c } = useUI();
  return <View testID="page" style={s.page}>
    <Action iconOnly label="Dismiss notice" icon="xmark" onPress={dismiss} />
    <Icon name="lock" />
    <Icon name="wifi.slash" />
    <Icon name="arrow.up.right.square" />
    <Icon name="checkmark.shield.fill" color={c.active} />
    <Icon name="arrow.clockwise" />
  </View>;
}

test('Android updates page and symbol colors without remounting and renders distinct icons', async () => {
  const original = Platform.OS;
  const dismiss = jest.fn();
  try {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    jest.mocked(useColorScheme).mockReturnValue('light');
    const panel = await render(<Panel dismiss={dismiss} />);
    const symbols = () => screen.getAllByTestId('ReaderSymbolView');
    expect(symbols().map(icon => icon.props.name)).toEqual(['close', 'lock', 'offline', 'external', 'shield', 'refresh']);
    expect(screen.getByTestId('page')).toHaveStyle({ backgroundColor: '#ffffff' });
    expect(symbols()[0]!.props.ink).toBe('#155ecc');
    jest.mocked(useColorScheme).mockReturnValue('dark');
    await panel.rerender(<Panel dismiss={dismiss} />);
    expect(screen.getByTestId('page')).toHaveStyle({ backgroundColor: '#000000' });
    expect(symbols()[0]!.props.ink).toBe('#8bbdff');
    expect(symbols()[4]!.props.ink).toBe('#9de4c7');
    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(dismiss).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: original });
  }
});
