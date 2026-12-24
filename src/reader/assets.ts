import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { vaultPath, type Entry } from '../server/catalog';
import { check } from '../server/client';
import { compile } from '../viewers/blocks';
import type { Target } from '../viewers/links';
import { mediaKind, relativePath } from './files';

const types = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', svg: 'image/svg+xml',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
}));

export function presentationMime(path: string) {
  vaultPath(path);
  check(!/[?#%]/.test(path) && !path.split('/').some(part => part.startsWith('.')), 'media');
  const type = types.get(/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '');
  check(type, 'media');
  return type;
}

// The pieces of a style sheet, by the CSS syntax: a comment, space, a text in quotes, url() without quotes, a word with
// the bracket that it opens, or one other character.
const cssPieces = new RegExp([
  /\/\*[\s\S]*?(?:\*\/|$)|\s+/,
  /"((?:ESCAPE|[^"\\\n])*)"?|'((?:ESCAPE|[^'\\\n])*)'?/,
  /URL\(\s*((?:ESCAPE|[^"'()\\\s])+)\s*(?:\)|$)/,
  /@?(?:ESCAPE|[-\w\u0080-\uffff])+\(?/,
  /[\s\S]/,
].map(piece => piece.source).join('|')
  // A letter can also stand as its code.
  .replace('URL', String.raw`(?:\\?u|\\0{0,4}[57]5\s?)(?:\\?r|\\0{0,4}[57]2\s?)(?:\\?l|\\0{0,4}[46]c\s?)`)
  // A code has one reading only. Otherwise a long address that does not end is tried in each way to split its codes.
  .replaceAll('ESCAPE', String.raw`\\(?:(?:[\da-f]{6}|[\da-f]{1,5}(?![\da-f]))(?:\s|(?!\s))|[^\da-f])`), 'gi');
const cssText = (text: string) => text.replace(/\\(?:([\da-f]{1,6})\s?|\n|([\s\S]))/gi, (_, code?: string, char = '') =>
  code ? String.fromCodePoint(Math.min(parseInt(code, 16), 0x10ffff)) : char);

// The files that a style sheet loads.
function references(css: string, add: (src: string) => void) {
  const open: string[] = [];
  let rule = '', before = '';
  for (const [piece, double, single, bare] of css.replace(/\r\n?|\f/g, '\n').matchAll(cssPieces)) {
    if (piece.startsWith('/*') || !piece.trim()) continue;
    const token = cssText(piece).toLowerCase(), text = double ?? single, inside = open.at(-1) ?? '';
    // The address in @namespace is only a name.
    if (rule !== '@namespace') {
      if (bare) add(cssText(bare));
      else if (text && (before === '@import' || /^(?:url|(?:-webkit-)?image-set)\($/.test(inside))) add(cssText(text));
    }
    if (text === undefined && !bare) {
      if (token.endsWith('(')) open.push(token);
      else if (token === ')') open.pop();
      else if (token.startsWith('@')) rule = token;
      else if (token === ';' || token === '{') rule = '';
    }
    before = text === undefined ? token : '';
  }
}

// The addresses in a srcset, as a browser reads them: the comma inside an address, as in data:, does not end it.
// A bracket that is not closed goes on to the end.
function candidates(srcset: string) {
  return [...srcset.trim().matchAll(/[\s,]*(\S+)(?:(?<=,)|(?:\([^)]*(?:\)|$)|[^,(])*)/g)].map(match => match[1]!.replace(/(?<!,),+$/, ''));
}

// Only explicit render dependencies. Anchors, SDK reads and linked PDFs require separate user actions.
export function embedded(path: string, content: string, entries: readonly Entry[] = []) {
  const html = /\.html?$/i.test(path);
  const paths = new Set<string>();
  const limit = 64;
  let partial = false;
  let wiki: ReadonlyMap<string, Target> | undefined, unresolved: readonly string[] = [];
  function add(src?: string, from = path) {
    src = src?.trim();
    if (!src || src.startsWith('#') || /^data:/i.test(src) || src === '/__baalda/sdk.js') return;
    take(relativePath(from, src));
  }
  function take(target?: string) {
    try {
      if (!target || (paths.size >= limit && !paths.has(target))) { partial = true; return; }
      if (html) presentationMime(target);
      else if (mediaKind(target) !== 'image') return;
      paths.add(target);
    } catch { partial = true; }
  }
  if (html) {
    const prefix = content.slice(0, 1024 * 1024);
    partial = prefix.length !== content.length;
    const pending: DefaultTreeAdapterTypes.Node[] = [parse(prefix)];
    while (pending.length) {
      const node = pending.pop()!;
      if (!('childNodes' in node)) continue;
      if ('tagName' in node) {
        // In an SVG, xlink:href only counts without href.
        const attr = (name: string) => (node.attrs.find(a => a.name === name && !a.prefix) ?? node.attrs.find(a => a.name === name))?.value;
        const tag = node.tagName;
        // The page can only load pictures, scripts, styles and fonts. A video or a frame never opens, saved or not.
        if (tag === 'img' || tag === 'script' || (tag === 'input' && attr('type')?.toLowerCase() === 'image')) add(attr('src'));
        if (tag === 'image' || tag === 'feImage' || (tag === 'script' && !attr('src'))) add(attr('href'));
        if (tag === 'video') add(attr('poster'));
        if (['body', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th'].includes(tag)) add(attr('background'));
        if (tag === 'link' && attr('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')) add(attr('href'));
        if (tag === 'img' || tag === 'source') {
          const sources = attr('srcset');
          if (sources) for (const src of candidates(sources)) add(src);
        }
        if (tag === 'style') for (const child of node.childNodes) if ('value' in child) references(child.value, add);
        if (attr('style')) references(attr('style')!, add);
      }
      for (const child of node.childNodes) pending.push(child);
    }
  } else {
    // The images the reader draws, so ![[image.png]] is saved like ![](image.png).
    const note = compile(content, path, entries);
    for (const { path } of note.images) take(path);
    wiki = note.wiki;
    partial ||= !!note.outside || !!note.unresolvedImages;
    unresolved = note.unresolvedImages ?? [];
  }
  return {
    paths, html, wiki, unresolved, get partial() { return partial; },
    addStylesheet: (from: string, css: string) => references(css, src => add(src, from)),
  };
}
