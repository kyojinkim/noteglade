import MarkdownIt from 'markdown-it';
import { mediaKind, relativePath } from '../reader/files';
import { parent, vaultPath, type Entry } from '../server/catalog';
import type { StoredAsset } from '../storage/library';
import { commentRules } from './comments';
import { htmlRules } from './html';
import { markRules } from './marks';

export const parser = new MarkdownIt({ linkify: false, maxNesting: 48 }).use(commentRules).use(markRules).use(htmlRules);
// The parser drops the text of a list or quote below that depth without a word. This lets the caller show the original.
const tokenize = parser.block.tokenize.bind(parser.block);
parser.block.tokenize = (state, start, end) => {
  if (state.level >= parser.options.maxNesting!) {
    const line = state.skipEmptyLines(start);
    if (line < end && state.sCount[line]! >= state.blkIndent) throw new Error('This note is nested too deeply.');
  }
  tokenize(state, start, end);
};
type Token = ReturnType<typeof parser.parse>[number];

type Inline = Parameters<Parameters<typeof parser.inline.ruler.push>[1]>[0];

// The first ] or line end from here. It remembers the last answer, which is the same for every place before it, so
// text full of [ is read once and not once for each one.
const ends = new WeakMap<Inline, { from: number; end: number }>();
function labelEnd(state: Inline, from: number) {
  const last = ends.get(state);
  if (last && from >= last.from && from <= last.end) return last.end;
  let end = from;
  while (end < state.src.length && state.src[end] !== ']' && state.src[end] !== '\n') end++;
  ends.set(state, { from, end });
  return end;
}

// A [ without any ] after it cannot start a link or an image. The parser would look for the ] again at each one.
const closings = new WeakMap<Inline, number>();
parser.inline.ruler.before('link', 'unclosed', (state, silent) => {
  if (state.src[state.pos] !== '[' && !state.src.startsWith('![', state.pos)) return false;
  if (!closings.has(state)) closings.set(state, state.src.lastIndexOf(']'));
  if (closings.get(state)! > state.pos) return false;
  const text = state.src[state.pos] === '[' ? '[' : '![';
  if (!silent) state.pending += text;
  state.pos += text.length;
  return true;
});

// [[Note]], [[Note|shown text]] and [[Note#Heading]]. This follows the Markdown
// link rule, so [[1]](note.md) stays an ordinary link.
function wiki(state: Inline, silent: boolean, open: string) {
  // A link cannot hold another link, but it can hold an image.
  if ((state.linkLevel && open === '[[') || !state.src.startsWith(open, state.pos)) return false;
  const from = state.pos + open.length;
  const end = labelEnd(state, from);
  // Baalda has the same limit.
  if (end - from > 1000 || end + 2 > state.posMax || !state.src.startsWith(']]', end)) return false;
  const inner = state.src.slice(from, end);
  if (!inner.trim()) return false;
  if (!silent) {
    const alias = inner.indexOf('|');
    // After ![[image.png|300]] the text is a width, not a caption and not the text of a link.
    const width = open !== '[[' && alias >= 0 && /^\d+(x\d+)?$/.test(inner.slice(alias + 1).trim());
    const shown = (alias < 0 ? inner.replace('#', ' › ') : width ? inner.slice(0, alias) : inner.slice(alias + 1)).trim();
    const caption = alias < 0 || width ? '' : shown;
    state.push('link_open', 'a', 1).meta = open === '[[' ? { wiki: inner } : { wiki: inner, embed: caption };
    state.push('text', '', 0).content = shown || inner;
    state.push('link_close', 'a', -1);
  }
  state.pos = end + 2;
  return true;
}
parser.inline.ruler.after('link', 'wiki_link', (state, silent) => wiki(state, silent, '[['));
// ![[image.png]] shows the image. With any other file it is a link to that file.
// This follows the Markdown image rule, so ![[1]](image.png) stays an ordinary image.
parser.inline.ruler.after('image', 'wiki_embed', (state, silent) => wiki(state, silent, '![['));

// macOS can store a file name with accents decomposed, while typed text is composed.
const key = (text: string) => text.normalize('NFC').toLowerCase();
const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const nameOf = (inner: string) => inner.split('|')[0]!.split('#')[0]!.trim();

type Index = Map<string, Entry[]>[];
const indexes = new WeakMap<readonly Entry[], Index>();

