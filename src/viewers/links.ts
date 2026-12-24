import MarkdownIt from 'markdown-it';
import { mediaKind, relativePath } from '../reader/files';
import { parent, vaultPath, type Entry } from '../server/catalog';
import type { StoredAsset } from '../storage/library';

export const parser = new MarkdownIt({ html: false, linkify: false, maxNesting: 24 });
type Token = ReturnType<typeof parser.parse>[number];

// [[Note]], [[Note|shown text]] and [[Note#Heading]]. This follows the Markdown
// link rule, so [[1]](note.md) stays an ordinary link.
type Inline = Parameters<Parameters<typeof parser.inline.ruler.push>[1]>[0];
function wiki(state: Inline, silent: boolean, open: string) {
  // A link cannot hold another link, but it can hold an image.
  if ((state.linkLevel && open === '[[') || !state.src.startsWith(open, state.pos)) return false;
  const from = state.pos + open.length;
  // A name is short. Without this limit, text full of [[ is read to its end once for each one.
  const inner = /^([^\]\n]+)\]\]/.exec(state.src.slice(from, Math.min(state.posMax, from + 514)))?.[1];
  if (!inner?.trim()) return false;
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
  state.pos = from + inner.length + 2;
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

export function documentAt(entries: readonly Entry[], { path, id }: Target) {
  const { ids, paths } = documentsOf(entries);
  return id ? ids.get(id) : paths.get(path);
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
export type KeptAsset = Pick<StoredAsset, 'path' | 'file'>;
export interface Kept { assets: readonly KeptAsset[]; wiki?: ReadonlyMap<string, Target>; offline?: boolean }

// The version of a file that was saved with a note. It stays at the path that the file had then. An older
// copy, or an attachment that is no document, has only the path.
export function assetOf<T extends KeptAsset>(assets: readonly T[], { path, id }: Target) {
  return assets.find(asset => id && asset.file ? 'file:' + asset.file === id : asset.path === path);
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

// A document can have moved since the note was saved, and another one can have taken its old path. An image
// that was saved with the note stays the one that the note shows, and a link to that path leads to it.
export function settle(target: Target, entries: readonly Entry[], kept?: Kept): Target {
  const own = kept && assetOf(kept.assets, target);
  const id = target.id ?? (own?.file ? `file:${own.file}` as const : undefined);
  const entry = documentAt(entries, { ...target, id });
  if (entry) return targetOf(entry);
  return id ? { path: own?.path ?? target.path, id } : { path: target.path };
}

const wikiOf = (token: Token) => (token.meta as { wiki?: string } | null)?.wiki;
// The document that [[…]] names, without its heading and shown text. Undefined for an ordinary link.
export function wikiName(token: Token) {
  const wiki = wikiOf(token);
  return wiki === undefined ? undefined : nameOf(wiki);
}
// The caption of ![[…]], or undefined for a link.
export const embedOf = (token: Token) => (token.meta as { embed?: string } | null)?.embed;
export const isWiki = (token: Token) => wikiOf(token) !== undefined;

// The images kept with this note come before a file of another saved document.
export function linkTarget(token: Token, from: string, entries: readonly Entry[], kept?: Kept): Target | undefined {
  const at = (path?: string) => path === undefined ? undefined : { path };
  const wiki = wikiOf(token);
  if (wiki === undefined) return at(relativePath(from, String(token.attrGet('href') ?? '')));
  const target = kept?.wiki?.get(nameOf(wiki));
  if (target) return target;
  const embed = embedOf(token) !== undefined;
  const found = (kept && embed ? findKept(wiki, from, kept) : undefined) ?? findWiki(wiki, from, entries, !!kept?.offline);
  if (found || !embed) return at(found);
  // An image kept in attachments/ can be absent from the list of files, as with ![](../attachments/a.png).
  const direct = nameOf(wiki);
  try { return direct.startsWith('attachments/') && mediaKind(direct) === 'image' ? at(vaultPath(direct)) : undefined; } catch { return; }
}
