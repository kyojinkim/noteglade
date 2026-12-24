import * as Y from 'yjs';
import { active, check, id, PAGE_LIMIT, problem, ReaderError, SELECTION_LIMIT, type Client } from '../server/client';
import type { Catalog, Entry } from '../server/catalog';
import type { KeptAsset, Target } from '../viewers/links';
import { decodeRecords, NOTE_LIMIT } from './codec';

export interface Note {
  content: string; checkedAt: number; path: string;
  // What a copy on this phone was saved with. It belongs to this text, and a newer copy can have other files.
  assets?: KeptAsset[]; wiki?: Record<string, Target>;
}

export function extractText(update: Uint8Array, signal: AbortSignal): string {
  active(signal);
  check(update.length <= NOTE_LIMIT, 'limit');
  if (!update.length) return '';
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    active(signal);
    check(!doc.store.pendingStructs && !doc.store.pendingDs);
    const value = doc.getText('content');
    check(value.length <= NOTE_LIMIT, 'limit');
    const content = value.toString();
    check(new TextEncoder().encode(content).length <= NOTE_LIMIT, 'limit');
    return content;
  } catch (error) {
    throw problem(error);
  } finally {
    doc.destroy();
  }
}

function pause(ms: number, signal: AbortSignal) {
  active(signal);
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(new ReaderError('cancelled'));
    }
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export async function readNote(client: Client, data: Catalog, item: Entry, signal: AbortSignal): Promise<Note> {
  check(item.kind === 'note' && data.entries.includes(item), 'missing');
  const [note] = await readSelection(client, data, [item], signal, (_, content) => ({
    path: item.path, content, checkedAt: Date.now(),
  }));
  return note!;
}

// Project each update as it arrives. A folder query retains metadata only, and
// no result escapes until the entire requested set has been accounted for.
export async function readSelection<T>(client: Client, data: Catalog, items: readonly Entry[], signal: AbortSignal,
  project: (item: Entry, text: string, updateBytes: number) => T): Promise<T[]> {
  active(signal);
  check(items.length > 0 && items.length <= SELECTION_LIMIT, 'limit');
  const vault = data.vault.id;
  const selected = new Map(items.map(item => [id(item.id), item]));
  check(selected.size === items.length);
  const known = new Set(data.entries.filter(item =>
    item.kind === 'note' && selected.get(item.id)?.path === item.path).map(item => item.id));
  check(known.size === items.length && items.every(item => item.kind === 'note'), 'missing');
  let retries = 2;
  async function attempt<T>(run: () => Promise<T>): Promise<T> {
    for (;;) {
      active(signal);
      try {
        const result = await run();
        active(signal);
        return result;
      } catch (error) {
        const reason = problem(error);
        if (reason.kind !== 'busy' || retries === 0 || reason.retryMs > 60000) throw reason;
        retries--;
        await pause(reason.retryMs, signal);
      }
    }
  }

  for (let start = 0; ; start++) {
    try {
      const snapshot = await attempt(() => client.snapshot(vault, [...known], signal));
      const session = id(snapshot.sessionId);
      const empty = snapshot.emptyDocs ?? [];
      check(Array.isArray(empty) && empty.length <= selected.size);
      const { docs } = snapshot, wanted = selected.size - empty.length;
      check(!snapshot.emptyTruncated && typeof docs === 'number' && Number.isSafeInteger(docs) && docs >= 0 && docs <= wanted);
      check(docs === wanted, 'missing');
      if (selected.size > 1 && typeof snapshot.bytes === 'number') check(snapshot.bytes <= PAGE_LIMIT, 'limit');
      const remaining = new Set(known);
      const results = new Map<string, T>();
      for (const doc of empty) {
        check(remaining.delete(id(doc)));
        results.set(doc, project(selected.get(doc)!, '', 0));
      }
      let cursor = 0;
      let budget = PAGE_LIMIT;
      for (let page = 0; docs !== 0; page++) {
        check(page < 32);
        const reply = await attempt(() => client.page(vault, session, cursor, signal));
        for (const record of decodeRecords(reply, remaining)) {
          const item = selected.get(record.docId)!;
          check(record.path === item.path);
          budget -= record.update.byteLength;
          check(budget >= 0, 'limit');
          results.set(item.id, project(item, extractText(record.update, signal), record.update.byteLength));
          remaining.delete(item.id);
        }
        const next = reply.headers['x-baalda-cursor'];
        if (next == null || next === '') break;
        check(/^\d+$/.test(next) && Number.isSafeInteger(Number(next)) && Number(next) > cursor);
        cursor = Number(next);
      }
      active(signal);
      check(!remaining.size, 'missing');
      return items.map(item => results.get(item.id)!);
    } catch (error) {
      if (start || problem(error).kind !== 'expired') throw error;
    }
  }
}
