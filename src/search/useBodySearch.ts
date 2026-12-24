import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { Catalog, Entry } from '../server/catalog';
import { closing, problem, type Client, type ReaderError } from '../server/client';
import { watchHolds } from '../storage/access';
import { CopyContext } from '../storage/Copies';
import { forget, scanNotes, searchBodies, type Bodies } from './bodies';

interface Options {
  client: Client; data: Catalog; active: boolean; term: string;
  // The documents a folder or type filter leaves. Omitted for the whole vault.
  scope?: Entry[];
  expired: () => void; refused?: (reason: ReaderError, entry?: Entry) => void;
}

// `answer` stays the same while refused documents leave `bodies`.
interface Result { data: Catalog; term: string; answer?: Bodies; bodies?: Bodies; failed?: ReaderError }
interface Scan { answer: Bodies; scores: ReadonlyMap<Entry, number | undefined>; limit: number; failed?: boolean }

// Reading notes costs data and battery, so ask before going further than this.
const SCAN_STEP = 400;
const none: Entry[] = [];

export function useBodySearch({ client, data, active, term, scope, expired, refused }: Options) {
  const [result, setResult] = useState<Result>();
  const [progress, setProgress] = useState<Scan>();
  const current = result?.data === data && result.term === term ? result : undefined;
  const { answer, bodies } = current ?? {};
  const scan = answer && progress?.answer === answer ? progress : undefined;

  // A result that came from the text of a document ends with the access to it, also when it is still on its way
  // to the screen. A note is then one that was not found yet.
  const lease = useContext(CopyContext)?.access.lease;
  const held = useEffectEvent((ids: ReadonlySet<string>) => {
    forget(data, ids);
    function without<T extends { scores: ReadonlyMap<Entry, number | undefined> }>(found: T): T {
      const left = [...found.scores].filter(([entry, score]) => score === undefined || !ids.has(entry.kind + ':' + entry.id));
      return left.length === found.scores.size ? found : { ...found, scores: new Map(left) };
    }
    setResult(old => old?.bodies ? { ...old, bodies: without(old.bodies) } : old);
    setProgress(old => old && without(old));
  });
  useEffect(() => watchHolds(lease, ids => held(ids)), [lease]);

  // Returns whether the search itself failed, rather than the session or vault access.
  const report = useEffectEvent((error: unknown) => {
    const reason = problem(error);
    if (reason.kind === 'session') expired();
    else if (closing(reason)) refused?.(reason);
    else return reason;
  });
  const refuse = useEffectEvent((entry: Entry, reason: ReaderError) => refused?.(reason, entry));

  useEffect(() => {
    if (!active || !term || current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      searchBodies(client, data, term, signal, lease).then(bodies => {
        if (!signal.aborted) setResult({ data, term, answer: bodies, bodies });
      }).catch(error => {
        const failed = !signal.aborted && report(error);
        if (failed) setResult({ data, term, failed });
      });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, data, active, term, current, lease]);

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
    if (!active || !answer || !scanning) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      const update = (change: (previous: Scan) => Scan) => {
        if (!signal.aborted) setProgress(old => change(old?.answer === answer ? old : { answer, scores: new Map(), limit: SCAN_STEP }));
      };
      scanNotes(client, data, waiting, term, signal, refuse, lease).then(found => {
        update(old => ({ ...old, scores: new Map([...old.scores, ...found]) }));
      }).catch(error => {
        if (!signal.aborted && report(error)) update(old => ({ ...old, failed: true }));
      });
    }, scan ? 0 : 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, answer, scan, scanning, waiting, client, data, term, lease]);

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
