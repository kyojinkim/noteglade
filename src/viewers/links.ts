import MarkdownIt from 'markdown-it';
import { mediaKind, relativePath } from '../reader/files';
import { parent, vaultPath, type Entry } from '../server/catalog';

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

type Index = Map<string, Entry[]>[];
const indexes = new WeakMap<readonly Entry[], Index>();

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

function findWiki(inner: string, from: string, entries: readonly Entry[]) {
  const target = key(inner.split('|')[0]!.split('#')[0]!.trim().replace(/(\.md)+$/, ''));
  if (!target) return;
  const index = indexOf(entries);
  for (const [rank, text] of [target, name(target), target, target, name(target)].entries()) {
    const found = index[rank]!.get(text);
    if (found) return nearest(found.map(entry => entry.path), from);
  }
}

// With several files of one name, stay close to the note that links to it.
function nearest(paths: string[], from: string) {
  return [...paths].sort((a, b) => Number(parent(b) === parent(from)) - Number(parent(a) === parent(from)) ||
    a.length - b.length || (a < b ? -1 : 1))[0];
}

// Without a connection the list of files holds only saved documents. The images
// saved with this note are found by path or by file name.
function findSaved(inner: string, from: string, saved: readonly string[]) {
  const target = key(inner.split('|')[0]!.split('#')[0]!.trim());
  const exact = saved.filter(path => key(path) === target);
  return nearest(exact.length ? exact : saved.filter(path => key(name(path)) === name(target)), from);
}

const wikiOf = (token: Token) => (token.meta as { wiki?: string } | null)?.wiki;
// The caption of ![[…]], or undefined for a link.
export const embedOf = (token: Token) => (token.meta as { embed?: string } | null)?.embed;
export const isWiki = (token: Token) => wikiOf(token) !== undefined;

// `saved` is given without a connection: the images kept with this note come before a file of another saved document.
export function linkTarget(token: Token, from: string, entries: readonly Entry[], saved?: readonly string[]) {
  const wiki = wikiOf(token);
  if (wiki === undefined) return relativePath(from, String(token.attrGet('href') ?? ''));
  const embed = embedOf(token) !== undefined;
  const found = (saved && embed ? findSaved(wiki, from, saved) : undefined) ?? findWiki(wiki, from, entries);
  if (found || !embed) return found;
  // An image kept in attachments/ can be absent from the list of files, as with ![](../attachments/a.png).
  const direct = wiki.split('|')[0]!.split('#')[0]!.trim();
  try { return direct.startsWith('attachments/') && mediaKind(direct) === 'image' ? vaultPath(direct) : undefined; } catch { return; }
}
