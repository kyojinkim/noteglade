import { useAndroidBack } from './androidBack';
import { Platform } from 'react-native';
import { requireNativeView } from 'expo';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, type ViewProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { parent, type Entry } from '../server/catalog';
import { directory, filters, folderOrders, galleryOrders, keyOf, leaf, titleOf, typeOf } from './library/model';
import { rowKey } from './library/results';
import { useLibrary, type LibraryProps } from './library/useLibrary';
import { NativeScreen } from './Native';
import type { SavedItem } from '../storage/library';

export type Destination = 'home' | 'browse' | 'gallery' | 'saved' | 'settings' | 'search';
type SearchScope = 'vault' | 'folder' | 'saved';
type Marks = ReadonlyMap<string, 'saved' | 'partial'>;
interface Action { tab: Destination; action: string; value: string }

interface NativeProps extends ViewProps {
  selected: Destination; fullScreen: boolean; searchActive: boolean;
  browse: string; gallery: string; results: string; refreshDone: string;
  onVaultAction: (event: { nativeEvent: Action }) => void;
}

const Host = requireNativeView<NativeProps>('ReaderIO', 'VaultTabsView');

const emptyTree = directory([]);

type Library = Omit<LibraryProps, 'mode' | 'active' | 'reset'> & { pullRefresh?: () => Promise<void> };
interface Props {
  library: Library;
  downloads: NonNullable<LibraryProps['savedSearch']>;
  selected: Destination;
  select: (tab: Destination, reselect?: boolean) => void;
  visited: Partial<Record<'browse' | 'gallery', number>>;
  active: boolean; visible: boolean; fullScreen: boolean;
  // Settings also shows the saved items.
  home: ReactNode; settings: ReactNode;
}

function usePage(props: LibraryProps, tree: ReturnType<typeof directory>, visible: boolean,
  searchScope?: SearchScope, scopeFolder?: string, marks?: Marks) {
  // Defer building rows for unvisited tabs, particularly the sorted gallery.
  const model = useLibrary(props, visible ? tree : emptyTree);
  const { data, local, reset, previews } = props;
  // Where every row is a saved copy, a mark on each row says nothing. A partial copy is still worth a warning.
  const copies = !!local || searchScope === 'saved';
  const { rows, title, folder, history, term, prompt, headerLabel, gallery, galleryOrder, folderOrder,
    folded, filter, grid, single, loading, missing, error, noMatches, emptyVault, docs, browseRoot } = model;

  // Don't replicate the tree or pass a session, file handle or document body over the bridge.
  const snapshot = useMemo(() => {
    if (!visible) return '';
    // Next to an opening order, the date of the last edit reads as the date of opening.
    const opened = !term.trim() && (history || (!!searchScope && !folder));
    function describe(item: Entry, dated: boolean) {
      const mark = marks?.get(keyOf(item));
      return { id: keyOf(item), name: titleOf(item), folder: parent(item.path), type: typeOf(item),
        updatedAt: dated ? item.updatedAt : undefined, preview: previews.get(keyOf(item)),
        saved: copies && mark === 'saved' ? undefined : mark };
    }
    return JSON.stringify({
      title: folder ? leaf(folder) : title, vault: data.vault.name, folder, history, term, prompt, reset,
      searchScope, scopeFolder,
      heading: headerLabel, count: docs.length, offline: !!local, folded, filter, filters, grid, single,
      order: gallery ? galleryOrder : folderOrder, orders: gallery ? galleryOrders : folderOrders,
      loading, missing, error,
      blank: noMatches ? 'No matches' : emptyVault ? 'No documents yet' : history ? 'No recent documents' : 'No documents',
      rows: missing ? [] : rows.map(row => {
        const base = { id: rowKey(row), kind: row.kind };
        if ('folder' in row) {
          const { path, name, total } = row.folder;
          return { ...base, folder: { path, name, count: total, place: row.place } };
        }
        if (row.kind === 'notice') return { ...base, notice: row.notice };
        if (row.kind === 'places') return { ...base, count: row.count };
        if (row.kind === 'more' || row.kind === 'morePlaces') return { ...base, count: row.left };
        if ('item' in row) {
          const dated = !opened && !(browseRoot && row.kind === 'grid');
          return { ...base, item: describe(row.item, dated), other: row.other && describe(row.other, dated) };
        }
        return base;
      }),
    });
  }, [visible, data.vault.name, local, reset, previews, marks, copies, rows, title, folder, history, term, prompt, headerLabel, searchScope, scopeFolder,
    gallery, galleryOrder, folderOrder, folded, filter, grid, single, loading, missing, error, noMatches, emptyVault, docs.length, browseRoot]);

  function handle({ action, value }: Action) {
    switch (action) {
      case 'open': {
        // An action can arrive after a refresh or a vault access change.
        const current = tree.docs.get(value);
        if (current && !missing && rows.some(row => 'item' in row &&
          (row.item === current || row.other === current))) model.read(current);
        break;
      }
      case 'folder': if (value && tree.paths.has(value)) model.enter(value); break;
      case 'ancestor': if (tree.paths.has(value)) model.ancestor(value); break;
      case 'root': model.showRoot(); break;
      case 'query': if (searchScope || model.picker) model.change(value); break;
      case 'layout': model.toggleGrid(); break;
      case 'recent': model.showRecent(); break;
      case 'retry': model.retry(); break;
      case 'scan': model.scan(); break;
      case 'more': model.showMore(); break;
      case 'places': model.showFolders(); break;
      case 'fold': model.setPage({ ...model.page, folded: !folded }); break;
      case 'filter': {
        const filter = filters.find(item => item === value);
        if (filter) model.setPage({ ...model.page, filter });
        break;
      }
      case 'sort': {
        if (gallery) {
          const order = galleryOrders.find(item => item === value);
          if (order) model.sortBy(order);
        } else {
          const order = folderOrders.find(item => item === value);
          if (order) model.setFolderOrder(order);
        }
        break;
      }
    }
  }
  return { snapshot, handle, folder: model.page.folder, history, goBack: () => missing ? model.showRoot() : model.ancestor(parent(model.page.folder)) };
}

