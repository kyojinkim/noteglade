import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keyOf } from '../screens/library/model';
import type { Entry } from '../server/catalog';
import { recentKeys, rememberRecent, type Credentials } from './secrets';

const MAX = 40;

// Keep only the order of the documents. Their names, paths and access always come
// from the catalog that is open now, so a moved item follows its new path, and one
// that is unavailable stays hidden without losing its place.
export function useRecent(credentials: Credentials, vault: string, entries: readonly Entry[], home?: Entry) {
  const [{ keys, loaded }, change] = useState<{ keys: string[]; loaded: boolean }>({ keys: [], loaded: false });
  const stored = useRef<string[]>(undefined);

  useEffect(() => {
    let disposed = false;
    async function load() {
      const saved = await recentKeys(credentials, vault);
      if (disposed) return;
      stored.current = saved;
      // A document may already be open, or the list cleared, before this reply.
      change(now => now.loaded ? now : { keys: [...new Set([...now.keys, ...saved])].slice(0, MAX), loaded: true });
    }
    // Without the old list, keep this one in memory instead of replacing it.
    load().catch(() => {});
    return () => { disposed = true; };
  }, [credentials, vault]);

  useEffect(() => {
    if (!loaded || stored.current?.join() === keys.join()) return;
    stored.current = keys;
    rememberRecent(credentials, vault, keys).catch(() => {});
  }, [credentials, vault, keys, loaded]);

  const add = useCallback((entry: Entry) => change(now =>
    ({ ...now, keys: [keyOf(entry), ...now.keys.filter(key => key !== keyOf(entry))].slice(0, MAX) })), []);
  const drop = useCallback((entry: Entry) => change(now =>
    ({ ...now, keys: now.keys.filter(key => key !== keyOf(entry)) })), []);
  const clear = useCallback(() => change({ keys: [], loaded: true }), []);

  // Home opens by itself and has its own tab.
  const recent = useMemo(() => {
    const current = new Map(entries.map(entry => [keyOf(entry), entry]));
    if (home) current.delete(keyOf(home));
    return keys.flatMap(key => current.get(key) ?? []);
  }, [keys, entries, home]);
  return { recent, add, drop, clear };
}
