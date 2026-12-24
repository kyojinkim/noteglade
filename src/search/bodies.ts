import { readSelection } from '../reader/documents';
import { check, id, problem, refusing, type Client, type ReaderError } from '../server/client';
import type { Catalog, Entry } from '../server/catalog';
import { beginEntryCheck, refusedSince } from '../storage/access';
import { score, tokens, wordSet, type WordSet } from './score';

type Scores = ReadonlyMap<Entry, number>;
export interface Bodies { scores: Scores; truncated: boolean }

// The server ranks the whole vault and sends at most this many, with no folder, type or page parameter.
const SERVER_LIMIT = 100;

export async function searchBodies(client: Client, data: Catalog, query: string, signal: AbortSignal, lease?: AbortSignal): Promise<Bodies> {
  const refused = refusedSince(lease);
  const hits = await client.search(data.vault.id, query, signal);
  const byId = new Map(data.entries.map(entry => [entry.kind + ':' + entry.id, entry]));
  const scores = new Map<Entry, number>();
  let filler = false;
  for (const hit of hits) {
    // The server fills up the page with documents that don't contain any of the words.
    if (hit.score === 0) { filler = true; continue; }
    if (!hit.docId || (hit.kind !== 'note' && hit.kind !== 'file')) continue;
    const entry = byId.get(hit.kind + ':' + id(hit.docId));
    if (entry && !refused(entry) && !scores.has(entry)) scores.set(entry, typeof hit.score === 'number' ? hit.score : 1);
  }
  return { scores, truncated: hits.length >= SERVER_LIMIT && !filler };
}

const BATCH = 40;
const CACHE_LIMIT = 8 * 1024 * 1024;
// Word sets only, in memory, and gone with the catalog they were authorized by.
const cache = new WeakMap<Catalog, { words: Map<Entry, WordSet>; size: number }>();

// The words of a note go when the server refuses the note.
export function forget(data: Catalog, ids: ReadonlySet<string>) {
  const store = cache.get(data);
  for (const [note, words] of store?.words ?? []) {
    if (!ids.has('note:' + note.id)) continue;
    store!.words.delete(note);
    store!.size -= words.text.length;
  }
}

// The server does not give this one note to the reader, although it is in the list.
type Refused = (note: Entry, reason: ReaderError) => void;

async function load(client: Client, data: Catalog, notes: Entry[], signal: AbortSignal, refused?: Refused): Promise<Map<Entry, WordSet | undefined>> {
  try {
    const words = await readSelection(client, data, notes, signal, (entry, text) =>
      wordSet((entry.title ?? entry.name) + ' ' + text));
    return new Map(notes.map((note, i) => [note, words[i]]));
  } catch (error) {
    // One oversized, damaged or deleted note must not hide matches in the others.
    const reason = problem(error), [only] = notes;
    // The answer of a proxy says nothing about any note, so reading them one by one brings it again each time.
    if (signal.aborted || reason.foreign || !['limit', 'invalid', 'missing'].includes(reason.kind)) throw error;
    if (only && notes.length === 1) {
      if (refusing(reason)) refused?.(only, reason);
      return new Map([[only, undefined]]);
    }
    const middle = notes.length >> 1;
    const first = await load(client, data, notes.slice(0, middle), signal, refused);
    return new Map([...first, ...await load(client, data, notes.slice(middle), signal, refused)]);
  }
}

// Scores some of these notes. One without a score could not be read.
export async function scanNotes(client: Client, data: Catalog, notes: Entry[], query: string, signal: AbortSignal, refused?: Refused, lease?: AbortSignal) {
  const store = cache.get(data) ?? { words: new Map<Entry, WordSet>(), size: 0 };
  cache.set(data, store);
  let found: Map<Entry, WordSet | undefined> = new Map(notes.flatMap(note => {
    const words = store.words.get(note);
    return words ? [[note, words] as const] : [];
  }));
  if (!found.size) {
    const checks = notes.slice(0, BATCH).map(note => [note, beginEntryCheck(lease, note)] as const);
    found = await load(client, data, notes.slice(0, BATCH), signal, refused);
    // A refusal can come while the notes are read.
    for (const [note, check] of checks) {
      if (found.get(note)) try { check.authorize(); } catch { found.set(note, undefined); }
    }
    check(found.size === 1 || [...found.values()].some(Boolean));
    for (const [note, words] of found) {
      if (!words || store.size + words.text.length > CACHE_LIMIT) continue;
      store.words.set(note, words);
      store.size += words.text.length;
    }
  }
  const wanted = tokens(query).slice(0, 64);
  return new Map([...found].map(([note, words]) => [note, words && score(wanted, words)]));
}
