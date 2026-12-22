import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { Catalog, Entry } from '../server/catalog';
import { problem, type Client, type ReaderError } from '../server/client';
import { scanNotes, searchBodies, type Bodies } from './bodies';

interface Options {
  client: Client; data: Catalog; active: boolean; term: string;
  // The documents a folder or type filter leaves. Omitted for the whole vault.
  scope?: Entry[];
  expired: () => void; vaultDenied?: (reason: ReaderError) => void;
}

interface Result { data: Catalog; term: string; bodies?: Bodies; failed?: ReaderError }
interface Scan { bodies: Bodies; scores: ReadonlyMap<Entry, number | undefined>; limit: number; failed?: boolean }

// Reading notes costs data and battery, so ask before going further than this.
const SCAN_STEP = 400;
const none: Entry[] = [];

export function useBodySearch({ client, data, active, term, scope, expired, vaultDenied }: Options) {
  const [result, setResult] = useState<Result>();
  const [progress, setProgress] = useState<Scan>();
  const current = result?.data === data && result.term === term ? result : undefined;
  const bodies = current?.bodies;
  const scan = bodies && progress?.bodies === bodies ? progress : undefined;

  // Returns whether the search itself failed, rather than the session or vault access.
  const report = useEffectEvent((error: unknown) => {
    const reason = problem(error);
    if (reason.kind === 'session') expired();
    else if (reason.confirmed) vaultDenied?.(reason);
    else return reason;
  });

  useEffect(() => {
    if (!active || !term || current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      searchBodies(client, data, term, signal).then(bodies => {
        if (!signal.aborted) setResult({ data, term, bodies });
      }).catch(error => {
        const failed = !signal.aborted && report(error);
        if (failed) setResult({ data, term, failed });
      });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, data, active, term, current]);

  // A full page can omit matches from this folder or of this type. Read the
  // remaining notes here. Nothing is left to find if the page wasn't full.
  const waiting = useMemo(() => {
    if (!bodies?.truncated || !scope) return none;
    return scope.filter(entry => entry.kind === 'note' && !bodies.scores.has(entry) && !scan?.scores.has(entry))
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [bodies, scope, scan]);
  const paused = waiting.length > 0 && (scan?.scores.size ?? 0) >= (scan?.limit ?? SCAN_STEP);
  const scanning = waiting.length > 0 && !paused && !scan?.failed;

  useEffect(() => {
    if (!active || !bodies || !scanning) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      const update = (change: (previous: Scan) => Scan) => {
        if (!signal.aborted) setProgress(old => change(old?.bodies === bodies ? old : { bodies, scores: new Map(), limit: SCAN_STEP }));
      };
      scanNotes(client, data, waiting, term, signal).then(found => {
        update(old => ({ ...old, scores: new Map([...old.scores, ...found]) }));
      }).catch(error => {
        if (!signal.aborted && report(error)) update(old => ({ ...old, failed: true }));
      });
    }, scan ? 0 : 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, bodies, scan, scanning, waiting, client, data, term]);

  const hits = useMemo(() => {
    const scores: [Entry, number][] = [...bodies?.scores ?? []];
    for (const [entry, score] of scan?.scores ?? []) if (score) scores.push([entry, score]);
    return scores.sort((a, b) => b[1] - a[1]).map(([entry]) => entry);
  }, [bodies, scan]);

  // The server also searches text in PDFs and images, which only it can read.
  const unread = !!bodies?.truncated && !!scope?.some(entry => bodies.scores.has(entry) ? false :
    entry.kind === 'file' || scan?.scores.has(entry) && scan.scores.get(entry) === undefined);

  function retry() {
    if (current?.failed) setResult(undefined);
    else if (scan) setProgress({ ...scan, failed: false });
  }
  function more() {
    if (scan) setProgress({ ...scan, limit: scan.scores.size + SCAN_STEP });
  }
  return {
    hits, loading: !!term && !current, failed: current?.failed, waiting: waiting.length, scanning, paused,
    scanFailed: !!scan?.failed && waiting.length > 0, unread, partial: !!bodies?.truncated && !scope, retry, more,
  };
}
