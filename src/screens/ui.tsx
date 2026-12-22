import { requireNativeView } from 'expo';
import { DynamicColorIOS, Platform, Pressable, StyleSheet, Text, View, useColorScheme, type ColorValue, type ViewProps } from 'react-native';

const Symbol = requireNativeView<ViewProps & { name: string; tintColor?: ColorValue; ink?: string }>('ReaderIO', 'ReaderSymbolView');

export const layout = StyleSheet.create({ flex: { flex: 1 } });

function createUI(mode: 'ios' | 'dark' | 'light') {
  const pair = (light: string, dark: string) => mode === 'ios'
    ? DynamicColorIOS({ light, dark }) : mode === 'dark' ? dark : light;
  const c = {
    active: pair('#176449', '#9de4c7'), grant: pair('#e6f5ee', '#19392e'),
    base: pair('#ffffff', '#000000'), text: pair('#151a23', '#f3f5f9'),
    sub: pair('#606875', '#b0b7c2'), line: pair('#e5e8ec', '#303238'),
    wash: pair('#f1f3f6', '#27292e'), blue: pair('#155ecc', '#8bbdff'), red: pair('#ad2836', '#ff9c97'),
  };

  const s = StyleSheet.create({
    // SwiftUI screens and the bars below them share the system background.
    page: { flex: 1, backgroundColor: c.base },
    pad: { flexGrow: 1, paddingHorizontal: 21, paddingBottom: 18 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    flex: layout.flex,
    text: { color: c.text, fontSize: 17, fontWeight: '500', letterSpacing: -0.24 },
    muted: { color: c.sub, fontSize: 16, lineHeight: 22 },
    small: { color: c.sub, fontSize: 14, lineHeight: 19 },
    link: { color: c.blue, fontWeight: '500', fontSize: 16 },
    control: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center', flexDirection: 'row', gap: 5 },
    notice: { color: c.red, fontSize: 15, lineHeight: 21, marginVertical: 12 },
    middle: { alignItems: 'center', justifyContent: 'center', flex: 1, padding: 24 },
  });

  return { c, s };
}

const light = createUI('light');
const dark = createUI('dark');
const ios = Platform.OS === 'ios' ? createUI('ios') : undefined;

export function useUI() {
  const scheme = useColorScheme();
  return Platform.OS === 'ios' && ios ? ios : scheme === 'dark' ? dark : light;
}

const glyphs = {
  xmark: 'close', 'arrow.clockwise': 'refresh', lock: 'lock', 'wifi.slash': 'offline',
  'arrow.up.right.square': 'external', 'checkmark.shield.fill': 'shield',
} as const;
type SymbolName = keyof typeof glyphs;

export function Icon({ name, size = 21, color }: { name: SymbolName; size?: number; color?: ColorValue }) {
  const { c } = useUI();
  const tint = color ?? c.blue;
  const style = { width: size, height: size };
  if (Platform.OS === 'android') {
    return <Symbol name={glyphs[name]} ink={typeof tint === 'string' ? tint : undefined} style={style} />;
  }
  return <Symbol name={name} tintColor={tint} style={style} />;
}

export function Action({ onPress, label, icon, iconOnly }: {
  onPress: () => void; label: string; icon?: SymbolName; iconOnly?: boolean;
}) {
  const { s } = useUI();
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
    style={({ pressed }) => [s.control, { opacity: pressed ? 0.45 : 1 }]}>
    {icon && <Icon name={icon} size={iconOnly ? 20 : 16} />}
    {!iconOnly && <Text style={s.link}>{label}</Text>}
  </Pressable>;
}

export function Notice({ text, retry }: { text?: string; retry?: () => void }) {
  const { s } = useUI();
  if (!text) return null;
  return <View><Text accessibilityRole="alert" style={s.notice}>{text}</Text>
    {retry && <Action label="Try again" icon="arrow.clockwise" onPress={retry} />}
  </View>;
}
