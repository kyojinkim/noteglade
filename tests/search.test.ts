import { forget, scanNotes, searchBodies } from '../src/search/bodies';
import { score, tokens, wordSet } from '../src/search/score';
import { matchNames, searchWords } from '../src/search/words';
import type { Catalog, Entry } from '../src/server/catalog';
import { ReaderError } from '../src/server/client';
import { holdAccess } from '../src/storage/access';
import { base, data, entry, mockServer, page, response, snapshot, update } from './fixtures';

jest.mock('../src/storage/library', () => ({ setPending: jest.fn() }));

const note = (id: string, path: string, extra: Partial<Entry> = {}): Entry =>
  ({ kind: 'note', id, path, name: path.slice(path.lastIndexOf('/') + 1), ...extra });
const vault = (...entries: Entry[]): Catalog => ({ ...data, entries });
const named = (query: string, ...entries: Entry[]) => matchNames(entries, query).named.map(item => item.id);
const placed = (query: string, ...entries: Entry[]) => matchNames(entries, query).placed.map(item => item.id);

describe('names', () => {
  const map = note('map', 'Voyagé/Île Carté.png', { kind: 'file' });
  const food = note('food', 'Voyagé/a.md', { title: 'Zürich meilleurs bistrós' });

  test('match every word in any order, across composed and decomposed accents', () => {
    expect(named('bistrós Zürich', map, food)).toEqual(['food']);
    expect(named('Carté.png'.normalize('NFD'), map, food)).toEqual(['map']);
    expect(named('Zürich bâle', map, food)).toEqual([]);
  });

  test('rank an exact name, its start, then other matches, newest first', () => {
    const list = [note('old', 'Ma réunion.md', { updatedAt: 1 }), note('new', 'Une réunion.md', { updatedAt: 2 }),
      note('start', 'Réunion journal.md'), note('exact', 'Réunion.md')];
    expect(named('Réunion', ...list)).toEqual(['exact', 'start', 'new', 'old']);
  });

  test('keep folder and file type matches apart, and ignore the extension of every note', () => {
    expect(named('Voyagé', map, food)).toEqual([]);
    expect(placed('Voyagé', map, food)).toEqual(['map', 'food']);
    expect(placed('Voyagé Carté', map, food)).toEqual(['map']);
    expect(placed('png', map, food)).toEqual(['map']);
    expect([...named('md', map, food), ...placed('md', map, food)]).toEqual([]);
    expect(named('a.md', map, food)).toEqual(['food']);
  });

  test('punctuation stays literal and can never match everything', () => {
    expect(searchWords(' "Zürich"  bistrós, Zürich ')).toEqual(['zürich', 'bistrós']);
    for (const query of ['!!!', '"', '', '  ']) {
      expect([...named(query, map, food), ...placed(query, map, food)]).toEqual([]);
    }
  });
});

