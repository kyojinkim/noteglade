import { readSelection } from '../reader/documents';
import { check, id, problem, type Client } from '../server/client';
import type { Catalog, Entry } from '../server/catalog';
import { score, tokens, wordSet, type WordSet } from './score';

type Scores = ReadonlyMap<Entry, number>;
export interface Bodies { scores: Scores; truncated: boolean }

// The server ranks the whole vault and sends at most this many, with no folder, type or page parameter.
const SERVER_LIMIT = 100;

export async function searchBodies(client: Client, data: Catalog, query: string, signal: AbortSignal): Promise<Bodies> {
  const hits = await client.search(data.vault.id, query, signal);
  const byId = new Map(data.entries.map(entry => [entry.kind + ':' + entry.id, entry]));
  const scores = new Map<Entry, number>();
  let filler = false;
  for (const hit of hits) {
    // The server fills up the page with documents that don't contain any of the words.
    if (hit.score === 0) { filler = true; continue; }
    if (!hit.docId || (hit.kind !== 'note' && hit.kind !== 'file')) continue;
    const entry = byId.get(hit.kind + ':' + id(hit.docId));
    if (entry && !scores.has(entry)) scores.set(entry, typeof hit.score === 'number' ? hit.score : 1);
  }
  return { scores, truncated: hits.length >= SERVER_LIMIT && !filler };
}

const BATCH = 40;
const CACHE_LIMIT = 8 * 1024 * 1024;
// Word sets only, in memory, and gone with the catalog they were authorized by.
const cache = new WeakMap<Catalog, { words: Map<Entry, WordSet>; size: number }>();

async function load(client: Client, data: Catalog, notes: Entry[], signal: AbortSignal): Promise<Map<Entry, WordSet | undefined>> {
  try {
    const words = await readSelection(client, data, notes, signal, (entry, text) =>
      wordSet((entry.title ?? entry.name) + ' ' + text));
    return new Map(notes.map((note, i) => [note, words[i]]));
  } catch (error) {
    // One oversized, damaged or deleted note must not hide matches in the others.
    if (signal.aborted || !['limit', 'invalid', 'missing'].includes(problem(error).kind)) throw error;
    if (notes.length === 1) return new Map([[notes[0]!, undefined]]);
    const middle = notes.length >> 1;
    const first = await load(client, data, notes.slice(0, middle), signal);
    return new Map([...first, ...await load(client, data, notes.slice(middle), signal)]);
  }
}

// Scores some of these notes. One without a score could not be read.
export async function scanNotes(client: Client, data: Catalog, notes: Entry[], query: string, signal: AbortSignal) {
  const store = cache.get(data) ?? { words: new Map<Entry, WordSet>(), size: 0 };
  cache.set(data, store);
  let found: Map<Entry, WordSet | undefined> = new Map(notes.flatMap(note => {
    const words = store.words.get(note);
    return words ? [[note, words] as const] : [];
  }));
  if (!found.size) {
    found = await load(client, data, notes.slice(0, BATCH), signal);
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
