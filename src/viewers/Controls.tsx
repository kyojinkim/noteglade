import { StyleSheet, View } from 'react-native';
import { NativeScreen, NativeSheet } from '../screens/Native';
import type { DocumentInfo } from '../screens/ReaderHeader';

export interface BarItem { id: string; label: string; icon?: string; text?: string; value?: string; disabled?: boolean }

export function NativeBar({ groups, act }: { groups: BarItem[][]; act: (id: string) => void }) {
  return <NativeScreen style={styles.bar} page={{ kind: 'bar', groups: groups.filter(items => items.length) }} act={act} />;
}

export function ExitBar({ leave }: { leave: () => void }) {
  return <View pointerEvents="box-none" style={styles.exit}>
    <NativeScreen style={styles.exitButton} act={leave} page={{ kind: 'bar', groups: [[
      { id: 'done', label: 'Done', icon: 'arrow.down.right.and.arrow.up.left' }]] }} />
  </View>;
}

export interface Choice {
  label: string;
  action?: () => void;
  /** Text that the row puts on the clipboard. The menu does it, so the row needs no action. */
  copy?: string;
  icon?: string;
  selected?: boolean;
  fontSize?: number;
}

export function Options({ title, info, choices, close }: {
  title: string;
  info?: DocumentInfo;
  choices: Choice[];
  close: () => void;
}) {
  return <NativeSheet page={{ kind: 'choices', title, info,
    choices: choices.map(({ label, icon, selected, fontSize, copy }) => ({ label, icon, selected, fontSize, copy })) }}
    act={(action, value) => {
      close();
      if (action === 'choose') choices.find(choice => choice.label === value)?.action?.();
    }} />;
}

const styles = StyleSheet.create({
  bar: { height: 60, marginHorizontal: 16 },
  exitButton: { width: 52, height: 52 },
  exit: { position: 'absolute', bottom: 12, right: 14 },
});
