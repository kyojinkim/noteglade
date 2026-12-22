import { useEffect, useEffectEvent, useState } from 'react';
import type { Entry } from '../server/catalog';
import { problem } from '../server/client';
import { searchSaved, type SavedItem, type Scope } from '../storage/library';

interface Result { source: Scope; term: string; items?: SavedItem[]; entries?: Entry[]; error?: string }

// Returning to the app confirms saved items one at a time. Keep the previous
// result meanwhile. The caller resolves it against the items it may show now.
export function useSavedSearch(source: Scope | undefined, items: SavedItem[] | undefined, term: string, active: boolean) {
  const [result, setResult] = useState<Result>();
  const current = source && result?.source.vault === source.vault && result.source.account === source.account &&
    result.source.base === source.base && result.term === term ? result : undefined;
  const stale = !current || current.items !== items;
  const latest = useEffectEvent(() => items);

  useEffect(() => {
    if (!active || !term || !source || !stale) return;
    let cancelled = false;
    // Not restarted by each newly confirmed item, or a long list would never be searched.
    const timer = setTimeout(() => {
      const request = { source, term, items: latest() };
      searchSaved(source, term).then(entries => {
        if (!cancelled) setResult({ ...request, entries });
      }).catch(error => {
        if (!cancelled) setResult({ ...request, error: problem(error).message });
      });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [source, term, active, stale, result]);

  return {
    entries: current?.entries, error: current?.error, loading: !!source && !!term && !current,
    retry: () => setResult(undefined),
  };
}
