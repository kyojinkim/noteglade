import { useEffect, useMemo, useState } from 'react';
import { Platform, useWindowDimensions } from 'react-native';
import { useSearch } from '../../search/useSearch';
import { matchFolders } from '../../search/words';
import { parent, type Catalog, type Entry } from '../../server/catalog';
import type { Client, ReaderError } from '../../server/client';
import type { SavedItem, Scope } from '../../storage/library';
import {
  directory, folderOrders, galleryOrders, keyOf, leaf, matchesFilter, sortFolders, sortGallery,
  visible, type Filter, type Mode,
} from './model';
import { append, resultRows, type Row } from './results';

export interface LibraryProps {
  local?: Scope;
  searchFolder?: string;
  savedSearch?: { scope: Scope; items: SavedItem[] };
  refused?: (reason: ReaderError, entry?: Entry) => void;
  mode: Mode; data: Catalog; client: Client; active: boolean; recent: Entry[];
  open: (item: Entry) => void; reload: () => void; expired: () => void;
  reset: number; previews: ReadonlyMap<string, string>;
  // Browse starts in this folder after an app restart, and reports the folder it shows.
  start?: { folder: string };
  onFolder?: (path: string) => void;
}

interface Page {
  folder: string; history: boolean; term: string; filter: Filter; folded: boolean; limit: number; allFolders: boolean;
}

const PAGE = 200;
const SUGGESTED = 8;