// Where a link leads. A path can pass to another document, so the ID of the entry decides, if there is one.
type Key = `${Entry['kind']}:${string}`;
export interface Target { path: string; id?: Key }
export const targetKey = ({ path, id }: Target) => id ?? path;
const idOf = (entry: Entry): Key => `${entry.kind}:${entry.id}`;
export const targetOf = (entry: Entry): Target => ({ path: entry.path, id: idOf(entry) });

interface Documents { ids: Map<Key, Entry>; paths: Map<string, Entry | undefined> }
const documents = new WeakMap<readonly Entry[], Documents>();
function documentsOf(entries: readonly Entry[]) {
  let known = documents.get(entries);
  if (known) return known;
  known = { ids: new Map(), paths: new Map() };
  for (const entry of entries) {
    if (entry.kind === 'folder') continue;
    known.ids.set(idOf(entry), entry);
    // While the server moves files, two can have the same path. Then the path names neither.
    known.paths.set(entry.path, known.paths.has(entry.path) ? undefined : entry);
  }
  documents.set(entries, known);
  return known;
}

const folders = new WeakMap<readonly Entry[], Set<string>>();
// A list of saved documents can lack their folders, so each path names its own.
export function hasFolder(entries: readonly Entry[], path: string) {
  let known = folders.get(entries);
  if (!known) {
    known = new Set(entries.flatMap(entry => entry.kind === 'folder' ? entry.path : []));
    for (const entry of entries) for (let at = parent(entry.path); at && !known.has(at); at = parent(at)) known.add(at);
    folders.set(entries, known);
  }
  return known.has(path);
}

// `from`: the document whose text names the target. Its own path names itself, also when another document has it too.
export function documentAt(entries: readonly Entry[], { path, id }: Target, from?: Entry) {
  const { ids, paths } = documentsOf(entries);
  if (id) return ids.get(id);
  return paths.get(path) ?? (from?.path === path ? ids.get(idOf(from)) : undefined);
}

// Baalda looks for a full path, then a file name, then a title. HTML pages and
// media come last, because only .md names may leave out their extension there.
function indexOf(entries: readonly Entry[]) {
  const known = indexes.get(entries);
  if (known) return known;
  const index: Index = Array.from({ length: 5 }, () => new Map());
  function add(rank: number, text: string, entry: Entry) {
    const found = index[rank]!.get(text);
    if (found) found.push(entry);
    else index[rank]!.set(text, [entry]);
  }
  for (const entry of entries) {
    const path = key(entry.path);
    if (entry.kind === 'note') {
      const stem = path.replace(/\.[^./]+$/, '');
      if (path.endsWith('.md')) { add(0, stem, entry); add(1, name(stem), entry); }
      if (entry.title) add(2, key(entry.title), entry);
      add(3, path, entry); add(4, name(path), entry);
      if (stem !== path) { add(3, stem, entry); add(4, name(stem), entry); }
    } else if (entry.kind === 'file' && mediaKind(path)) { add(3, path, entry); add(4, name(path), entry); }
  }
  indexes.set(entries, index);
  return index;
}

// If the list holds only saved documents, a name in another folder can be another document.
function findWiki(inner: string, from: string, entries: readonly Entry[], savedOnly: boolean) {
  const target = key(nameOf(inner).replace(/(\.md)+$/, ''));
  if (!target) return;
  const index = indexOf(entries);
  for (const [rank, text] of [target, name(target), target, target, name(target)].entries()) {
    const found = index[rank]!.get(text)?.filter(({ path }) => !savedOnly || text === target ||
      [key(path), key(path).replace(/\.[^./]+$/, '')].some(item => item.endsWith('/' + target)));
    if (found?.length) return nearest(found.map(entry => entry.path), from);
  }
}

// With several files of one name, stay close to the note that links to it.
function nearest(paths: string[], from: string) {
  return [...paths].sort((a, b) => Number(parent(b) === parent(from)) - Number(parent(a) === parent(from)) ||
    a.length - b.length || (a < b ? -1 : 1))[0];
}

// What the copy of a note holds beside its text. A name that led nowhere when the note was saved is not in
// `wiki`, and an older copy has none at all. `offline`: the list of documents holds only the saved ones.
export type KeptAsset = Pick<StoredAsset, 'path' | 'file'> & Partial<Pick<StoredAsset, 'pending'>>;
export interface Kept { assets: readonly KeptAsset[]; wiki?: ReadonlyMap<string, Target>; offline?: boolean }

