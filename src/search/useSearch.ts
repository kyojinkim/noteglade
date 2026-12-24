import { useMemo } from 'react';
import type { Catalog, Entry } from '../server/catalog';
import type { Client, ReaderError } from '../server/client';
import type { SavedItem, Scope } from '../storage/library';
import { useBodySearch } from './useBodySearch';
import { useSavedSearch } from './useSavedSearch';
import { matchNames } from './words';

export interface SearchNotice {
  text: string; busy?: boolean; last?: boolean; action?: 'retry' | 'scan'; label?: string;
}

interface Options {
  client: Client; data: Catalog; active: boolean; term: string; scope?: Entry[];
  local?: Scope; savedSearch?: { scope: Scope; items: SavedItem[] };
  expired: () => void; refused?: (reason: ReaderError, entry?: Entry) => void;
}

const count = (n: number, name: string) => n + ' ' + name + (n === 1 ? '' : 's');

export function useSearch({ term, local, savedSearch, ...options }: Options) {
  const { data, active } = options;
  const source = savedSearch?.scope ?? local, items = savedSearch?.items;
  const saved = useSavedSearch(source, items, term, active);
  const bodies = useBodySearch({ ...options, term: source ? '' : term });
  const names = useMemo(() => matchNames(data.entries, term), [data.entries, term]);
  const settled = !bodies.loading && !bodies.scanning;

  // Names come first and never wait for the server. Later matches only follow
  // them, so a row does not move while someone is about to tap it.
  const hits = useMemo(() => {
    if (!term) return [];
    if (!source) return [...new Set([...names.named, ...bodies.hits, ...settled ? names.placed : []])];
    // Only the local index decides what is saved. Names decide its order.
    const found = new Map(saved.entries?.map(entry => [entry.kind + ':' + entry.id, entry]));
    const first = names.named.flatMap(entry => found.get(entry.kind + ':' + entry.id) ?? []);
    return [...new Set([...first, ...found.values()])];
  }, [term, source, names, bodies.hits, settled, saved.entries]);

  if (source) {
    const hidden = term ? items?.filter(item => item.pending).length ?? 0 : 0;
    const notice: SearchNotice | undefined = hidden ?
      { text: count(hidden, 'saved item') + ' hidden until access is confirmed.' } : undefined;
    return { hits, loading: saved.loading, error: saved.error, notice, retry: saved.retry, scan: bodies.more };
  }

  const { failed, waiting } = bodies;
  let notice: SearchNotice | undefined, error: string | undefined;
  if (failed) {
    // A search route that's missing doesn't mean that a document is.
    error = failed.kind === 'missing' ? 'This server can’t search inside documents.' : failed.message;
    notice = { text: 'Only names were searched. ' + error, action: 'retry', label: 'Try again' };
  } else if (bodies.loading) notice = { text: 'Searching inside documents…', busy: true, last: true };
  else if (bodies.scanning) notice = { text: 'Checking ' + count(waiting, 'more note') + '…', busy: true, last: true };
  else if (bodies.scanFailed) {
    notice = { text: count(waiting, 'note') + ' couldn’t be checked.', action: 'retry', label: 'Try again' };
  } else if (bodies.paused) {
    notice = { text: count(waiting, 'older note') + ' not checked yet.', action: 'scan', label: 'Check more' };
  } else if (bodies.unread) notice = { text: 'Text inside some files couldn’t be checked.', last: true };
  else if (bodies.partial) {
    notice = { last: true, text: 'Only the closest matches are shown. Add a word or choose a folder to narrow the search.' };
  }
  return { hits, loading: bodies.loading, error, notice, retry: bodies.retry, scan: bodies.more };
}
