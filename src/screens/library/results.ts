import { parent, type Entry } from '../../server/catalog';
import type { SearchNotice } from '../../search/useSearch';
import { keyOf, type Folder } from './model';

export type Row =
  | { kind: 'folders' | 'heading' | 'recent' | 'blank' }
  | { kind: 'places'; count: number }
  | { kind: 'more' | 'morePlaces'; left: number }
  | { kind: 'notice'; notice: SearchNotice }
  | { kind: 'folder'; folder: Folder; place?: string }
  | { kind: 'hit' | 'list' | 'grid'; item: Entry; other?: Entry };

export function rowKey(row: Row) {
  if ('folder' in row) return 'folder:' + row.folder.path;
  if ('item' in row) return row.kind + ':' + keyOf(row.item);
  return row.kind;
}

export function append(rows: Row[], docs: Entry[], kind: 'grid' | 'list' | 'hit', single: boolean) {
  const step = kind === 'grid' && !single ? 2 : 1;
  for (let i = 0; i < docs.length; i += step) {
    rows.push({ kind, item: docs[i]!, other: step === 2 ? docs[i + 1] : undefined });
  }
}

interface Results {
  folders: Folder[]; allFolders: boolean;
  docs: Entry[]; limit: number; notice?: SearchNotice; kind: 'grid' | 'list' | 'hit'; single: boolean;
}

// Enough to reach a folder while the first files stay visible above the keyboard.
const PLACES = 3;

export function resultRows({ folders, allFolders, docs, limit, notice, kind, single }: Results) {
  const rows: Row[] = [];
  if (folders.length) {
    // A button for a single folder would take as much room as the folder.
    const all = allFolders || folders.length <= PLACES + 1;
    rows.push({ kind: 'places', count: folders.length });
    for (const folder of all ? folders : folders.slice(0, PLACES)) {
      rows.push({ kind: 'folder', folder, place: parent(folder.path) || 'Vault root' });
    }
    if (!all) rows.push({ kind: 'morePlaces', left: folders.length - PLACES });
  }
  if (docs.length || !folders.length) rows.push({ kind: 'heading' });
  // Progress and its outcome go last, so that a reply doesn't move the results.
  if (notice && !notice.last) rows.push({ kind: 'notice', notice });
  append(rows, docs.slice(0, limit), kind, single);
  if (docs.length > limit) rows.push({ kind: 'more', left: docs.length - limit });
  if (notice?.last) rows.push({ kind: 'notice', notice });
  // Never claim that nothing matches while some documents are unchecked.
  if (!docs.length && !folders.length && !notice) rows.push({ kind: 'blank' });
  return rows;
}
