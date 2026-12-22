import { Platform } from 'react-native';
import { NativeScreen } from '../screens/Native';
import { requireNativeView } from 'expo';
import { useContext, type ReactNode } from 'react';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useWindowDimensions, View, type ViewProps } from 'react-native';
import { useUI } from './ui';

// Where the open document is stored and how current it is, for display only.
export interface DocumentInfo { path: string; facts: string; offline: boolean; saved: boolean; checked?: string }

export const facts = (type: string, offline: boolean, saved = false, size = '') =>
  [type, size, offline ? 'Offline' : saved && 'Saved offline'].filter(Boolean).join(' · ');

interface Heading {
  mode: 'home' | 'document' | 'empty';
  title: string;
  detail: string;
}

const Header = requireNativeView<ViewProps & {
  heading: Heading;
  info?: string;
  noteAccess: boolean;
  statusInset: number;
  onHeaderAction: (event: { nativeEvent: { action: 'back' | 'full' | 'options' } }) => void;
}>('ReaderIO', 'ReaderHeaderView');
const Viewport = requireNativeView<ViewProps & { headerInset: number }>('ReaderIO', 'ReaderViewportView');

type Props = Heading & {
  info?: DocumentInfo;
  noteAccess?: boolean;
  statusInset?: number;
  back?: () => void; full?: () => void; options?: () => void;
};

function useBarHeight() {
  // The native header stops growing at the first accessibility text size.
  const fontScale = Math.min(useWindowDimensions().fontScale, 1.65);
  return 56 + Math.max(0, fontScale - 1) * 46 + (fontScale > 1.35 ? 36 : 0);
}

export function useReaderInsets(full: boolean, banner = false) {
  const safeArea = useContext(SafeAreaInsetsContext);
  const height = useBarHeight();
  const statusInset = !full && !banner ? safeArea?.top ?? 0 : 0;
  // Documents reach the bottom edge of the screen and keep this much clear of it.
  if (Platform.OS === 'android') return { statusInset: 0, inset: 0, edge: safeArea?.bottom ?? 0 };
  return { statusInset, edge: safeArea?.bottom ?? 0, inset: full ? 0 : statusInset + height };
}

export function ReaderViewport({ header, children, inset, statusInset }: {
  header: ReactNode; children: ReactNode; inset: number; statusInset: number;
}) {
  const { s } = useUI();
  if (Platform.OS === 'android') return <View style={s.page}>{header}{children}</View>;
  return <Viewport headerInset={inset} style={[s.page, { marginTop: -statusInset }]}>
    {header}
    <View collapsable={false} style={s.flex}>{children}</View>
  </Viewport>;
}

export function ReaderHeader({ title, detail, mode, info, noteAccess = false, statusInset = 0, ...actions }: Props) {
  const height = useBarHeight() + statusInset;
  if (Platform.OS === 'android') return <NativeScreen style={{ height: 64 }}
    page={{ kind: 'header', mode, title, detail, info, noteAccess }}
    act={action => actions[action as keyof typeof actions]?.()} />;
  return <Header style={{ height, marginBottom: -height, zIndex: 1 }}
    heading={{ title, detail, mode }} info={info && JSON.stringify(info)} noteAccess={noteAccess} statusInset={statusInset}
    onHeaderAction={({ nativeEvent }) => actions[nativeEvent.action]?.()} />;
}