describe('text inside documents', () => {
  const rows = (n: number, last = 0.1) => Array.from({ length: n }, (_, i) =>
    ({ kind: 'note', docId: 'n' + i, score: i === n - 1 ? last : 0.5 }));
  const many = vault(...Array.from({ length: 120 }, (_, i) => note('n' + i, 'n' + i + '.md')));

  test('drops documents that the server added without a match', async () => {
    const s = mockServer(response({ results: rows(100).map(row => ({ ...row, score: 0 })) }),
      response({ results: rows(100, 0) }), response({ results: rows(100) }), response({ results: rows(99) }));
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await searchBodies(s.client, many, 'ÿ', s.signal));
    expect(results.map(result => [result.scores.size, result.truncated]))
      .toEqual([[0, false], [99, false], [100, true], [99, false]]);
  });

  test('scores like the server: whole words, then parts of a word, and shorter notes first', () => {
    const query = tokens('plan');
    const whole = score(query, wordSet('the plan')), part = score(query, wordSet('the planning'));
    // Two distinct words: 1 / (1 + 1.2 * (0.25 + 0.75 * 2 / 150)) + 0.1
    expect(whole).toBeCloseTo(0.8622, 4);
    expect(part).toBeCloseTo(0.1);
    expect(score(query, wordSet('other'))).toBe(0);
    expect(score([], wordSet('plan'))).toBe(0);
    expect(score(tokens('Zürich bistrós'), wordSet('**Zürich** meilleurs\nbistrós'))).toBeGreaterThan(part);
  });

  test('reads each note once and reuses its words for the next query', async () => {
    const catalog = vault(entry);
    const s = mockServer(response(snapshot), response(page(update('Genève bistrós'))));
    expect((await scanNotes(s.client, catalog, [entry], 'bistrós', s.signal)).get(entry)).toBeGreaterThan(0);
    expect((await scanNotes(s.client, catalog, [entry], 'bâle', s.signal)).get(entry)).toBe(0);
    expect(s.requests).toHaveLength(2);
  });

  test('a refused note keeps no words, also when the refusal comes while it is read', async () => {
    const catalog = vault(entry), lease = new AbortController().signal, scope = { base, account: 'r', vault: catalog.vault.id };
    const text = [response(snapshot), response(page(update('bistrós')))];
    const s = mockServer(...text, ...text, ...text);
    const scan = async () => (await scanNotes(s.client, catalog, [entry], 'bistrós', s.signal, undefined, lease)).get(entry);
    expect(await scan()).toBeGreaterThan(0);
    forget(catalog, new Set(['note:other']));
    expect(await scan()).toBeGreaterThan(0);
    expect(s.requests).toHaveLength(2);
    forget(catalog, new Set(['note:' + entry.id]));
    const late = scan();
    await holdAccess(scope, entry, new ReaderError('missing'), lease);
    expect(await late).toBeUndefined();
    // The server gives it again.
    expect(await scan()).toBeGreaterThan(0);
    expect(s.requests).toHaveLength(6);
  });

  test('one unreadable note does not hide another', async () => {
    const other = note('gone', 'gone.md');
    const s = mockServer(response({ ...snapshot, docs: 1 }), response({ ...snapshot }), response(page(update('bistrós'))),
      response({ ...snapshot, docs: 0 }));
    const refused = jest.fn();
    const found = await scanNotes(s.client, vault(entry, other), [entry, other], 'bistrós', s.signal, refused);
    // The server left it out, which is the same answer as for a reader who opens it.
    expect(refused.mock.calls).toEqual([[other, expect.objectContaining({ kind: 'missing' })]]);
    expect(found.get(entry)).toBeGreaterThan(0);
    expect(found.has(other)).toBe(true);
    expect(found.get(other)).toBeUndefined();
  });

  test('a note that this app cannot read is no refusal', async () => {
    const s = mockServer(response(snapshot), response(new Uint8Array([1, 2, 3]))), refused = jest.fn();
    expect((await scanNotes(s.client, vault(entry), [entry], 'bistrós', s.signal, refused)).get(entry)).toBeUndefined();
    expect(refused).not.toHaveBeenCalled();
  });

  test('asks once when a proxy answers in place of the server', async () => {
    const notes = Array.from({ length: 40 }, (_, i) => note('n' + i, i + '.md'));
    const s = mockServer(...notes.map(() => response('<html>Not found</html>', 404)));
    await expect(scanNotes(s.client, vault(...notes), notes, 'bistrós', s.signal)).rejects.toMatchObject({ kind: 'missing', foreign: true });
    expect(s.requests).toHaveLength(1);
  });

  test('stops instead of retrying note by note when none can be read', async () => {
    const other = note('gone', 'gone.md');
    const none = response({ ...snapshot, docs: 0 });
    const s = mockServer(none, none, none);
    await expect(scanNotes(s.client, vault(entry, other), [entry, other], 'bistrós', s.signal)).rejects.toMatchObject({ kind: 'invalid' });
  });
});
