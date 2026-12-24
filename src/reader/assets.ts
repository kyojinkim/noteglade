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

function references(css: string, add: (src: string) => void) {
  for (const match of css.matchAll(/(?:url\(\s*|@import\s+)["']?([^"')\s]+)["']?/gi)) add(match[1]!);
}

// Only explicit render dependencies. Anchors, SDK reads and linked PDFs require separate user actions.
export function embedded(path: string, content: string, entries: readonly Entry[] = []) {
  const html = /\.html?$/i.test(path);
  const paths = new Set<string>();
  const limit = 64;
  let partial = false;
  let wiki: ReadonlyMap<string, Target> | undefined, unresolved: readonly string[] = [];
  function add(src?: string, from = path) {
    if (!src || src.startsWith('#') || /^data:/i.test(src) || src === '/__baalda/sdk.js') return;
    take(relativePath(from, src.trim()));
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
        const attr = (name: string) => node.attrs.find(a => a.name === name)?.value;
        const tag = node.tagName;
        if (tag === 'img' || tag === 'script' || tag === 'source') add(attr('src'));
        if (tag === 'link' && attr('rel')?.toLowerCase() === 'stylesheet') add(attr('href'));
        if (tag === 'img' || tag === 'source') {
          const sources = attr('srcset');
          if (sources && !sources.includes('data:')) for (const item of sources.split(',')) add(item.trim().split(/\s+/)[0]);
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
