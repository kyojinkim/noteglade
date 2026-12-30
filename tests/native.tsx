import { fireEvent, screen } from '@testing-library/react-native';
import { useImperativeHandle, type Ref } from 'react';
import { View } from 'react-native';
import type { Destination } from '../src/screens/VaultTabs';

// Stands in for the SwiftUI side. Each native view keeps its props, so a test
// reads what TypeScript sends and answers with the events that Swift emits.
export const offline = jest.fn<Promise<string>, [string]>();
export const runtime = { runtimeDigest: 'a'.repeat(64), offline, readOwed: async () => '', writeOwed: async () => {} };
export const commands = {
  setZoom: jest.fn(async () => {}), showPage: jest.fn(async () => {}),
  reply: jest.fn(async () => {}), supply: jest.fn(async () => {}),
};

export const expo = {
  requireNativeModule: () => runtime,
  requireNativeView: (module: string, name = module) => function Native({ ref, ...props }: { ref?: Ref<unknown> }) {
    useImperativeHandle(ref, () => commands, []);
    return <View {...props} testID={name} />;
  },
};

const all = (name: string) => screen.queryAllByTestId(name, { includeHiddenElements: true });
export const has = (name: string) => all(name).length > 0;

// A document opened over another one comes last.
export function view(name: string) {
  const found = all(name).at(-1);
  if (!found) throw new Error(name + ' is not on the screen');
  return found;
}

const pageOf = (name: string) => JSON.parse(view(name).props.page);
const pages = () => all('ReaderScreenView').map(item => ({ item, page: JSON.parse(item.props.page) }));

// Whole screens and bars that share one native view, told apart by their kind.
export const screens = () => pages().map(({ page }) => page.kind as string);
export function screenPage(kind: string) {
  const found = pages().findLast(({ page }) => page.kind === kind);
  if (!found) throw new Error(kind + ' is not on the screen');
  return found.page;
}
export function send(kind: string, action: string, value = '', detail = '') {
  const found = pages().findLast(({ page }) => page.kind === kind);
  if (!found) throw new Error(kind + ' is not on the screen');
  return fireEvent(found.item, 'onScreenAction', { nativeEvent: { action, value, detail } });
}

export const sheet = () => pageOf('ReaderSheetView');
export const choices = () => sheet().choices.map((choice: { label: string }) => choice.label) as string[];
export const answer = (action: string, value = '') =>
  fireEvent(view('ReaderSheetView'), 'onScreenAction', { nativeEvent: { action, value } });
export function choose(label: string) {
  expect(choices()).toContain(label);
  return answer('choose', label);
}

interface Run { text: string; link?: number }
interface Block { kind: string; text?: string; heading?: number; target?: number; runs?: Run[] }
export const note = () => pageOf('ReaderNoteView');
export const blocks = () => JSON.parse(view('ReaderNoteView').props.blocks) as Block[];
// Like the native screen, show no text while loading. After a failure the screen must not even get the text.
export function noteText() {
  if (!has('ReaderNoteView')) return '';
  return note().loading ? '' : blocks().map(block => block.text ?? block.runs?.map(run => run.text).join('') ?? '').join('\n');
}
export const tapNote = (action: string, value = '') =>
  fireEvent(view('ReaderNoteView'), 'onNoteAction', { nativeEvent: { action, value } });
export function follow(text: string) {
  // A link alone on its line is a button of its own.
  const link = blocks().flatMap((block): Run[] => block.kind === 'link' ? [{ text: block.text!, link: block.target }] : block.runs ?? [])
    .find(run => run.text === text)?.link;
  if (link === undefined) throw new Error('No link: ' + text);
  return tapNote('link', String(link));
}

export const header = () => view('ReaderHeaderView').props;
export const tapHeader = (action: 'back' | 'full' | 'options') =>
  fireEvent(view('ReaderHeaderView'), 'onHeaderAction', { nativeEvent: { action } });

export const tabs = () => view('VaultTabsView').props;
export const list = (tab: 'browse' | 'gallery' | 'results' = 'browse') => JSON.parse(tabs()[tab]);
export function names(tab?: 'browse' | 'gallery' | 'results') {
  return (list(tab).rows as { item?: { name: string }; other?: { name: string }; folder?: { name: string } }[])
    .flatMap(row => [row.folder?.name, row.item?.name, row.other?.name]).filter(name => name !== undefined);
}
export const vault = (tab: Destination, action: string, value = '') =>
  fireEvent(view('VaultTabsView'), 'onVaultAction', { nativeEvent: { tab, action, value } });
export const go = (tab: Destination) => vault(tab, tabs().selected === tab ? 'reselect' : 'select');

export const saved = () => pageOf('SavedListView');
export const tapSaved = (action: string, value = '') =>
  fireEvent(view('SavedListView'), 'onSavedAction', { nativeEvent: { action, value } });

export const consent = () => has('ReaderConsentView');
export const decide = (decision: string) =>
  fireEvent(view('ReaderConsentView'), 'onDecision', { nativeEvent: { decision } });
