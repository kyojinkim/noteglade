import { Platform } from 'react-native';
import { requireNativeView } from 'expo';
import { StyleSheet, type ViewProps } from 'react-native';

type ScreenEvent = { nativeEvent: { action: string; value: string; detail?: string } };
type PageProps = ViewProps & { page: string; onScreenAction: (event: ScreenEvent) => void };

const Sheet = requireNativeView<PageProps>('ReaderIO', 'ReaderSheetView');
const Screen = requireNativeView<PageProps>('ReaderIO', 'ReaderScreenView');

interface Props { page: object; act: (action: string, value: string, detail: string) => void }

// The sheet replies once when it leaves the screen, either with the chosen
// action or with "close". Unmounting it here removes it without a reply.
export function NativeSheet({ page, act }: Props) {
  if (Platform.OS === 'android') return <NativeScreen style={styles.anchor} page={page} act={act} />;
  return <Sheet style={styles.anchor} page={JSON.stringify(page)}
    onScreenAction={({ nativeEvent: { action, value } }) => act(action, value, '')} />;
}

export function NativeScreen({ page, act, style }: Props & Pick<ViewProps, 'style'>) {
  return <Screen style={style ?? styles.fill} page={JSON.stringify(page)}
    onScreenAction={({ nativeEvent: { action, value, detail } }) => act(action, value, detail ?? '')} />;
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', width: 1, height: 1 },
  fill: { flex: 1 },
});
