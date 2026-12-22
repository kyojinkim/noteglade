import { mediaKind } from '../../reader/files';
import { parent, type Entry } from '../../server/catalog';

export type Mode = 'browse' | 'gallery' | 'search' | 'chooseHome';
export const filters = ['All types', 'Notes', 'HTML', 'Images', 'PDF'] as const;
export type Filter = typeof filters[number];
export const folderOrders = ['Name A–Z', 'Name Z–A', 'Most files first'] as const;
export const galleryOrders = ['Recently opened', 'Name A–Z', 'Folder A–Z'] as const;

export const keyOf = (item: Entry) => item.kind + ':' + item.id;
export const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const titleOf = (item: Entry) =>
  item.title || item.name.replace(/\.(md|markdown|html?|pdf|png|jpe?g|gif|webp|heic|heif)$/i, '') || item.name;

// A time today, or the date of an earlier day.
export function dayOrTime(value: number) {
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function typeOf(item: Entry) {
  if (item.kind === 'note') return /\.html?$/i.test(item.name) ? 'HTML' : 'Note';
  const media = mediaKind(item.name);
  return media === 'image' ? 'Image' : media === 'pdf' ? 'PDF' : 'File';
}

export function matchesFilter(item: Entry, filter: Filter) {
  const type = typeOf(item);
  return filter === 'All types' || filter === type || filter === type + 's';
}

export interface Folder {
  path: string;
  name: string;
  folders: Folder[];
  documents: Entry[];
  total: number;
}

// Preserve empty folders and infer ancestors if only descendants were listed.
// Build counts once per catalog, not once for each row as the user scrolls.
export function directory(entries: Entry[]) {
  const paths = new Map<string, Folder>();
  function add(path: string) {
    const folder: Folder = { path, name: leaf(path), folders: [], documents: [], total: 0 };
    paths.set(path, folder);
    return folder;
  }
  const root = add('');
  const docs = new Map<string, Entry>();
  for (const item of entries) {
    const file = item.kind !== 'folder';
    let here = root;
    const parts = item.path.split('/');
    if (file) {
      docs.set(keyOf(item), item);
      parts.pop();
      here.total++;
    }
    for (const name of parts) {
      const path = here.path ? here.path + '/' + name : name;
      let child = paths.get(path);
      if (!child) {
        child = add(path);
        here.folders.push(child);
      }
      here = child;
      if (file) here.total++;
    }
    if (file) here.documents.push(item);
  }
  return { root, paths, docs };
}

export function sortFolders(folders: Folder[], order: typeof folderOrders[number]) {
  return [...folders].sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    if (order === 'Most files first') return b.total - a.total || byName;
    return order === 'Name Z–A' ? -byName : byName;
  });
}

export function sortGallery(docs: Entry[], order: typeof galleryOrders[number], recent: Entry[]) {
  if (order === 'Recently opened') {
    const rank = new Map(recent.map((item, index) => [keyOf(item), index]));
    return [...docs].sort((a, b) => (rank.get(keyOf(a)) ?? rank.size) - (rank.get(keyOf(b)) ?? rank.size));
  }
  return [...docs].sort((a, b) => {
    const byFolder = parent(a.path).localeCompare(parent(b.path));
    const byName = titleOf(a).localeCompare(titleOf(b));
    return order === 'Folder A–Z' ? byFolder || byName : byName || byFolder;
  });
}

// Always resolve against current access. Previous results and recent IDs can
// outlive a rename or a permission change, even within the same vault.
export function visible(items: Entry[], docs: ReadonlyMap<string, Entry>, folder = '') {
  const result: Entry[] = [];
  for (const item of items) {
    const current = docs.get(keyOf(item));
    if (current && (!folder || current.path.startsWith(folder + '/'))) result.push(current);
  }
  return result;
}