// The version of a file that was saved with a note. It stays at the path that the file had then. An older
// copy, or an attachment that is no document, has only the path.
export function assetOf<T extends KeptAsset>(assets: readonly T[], { path, id }: Target) {
  // A note can keep a file twice: at the path that it left, hidden, and where it is now. The one to read comes first.
  const first = (found: T[]) => found.find(asset => !asset.pending) ?? found[0];
  // The ID decides before any path does, because a file that is no document can have had the path before.
  const same = id ? first(assets.filter(asset => asset.file && 'file:' + asset.file === id)) : undefined;
  return same ?? first(assets.filter(asset => (!id || !asset.file) && asset.path === path));
}

// Whether a saved file may be shown in place of the one that the server has there now. It may if both are the
// same document. A file that is no document has no ID, and its path is all that names it. The copy from an older
// version of the app has no ID for any file, so it does not stand in for a document.
export function standsIn(saved: Pick<KeptAsset, 'file'>, { path, id }: Target, entries: readonly Entry[]) {
  if (id) return !!saved.file && id === `file:${saved.file}`;
  const listed = entries.filter(entry => entry.kind !== 'folder' && entry.path === path);
  return saved.file ? listed.length === 1 && idOf(listed[0]!) === `file:${saved.file}` : !listed.length;
}

// The list of files can lack the kept images, so links also look among them.
export function withKept(entries: readonly Entry[], { assets }: Kept) {
  const known = new Set(entries.map(entry => entry.path));
  return [...entries, ...assets.filter(({ path }) => !known.has(path))
    .map(({ path }) => ({ kind: 'file' as const, id: path, path, name: name(path) }))];
}

// The kept images are found by path or by file name. A name in another folder can be another image.
function findKept(inner: string, from: string, { assets }: Kept) {
  const target = key(nameOf(inner)), paths = assets.map(asset => asset.path);
  const exact = paths.filter(path => key(path) === target);
  return nearest(exact.length ? exact : paths.filter(path => ('/' + key(path)).endsWith('/' + target)), from);
}

// The image that a name in the text led to when the note was saved.
export function imageOf<T extends KeptAsset>(assets: readonly T[], wiki: Record<string, Target> | undefined, named: string, from: string) {
  const path = findKept(named, from, { assets }), target = wiki?.[named] ?? (path === undefined ? undefined : { path });
  return target && assetOf(assets, target);
}

// The document that a target names now. A link that was saved with an ID follows its document to another path.
// Nothing else gives a target an ID: the files that a note was saved with do not.
export function settle(target: Target, entries: readonly Entry[]): Target {
  const entry = documentAt(entries, target);
  return entry ? targetOf(entry) : target;
}

// An image inside a note is the file at that path. The copy of a note keeps each image at the path that the text
// names, so the ID that the file had then leads nowhere else.
export const placed = ({ path }: Target, entries: readonly Entry[]) => settle({ path }, entries);

const wikiOf = (token: Token) => (token.meta as { wiki?: string } | null)?.wiki;
// The document that [[…]] names, without its heading and shown text. Undefined for an ordinary link.
export function wikiName(token: Token) {
  const wiki = wikiOf(token);
  return wiki === undefined ? undefined : nameOf(wiki);
}
// The caption of ![[…]], or undefined for a link.
export const embedOf = (token: Token) => (token.meta as { embed?: string } | null)?.embed;
export const isWiki = (token: Token) => wikiOf(token) !== undefined;

// An ordinary link names a path. The copy of a note keeps the document that was there, like that of a [[name]].
// No name in [[…]] holds a '|', so the two do not meet.
export const plainKey = (path: string) => '|' + path;
export const plainPath = (token: Token, from: string) =>
  wikiOf(token) === undefined ? relativePath(from, String(token.attrGet('href') ?? '')) : undefined;

// The images kept with this note come before a file of another saved document.
export function linkTarget(token: Token, from: string, entries: readonly Entry[], kept?: Kept): Target | undefined {
  const at = (path?: string) => path === undefined ? undefined : { path };
  const wiki = wikiOf(token);
  if (wiki === undefined) {
    const path = plainPath(token, from);
    return path === undefined ? undefined : kept?.wiki?.get(plainKey(path)) ?? { path };
  }
  const target = kept?.wiki?.get(nameOf(wiki));
  if (target) return target;
  const embed = embedOf(token) !== undefined;
  const found = (kept && embed ? findKept(wiki, from, kept) : undefined) ?? findWiki(wiki, from, entries, !!kept?.offline);
  if (found || !embed) return at(found);
  // An image kept in attachments/ can be absent from the list of files, as with ![](../attachments/a.png).
  const direct = nameOf(wiki);
  try { return direct.startsWith('attachments/') && mediaKind(direct) === 'image' ? at(vaultPath(direct)) : undefined; } catch { return; }
}
