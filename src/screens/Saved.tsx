import { layout } from './ui';
import { Platform } from 'react-native';
import { requireNativeView } from 'expo';
import { useMemo, useState } from 'react';
import type { ViewProps } from 'react-native';
import { parent, type Entry } from '../server/catalog';
import type { SavedItem } from '../storage/library';
import { dayOrTime, filters, keyOf, matchesFilter, titleOf, typeOf, type Filter } from './library/model';
import { NativeScreen, NativeSheet } from './Native';

interface Props {
  items: SavedItem[]; offline: boolean; vault: string; allowed: boolean; busy: boolean;
  // At the last check this phone had no space for the new version of a copy.
  full: boolean;
  settings: () => void; back: () => void; browse: () => void; retry: () => void;
  open: (entry: Entry) => void; manage: (item: SavedItem) => void;
}

type SavedAction = { action: string; value: string };
const List = requireNativeView<ViewProps & {
  page: string; onSavedAction: (event: { nativeEvent: SavedAction }) => void;
}>('ReaderIO', 'SavedListView');

const categories = ['PDFs', 'Images', 'Notes & HTML'];
const symbols = { Note: 'doc.text', HTML: 'chevron.left.forwardslash.chevron.right', Image: 'photo', PDF: 'doc.richtext', File: 'doc' } as const;

function size(bytes: number) {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  if (bytes < 1000) return bytes + ' B';
  return Math.round(bytes / 1000) + ' KB';
}

// The native byte count includes each linked blob once per item, even when
// the link is pending. Extract the body size before counting visible assets.
function breakdown(items: SavedItem[]) {
  const seen = new Set<string>();
  const counts: [number, number, number] = [0, 0, 0];
  for (const item of items) {
    if (item.pending) continue;
    let body = item.bytes;
    const local = new Set<string>();
    for (const asset of item.assets) {
      if (!local.has(asset.blob)) body -= asset.size;
      local.add(asset.blob);
      if (asset.pending || seen.has(asset.blob)) continue;
      seen.add(asset.blob);
      counts[asset.kind === 'pdf' ? 0 : asset.kind === 'image' ? 1 : 2] += asset.size;
    }
    counts[2] += Math.max(0, body);
  }
  return counts;
}

export function usage(items: SavedItem[]) {
  return size(breakdown(items).reduce((total, part) => total + part, 0));
}

const count = (items: unknown[]) => items.length + (items.length === 1 ? ' item' : ' items');

function describe(item: SavedItem) {
  const { entry, partial, checkedAt } = item;
  const title = titleOf(entry), type = typeOf(entry);
  const date = dayOrTime(checkedAt);
  // A file on its own has no text. Its copy lacks something when this phone cannot show the file.
  const file = entry.kind === 'file';
  const status = !partial ? type + ' · ' + usage([item]) : file ? type : 'Text saved';
  const issue = file ? 'This phone can’t show this file' :
    item.assets.some(asset => asset.pending) ? 'Some files need an access check' : 'Some files weren’t saved';
  return {
    id: keyOf(entry), title, type, status: status + ' · ' + date, icon: symbols[type],
    warning: partial ? issue : undefined,
    label: [title, parent(entry.path) || 'Vault root', type, partial ? (file ? '' : 'Text saved, ') + issue : 'available offline', 'updated ' + date].join(', '),
  };
}

export function Saved({ items, vault, settings, open, manage, retry, busy, full, offline, allowed, browse, back }: Props) {
  const [filter, setFilter] = useState<Filter>('All types');
  const [detail, setDetail] = useState(false);
  const visible = useMemo(() => items.filter(item => !item.pending), [items]);
  const hidden = items.length - visible.length;
  const rows = useMemo(() => visible.filter(({ entry }) => matchesFilter(entry, filter))
    .sort((a, b) => Number(b.partial) - Number(a.partial)), [visible, filter]);

  // The native list only knows current display values. Re-resolve every
  // tap against visible rows because permissions can change mid-gesture.
  function handle({ nativeEvent: { action, value } }: { nativeEvent: SavedAction }) {
    switch (action) {
      case 'back': back(); break;
      case 'storage': setDetail(true); break;
      case 'empty': if (!items.length) (offline ? retry : allowed ? browse : settings)(); break;
      case 'retry': retry(); break;
      case 'clear': setFilter('All types'); break;
      case 'filter': {
        const next = filters.find(option => option === value);
        if (next) setFilter(next);
        break;
      }
      case 'manage':
      case 'open': {
        const item = rows.find(row => keyOf(row.entry) === value);
        if (item) {
          if (action === 'manage') manage(item);
          else open(item.entry);
        }
        break;
      }
    }
  }
  const page = {
    vault, summary: count(visible) + ' · ' + usage(visible), busy, full, hidden, total: visible.length, offline, allowed,
    matches: filter === 'All types' ? undefined : rows.length + (rows.length === 1 ? ' match' : ' matches'),
    filters, filter, rows: rows.map(describe),
  };
  return <>
    {Platform.OS === 'android' ? <NativeScreen page={{ ...page, kind: 'saved' }}
      act={(action, value) => handle({ nativeEvent: { action, value } })} /> :
      <List style={layout.flex} page={JSON.stringify(page)} onSavedAction={handle} />}
    {detail && visible.length > 0 && <NativeSheet act={action => { setDetail(false); if (action === 'settings') settings(); }}
      page={{ kind: 'storage', title: hidden ? 'Available items' : 'On this phone', amount: usage(visible), count: count(visible),
        parts: breakdown(visible).map((bytes, index) => ({ name: categories[index], size: size(bytes), bytes })) }} />}
  </>;
}