function initialLayout() {
  const previews = Platform.OS !== 'android';
  return { folder: previews, gallery: previews, search: false, history: false };
}
const root: Page = { folder: '', history: false, term: '', filter: 'All types', folded: false, limit: PAGE, allFolders: false };
const titles = { browse: 'Browse', gallery: 'Gallery', chooseHome: 'Choose Home', search: 'Search' };
export function useLibrary(props: LibraryProps, sharedTree?: ReturnType<typeof directory>) {
  const { data, recent, mode, open, reset, searchFolder, savedSearch, onFolder } = props;
  const start = mode === 'browse' ? props.start : undefined;
  const [page, setPage] = useState(() => start ? { ...root, folder: start.folder } : root);
  const [origin, setOrigin] = useState(root);
  const [folderOrder, setFolderOrder] = useState<typeof folderOrders[number]>('Name A–Z');
  const [galleryOrder, setGalleryOrder] = useState<typeof galleryOrders[number]>('Recently opened');
  const [layout, setLayout] = useState(initialLayout);
  const { width, fontScale } = useWindowDimensions();
  const single = width < 304 || width / fontScale < 208;
  const { term, filter, history, folded, limit, allFolders } = page;
  const query = term.trim().normalize();
  const tree = useMemo(() => sharedTree ?? directory(data.entries), [sharedTree, data.entries]);
  const here = tree.paths.get(page.folder) ?? tree.root;
  const folder = here.path;
  const missing = folder !== page.folder;
  const gallery = mode === 'gallery', picker = mode === 'chooseHome', searching = mode === 'search';
  const browseRoot = mode === 'browse' && !folder && !history;
  const view = folder ? 'folder' : history ? 'history' : gallery ? 'gallery' : 'search';
  const grid = !picker && layout[view];
  const [galleryRank, setGalleryRank] = useState<Entry[]>();
  // The native tab host must stay mounted when a collection is reselected.
  const [lastReset, setLastReset] = useState(reset);
  if (lastReset !== reset) {
    setLastReset(reset);
    setPage(root);
    setOrigin(root);
    setFolderOrder('Name A–Z');
    setGalleryOrder('Recently opened');
    setGalleryRank(undefined);
    setLayout(initialLayout);
  }
  const [lastStart, setLastStart] = useState(start);
  if (lastStart !== start) {
    setLastStart(start);
    if (start) setPage({ ...root, folder: start.folder });
  }
  useEffect(() => { if (mode === 'browse') onFolder?.(page.folder); }, [mode, onFolder, page.folder]);
  const recentDocs = useMemo(() => visible(recent, tree.docs, searchFolder), [recent, tree, searchFolder]);
  // Everything that a search may return, unless that is the whole vault.
  // Only Search and the Home picker have a search field, and neither opens a folder.
  const scope = useMemo(() => {
    if (!query || (!searchFolder && filter === 'All types')) return;
    return visible([...tree.docs.values()], tree.docs, searchFolder).filter(item => matchesFilter(item, filter));
  }, [query, searchFolder, filter, tree]);
  const search = useSearch({ ...props, term: query, scope });
  const savedDocs = savedSearch?.items;
  const hits = useMemo(() => {
    if (!savedDocs) return search.hits;
    // An older result can name a copy that was stored again under another path.
    const paths = new Map(savedDocs.map(({ entry }) => [keyOf(entry), entry.path]));
    return search.hits.filter(hit => paths.get(keyOf(hit)) === hit.path);
  }, [search.hits, savedDocs]);
  const docs = useMemo(() => {
    if (browseRoot) return here.documents;
    if (!query && searching) return recentDocs.slice(0, SUGGESTED);
    let found = query ? visible(hits, tree.docs, searchFolder)
      : folder ? here.documents : history ? recentDocs : [...tree.docs.values()];
    if (picker) return found.filter(doc => doc.kind === 'note');
    if (filter !== 'All types') found = found.filter(item => matchesFilter(item, filter));
    return gallery ? sortGallery(found, galleryOrder, galleryRank ?? recentDocs) : found;
  }, [browseRoot, here, query, searching, folder, searchFolder, recentDocs, hits, tree, history, picker, filter, gallery, galleryOrder, galleryRank]);

  // A folder opens in Browse, which shows more than the saved items unless the phone is offline.
  const foldersMatch = !!query && searching && filter === 'All types' && (!savedSearch || !!props.local);
  const folders = useMemo(() => !foldersMatch ? [] : matchFolders(tree.paths.values(), query)
    .filter(item => !searchFolder || item.path.startsWith(searchFolder + '/')), [foldersMatch, tree, query, searchFolder]);

  // Matching names are useful before, and without, a reply from the server.
  const found = docs.length + folders.length > 0;
  const loading = search.loading && !found;
  const error = found ? undefined : search.error;
  const { notice } = search;

  const rows = useMemo(() => {
    const rows: Row[] = [];
    if (loading || error) return rows;
    const kind = grid ? 'grid' : query && searching ? 'hit' : 'list';
    if (query) return resultRows({ folders, allFolders, docs, limit, notice, kind, single });
    const showFolders = (browseRoot || folder) && here.folders.length > 0;
    if (showFolders) {
      rows.push({ kind: 'folders' });
      if (!folded) {
        for (const folder of sortFolders(here.folders, folderOrder)) rows.push({ kind: 'folder', folder });
      }
    }
    if (docs.length || !showFolders || here.documents.length) {
      if (docs.length || (!browseRoot && (gallery || filter !== 'All types'))) rows.push({ kind: 'heading' });
      if (docs.length) append(rows, docs, kind, single);
      else if (!searching) rows.push({ kind: 'blank' });
    }
    if (browseRoot) {
      const other = recentDocs.filter(item => parent(item.path));
      if (other.length) {
        rows.push({ kind: 'recent' });
        append(rows, folded ? other : other.slice(0, 4), Platform.OS === 'android' ? 'list' : 'grid', single);
      }
    }
    return rows;
  }, [loading, error, browseRoot, folder, query, here, folded, folderOrder, folders, allFolders, docs, gallery, filter, grid, searching, single, recentDocs, limit, notice]);

  function enter(path: string) {
    if (!folder) setOrigin(page);
    setPage({ ...root, folder: path });
  }
  function read(item: Entry) {
    // Opening a card updates Recent. Don't move that card out from under the reader.
    if (gallery && !galleryRank && galleryOrder === 'Recently opened') setGalleryRank(recentDocs);
    open(item);
  }
  const change = (term: string) => setPage({ ...page, term, limit: PAGE, allFolders: false, filter: term.trim() ? filter : 'All types' });
  const title = history ? 'Recent' : titles[mode];
  const prompt = 'Search ' + (searchFolder ? leaf(searchFolder) : savedSearch ? 'saved items' : picker ? 'notes and HTML' : 'this vault');
  const emptyVault = !tree.docs.size && !folder && !picker && !history;
  const noMatches = !!query || filter !== 'All types';
  const headerLabel = query ? 'Results' : history || searching ? 'Recently opened' : picker ? 'Notes and HTML' : 'Documents';

  function ancestor(path: string) { setPage(path ? { ...root, folder: path } : origin); }
  function showRecent() { setOrigin(page); setPage({ ...root, history: true }); }
  function sortBy(order: typeof galleryOrders[number]) { setGalleryOrder(order); setGalleryRank(undefined); }
  function showRoot() { setPage(root); }
  function showMore() { setPage({ ...page, limit: limit + PAGE }); }
  function showFolders() { setPage({ ...page, allFolders: true }); }
  function toggleGrid() { setLayout({ ...layout, [view]: !grid }); }

  return {
    page, setPage, folderOrder, setFolderOrder, galleryOrder, sortBy, single,
    term, filter, history, folded, folder, missing, loading, error, retry: search.retry, scan: search.scan, gallery, picker,
    browseRoot, grid, docs, rows, enter, read, change, title, prompt, emptyVault, noMatches, headerLabel,
    ancestor, showRoot, showRecent, showMore, showFolders, toggleGrid,
  };
}