function useMarks(items: SavedItem[]) {
  return useMemo(() => {
    const marks = new Map<string, 'saved' | 'partial'>();
    for (const { entry, pending, partial } of items) {
      if (!pending) marks.set(keyOf(entry), partial ? 'partial' : 'saved');
    }
    return marks;
  }, [items]);
}

export function HomeChooser({ library, items, active, close }: {
  library: LibraryProps; items: SavedItem[]; active: boolean; close: () => void;
}) {
  const tree = useMemo(() => directory(library.data.entries), [library.data.entries]);
  const page = usePage(library, tree, true, undefined, undefined, useMarks(items));
  const value = useMemo(() => ({ ...JSON.parse(page.snapshot) as object, kind: 'home' }), [page.snapshot]);
  return <NativeScreen page={value} act={(action, value) => {
    if (!active) return;
    if (action === 'close') close();
    else if (action === 'refresh') library.reload();
    else page.handle({ tab: 'browse', action, value });
  }} />;
}

export function VaultTabs({ library, downloads, selected, select, visited, active, visible, fullScreen, home, settings }: Props) {
  const { data } = library;
  const tree = useMemo(() => directory(data.entries), [data.entries]);
  const marks = useMarks(downloads.items);
  const browse = usePage({ ...library, mode: 'browse', reset: visited.browse ?? 0, active: active && selected === 'browse' },
    tree, visible && visited.browse !== undefined, undefined, undefined, marks);
  const gallery = usePage({ ...library, mode: 'gallery', reset: visited.gallery ?? 0, active: active && selected === 'gallery' },
    tree, visible && visited.gallery !== undefined, undefined, undefined, marks);
  const [choice, setChoice] = useState<SearchScope>('vault');
  const searching = selected === 'search';
  const initialScope = selected === 'browse' && browse.folder ? 'folder'
    : selected === 'saved' || library.local ? 'saved' : 'vault';
  const searchScope = searching ? (library.local && choice === 'vault' ? 'saved' : choice) : initialScope;
  const savedSearch = searchScope === 'saved' || library.local ? downloads : undefined;
  const items = savedSearch?.items;
  // Use live catalog entries for both recent suggestions and hits, and drop
  // removed or unverified pins even while an old search is in flight.
  const searchTree = useMemo(() => {
    if (!items) return tree;
    const docs = new Map<string, Entry>();
    for (const { entry, pending } of items) {
      const current = tree.docs.get(keyOf(entry));
      if (!pending && current) docs.set(keyOf(entry), current);
    }
    return { ...tree, docs };
  }, [items, tree]);
  const results = usePage({ ...library, mode: 'search', reset: Number(searching), active: active && searching,
    savedSearch, searchFolder: searchScope === 'folder' ? browse.folder : undefined },
    searchTree, visible, searchScope, browse.folder || undefined, marks);

  const pulling = useRef(false);
  const [refreshing, setRefreshing] = useState<Destination>();
  const [refreshDone, setRefreshDone] = useState('');
  async function pull({ tab, value }: Action) {
    if (!active || tab !== selected || pulling.current) {
      if (value) setRefreshDone(value);
      return;
    }
    pulling.current = true;
    setRefreshing(tab);
    try {
      if (library.pullRefresh) await library.pullRefresh();
      else library.reload();
    } finally {
      pulling.current = false;
      setRefreshing(undefined);
      if (value) setRefreshDone(value);
    }
  }

  function handle({ nativeEvent: event }: { nativeEvent: Action }) {
    if (event.action === 'refresh') { void pull(event); return; }
    if (!active) return;
    const { tab, action } = event;
    if (action === 'select' || action === 'reselect') {
      if (tab === 'search' && !searching) setChoice(initialScope);
      select(tab, action === 'reselect');
    } else if (tab === selected) {
      if (tab === 'search' && action === 'scope') {
        const { value } = event;
        if (value === 'saved' || (value === 'folder' && browse.folder) || (value === 'vault' && !library.local)) {
          setChoice(value);
        }
      }
      else if (tab === 'search' && action === 'folder') {
        browse.handle(event);
        select('browse');
      } else if (tab === 'browse') browse.handle(event);
      else if (tab === 'gallery') gallery.handle(event);
      else if (tab === 'search') results.handle(event);
    }
  }

  const browsing = selected === 'browse' ? browse : selected === 'gallery' ? gallery : undefined;
  useAndroidBack(active && !!(browsing?.history || browsing?.folder), () => {
    browsing?.goBack();
  });
  if (Platform.OS === 'android') {
    const current = selected === 'search' ? results : selected === 'browse' ? browse : gallery;
    return <SafeAreaView style={[StyleSheet.absoluteFill, !visible && { display: 'none' }]}>
      {selected === 'home' ? home : selected === 'settings' || selected === 'saved' ? settings :
        <NativeScreen key={selected} page={{ ...JSON.parse(current.snapshot || '{}'), kind: 'library', tab: selected, refreshing: refreshing === selected }}
          act={(action, value) => handle({ nativeEvent: { tab: selected, action, value } })} />}
      {!fullScreen && <NativeScreen style={{ height: 80 }} page={{ kind: 'tabs', selected }}
        act={(_, tab) => handle({ nativeEvent: { tab: tab as Destination, action: tab === selected ? 'reselect' : 'select', value: '' } })} />}
    </SafeAreaView>;
  }
  return <Host style={[StyleSheet.absoluteFill, !visible && { display: 'none' }]}
    accessibilityElementsHidden={!visible} selected={selected === 'saved' ? 'settings' : selected} fullScreen={fullScreen} searchActive={active && searching}
    browse={browse.snapshot} gallery={gallery.snapshot} results={results.snapshot} refreshDone={refreshDone} onVaultAction={handle}>
    {/* Reader keeps its own content clear of the bottom edge. */}
    <SafeAreaView collapsable={false} style={StyleSheet.absoluteFill}
      edges={['top', 'left', 'right']}>{home}</SafeAreaView>
    {/* SwiftUI owns the vertical insets. The offline banner above saved items needs the top one. */}
    <SafeAreaView collapsable={false} style={StyleSheet.absoluteFill}
      edges={library.local && selected === 'saved' ? ['top', 'left', 'right'] : ['left', 'right']}>{settings}</SafeAreaView>
  </Host>;
}
