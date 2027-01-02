import type MarkdownIt from 'markdown-it';
import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

// HTML in a note is drawn as Baalda draws it: its text, tables, pictures and links, without styles and scripts. It
// becomes the same tokens as Markdown, so nothing in it runs, and links and images follow the same rules.
type Parser = InstanceType<typeof MarkdownIt>;
type Token = ReturnType<Parser['parse']>[number];
type Core = Parameters<Parameters<Parser['core']['ruler']['push']>[1]>[0];
type Inline = Parameters<Parameters<Parser['inline']['ruler']['push']>[1]>[0];
type Node = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;

const words = (text: string) => new Set(text.split(' '));
// Nothing inside these is text of the note.
const hidden = words('script style link meta base head title template noscript noembed noframes xmp plaintext frame frameset portal ' +
  'fencedframe param source track datalist');
const media = words('video audio iframe embed object');
const blocks = words('address article aside center dd details dialog dir div dl dt fieldset figcaption figure footer form header hgroup legend ' +
  'main menu nav optgroup option p search section summary body html h1 h2 h3 h4 h5 h6 ul ol li blockquote pre table caption thead tbody tfoot ' +
  'tr td th hr');
const rowParts = words('thead tbody tfoot tr td th');
const plain = words('a abbr acronym area b bdi bdo big br button canvas cite code col colgroup data del dfn em font i img input ins kbd ' +
  'label map mark meter nobr output picture progress q rp rt ruby s samp select slot small span strike strong sub sup textarea time tt u var wbr');
const known = (name: string) => plain.has(name) || blocks.has(name) || hidden.has(name) || media.has(name);
const styles: Record<string, string> = {
  b: 'strong', strong: 'strong', i: 'em', em: 'em', cite: 'em', dfn: 'em', var: 'em', s: 's', del: 's', strike: 's', u: 'u', ins: 'u',
  mark: 'mark', sup: 'sup', sub: 'sub',
};
const mono = words('code kbd samp tt');

// Larger or deeper HTML is shown as its source.
const LARGEST = 100_000, DEEPEST = 100;

function fragment(html: string) {
  let left = html.length + 1000;
  const depths = new WeakMap<object, number>();
  // A few unclosed tags can make far more elements than the text has letters.
  const count = () => { if (!left--) throw new Error('This HTML is too complex.'); };
  const below = (parent: object, node: object) => {
    const depth = (depths.get(parent) ?? 0) + 1;
    if (depth > DEEPEST) throw new Error('This HTML is nested too deeply.');
    depths.set(node, depth);
  };
  const adapter: typeof defaultTreeAdapter = {
    ...defaultTreeAdapter,
    createElement(...input) { count(); return defaultTreeAdapter.createElement(...input); },
    appendChild(parent, node) { below(parent, node); defaultTreeAdapter.appendChild(parent, node); },
    insertBefore(parent, node, next) { below(parent, node); defaultTreeAdapter.insertBefore(parent, node, next); },
    insertText(parent, text) { count(); defaultTreeAdapter.insertText(parent, text); },
  };
  return parseFragment(html, { treeAdapter: adapter, sourceCodeLocationInfo: true, scriptingEnabled: false }).childNodes;
}

const attribute = (node: Element, name: string) => node.attrs.find(item => item.name === name)?.value;
const isElement = (node: Node): node is Element => 'tagName' in node;
function textOf(node: Element): string {
  return node.childNodes.map(child => child.nodeName === '#text' ? (child as DefaultTreeAdapterTypes.TextNode).value :
    isElement(child) ? child.tagName === 'br' ? '\n' : textOf(child) : '').join('');
}

function linkTokens(md: Parser, make: (type: string, nesting: -1 | 0 | 1) => Token, node: Element): Token[] {
  const inner = node.childNodes.filter(isElement).find(child => child.tagName === 'source');
  const src = (attribute(node, 'src') ?? attribute(node, 'data') ?? (inner && attribute(inner, 'src')) ?? '').trim();
  const href = md.normalizeLink(src);
  if (!src || !md.validateLink(href)) return [];
  const open = make('link_open', 1), text = make('text', 0);
  open.attrs = [['href', href]];
  text.content = attribute(node, 'title')?.trim() || (/^(?:[a-z][\w+.-]*:)?\/\//i.test(src) ? src : src.split(/[?#]/)[0]!.split('/').pop() || src);
  return [open, text, make('link_close', -1)];
}

function imageToken(md: Parser, make: (type: string, nesting: -1 | 0 | 1) => Token, node: Element) {
  const image = make('image', 0), src = md.normalizeLink((attribute(node, 'src') ?? '').trim());
  image.attrs = [['src', md.validateLink(src) ? src : ''], ['alt', '']];
  image.content = attribute(node, 'alt')?.replace(/\s+/g, ' ').trim() ?? '';
  return image;
}

function linkHref(md: Parser, node: Element) {
  const href = attribute(node, 'href')?.trim();
  const address = href && md.normalizeLink(href);
  return address && md.validateLink(address) ? address : undefined;
}

// The tokens of some HTML. `line` is where it starts and `end` the last line that it can name. Undefined without visible content.
function convert(state: Core, html: string, line: number, end: number): Token[] | undefined {
  const { md } = state, out: Token[] = [];
  let at = line, shown = false;
  const make = (type: string, nesting: -1 | 0 | 1) => new state.Token(type, '', nesting);
  function push(type: string, nesting: -1 | 0 | 1) {
    const token = make(type, nesting);
    token.block = true;
    token.map = [at, at + 1];
    out.push(token);
    return token;
  }

  // The current line of text, with the styles around it. A style can hold several paragraphs.
  interface Style { type: string; attrs?: [string, string][] }
  const open: Style[] = [];
  let parts: Token[] = [], last: Token | undefined, visible = false, breaks = 0, code = 0, item = false;
  // Above zero in a heading or a cell, where a paragraph is only a new line.
  let single = 0;
  const has = (type: string) => open.some(style => style.type === type);
  function start({ type, attrs }: Style) {
    const token = make(type + '_open', 1);
    if (attrs) token.attrs = attrs;
    parts.push(token);
  }
  function content(...tokens: Token[]) {
    if (!parts.length) open.forEach(start);
    if (visible) for (; breaks; breaks--) parts.push(make('hardbreak', 0));
    breaks = 0;
    parts.push(...tokens);
    last = undefined;
    visible = true;
  }
  // Space at the end of a line is not shown.
  function trim() { if (last?.content.endsWith(' ')) last.content = last.content.slice(0, -1); }
  function newLine() { trim(); last = undefined; if (visible) breaks = Math.min(breaks + 1, 3); }
  let blank = true;
  function text(value: string) {
    let words = value.replace(/[ \t\n\r\f]+/g, ' ');
    if (blank && words.startsWith(' ')) words = words.slice(1);
    if (!words) return;
    if (words === ' ' && !visible) return;
    const token = make(code ? 'code_inline' : 'text', 0);
    token.content = words;
    if (words === ' ' && breaks) return;
    content(token);
    last = token;
    blank = words.endsWith(' ');
  }
  function take() {
    trim();
    if (parts.length) for (const { type } of [...open].reverse()) parts.push(make(type + '_close', -1));
    const taken = visible ? parts : [];
    parts = [];
    last = undefined;
    visible = false;
    blank = true;
    breaks = 0;
    return taken;
  }
  function flush() {
    if (single) { if (visible && !breaks) newLine(); blank = true; return; }
    const children = take();
    if (!children.length) return;
    push('inline', 0).children = children;
    shown = true;
    item = false;
  }
  function styled(style: Style | undefined, run: () => void) {
    if (!style || has(style.type)) { run(); return; }
    open.push(style);
    if (parts.length) start(style);
    run();
    open.pop();
    if (parts.length) parts.push(make(style.type + '_close', -1));
  }
  // A heading or a cell takes its content as one line of text.
  function whole(run: () => void) {
    flush();
    single++;
    run();
    single--;
    return take();
  }

  function table(rowNodes: Node[]) {
    flush();
    const rows: { node: Element; cells: Element[] }[] = [], captions: Element[] = [];
    const collect = (nodes: Node[]) => {
      let loose: Element[] | undefined;
      for (const node of nodes) {
        if (!isElement(node)) continue;
        if (node.tagName === 'caption') captions.push(node);
        else if (node.tagName === 'tr') { rows.push({ node, cells: node.childNodes.filter(isElement).filter(cell => /^t[dh]$/.test(cell.tagName)) }); loose = undefined; }
        else if (node.tagName === 'td' || node.tagName === 'th') {
          if (!loose) rows.push({ node, cells: loose = [] });
          loose.push(node);
        } else if (rowParts.has(node.tagName)) { collect(node.childNodes); loose = undefined; }
      }
    };
    collect(rowNodes);
    for (const caption of captions) { walk(caption.childNodes); flush(); }
    const filled = rows.filter(row => row.cells.length);
    if (!filled.length) return;
    push('table_open', 1);
    for (const { node, cells } of filled) {
      place(node);
      push('tr_open', 1);
      for (const cell of cells) {
        const children = whole(() => walk(cell.childNodes));
        push('inline', 0).children = children;
        if (children.length) shown = true;
      }
      push('tr_close', -1);
    }
    push('table_close', -1);
  }

  // Elements can stand in another order than their source, but lines never go back.
  function place(node: Node) {
    const from = node.sourceCodeLocation?.startLine;
    if (from) at = Math.min(end, Math.max(at, line + from - 1));
  }
  const source = (location?: { startOffset: number; endOffset: number } | null) => location ? html.slice(location.startOffset, location.endOffset) : '';

  function walk(nodes: Node[]) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      if (!parts.length) place(node);
      if (node.nodeName === '#text') { text((node as DefaultTreeAdapterTypes.TextNode).value); continue; }
      if (node.nodeName === '#comment') {
        // <?php … ?> is a comment for a browser, but text for its author.
        const written = source(node.sourceCodeLocation);
        if (!written.startsWith('<!--')) text(written);
        continue;
      }
      if (!isElement(node)) continue;
      if (rowParts.has(node.tagName) && !single) {
        const from = i;
        while (i + 1 < nodes.length && (rowParts.has(nodes[i + 1]!.nodeName) || (nodes[i + 1]!.nodeName === '#text' &&
          !(nodes[i + 1] as DefaultTreeAdapterTypes.TextNode).value.trim()) || nodes[i + 1]!.nodeName === '#comment')) i++;
        table(nodes.slice(from, i + 1));
      } else element(node);
    }
  }

  function element(node: Element) {
    const name = node.tagName, inner = () => walk(node.childNodes);
    const fence = (value: string, info: string) => {
      if (!value.trim()) return;
      if (single) { code++; text(value); code--; return; }
      flush();
      place(node);
      const token = push('fence', 0);
      token.content = value;
      token.info = info;
      shown = true;
      item = false;
    };
    if (name === 'svg') { fence(source(node.sourceCodeLocation), 'svg'); return; }
    if (hidden.has(name) || name === 'annotation') return;
    if (media.has(name)) {
      const link = linkTokens(md, make, node);
      // The text of a link is no second link.
      if (link.length) content(...has('link') ? [link[1]!] : link);
      else inner();
      blank = false;
      return;
    }
    if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') { inner(); return; }
    if (!known(name)) {
      text(source(node.sourceCodeLocation?.startTag ?? node.sourceCodeLocation));
      inner();
      text(source(node.sourceCodeLocation?.endTag));
      return;
    }
    switch (name) {
      case 'br': newLine(); blank = true; return;
      case 'wbr': return;
      case 'img': content(imageToken(md, make, node)); blank = false; return;
      case 'input': {
        const kind = attribute(node, 'type')?.toLowerCase();
        if (kind === 'checkbox' || kind === 'radio') {
          const checked = attribute(node, 'checked') !== undefined, task = item && !visible && kind === 'checkbox' && !single;
          const box = make('text', 0);
          box.content = task ? checked ? '[x] ' : '[ ] ' : checked ? '☑ ' : '☐ ';
          content(box);
          blank = true;
        } else if (kind !== 'hidden') text(attribute(node, 'value') ?? attribute(node, 'placeholder') ?? '');
        return;
      }
      case 'a': {
        const href = linkHref(md, node);
        styled(href ? { type: 'link', attrs: [['href', href]] } : undefined, inner);
        return;
      }
      case 'hr': flush(); if (!single) { push('hr', 0); shown = true; } return;
      case 'pre': {
        const inside = node.childNodes.filter(isElement).find(child => child.tagName === 'code');
        const type = [node, inside].map(child => child && /(?:^|\s)lang(?:uage)?-(\S+)/.exec(attribute(child, 'class') ?? '')?.[1]).find(Boolean);
        fence(textOf(node), type ?? '');
        return;
      }
      case 'table': if (single) { flush(); inner(); flush(); } else table(node.childNodes); return;
    }
    if (mono.has(name)) { code++; inner(); code--; return; }
    if (styles[name]) { styled({ type: styles[name] }, inner); return; }
    if (!blocks.has(name)) { inner(); return; }

    if (single) {
      if (name === 'td' || name === 'th') { inner(); text(' '); return; }
      flush();
      if (name === 'li') text('• ');
      inner();
      flush();
      return;
    }
    flush();
    place(node);
    if (/^h[1-6]$/.test(name)) {
      const children = whole(inner);
      if (!children.length) return;
      push('heading_open', 1).tag = name;
      push('inline', 0).children = children;
      push('heading_close', -1);
      shown = true;
    } else if (name === 'ul' || name === 'ol' || name === 'li' || name === 'blockquote') {
      const type = name === 'ul' ? 'bullet_list' : name === 'ol' ? 'ordered_list' : name === 'li' ? 'list_item' : name;
      const token = push(type + '_open', 1), from = Number.parseInt(attribute(node, 'start') ?? '', 10);
      if (name === 'ol' && Number.isSafeInteger(from)) token.attrs = [['start', String(from)]];
      item = name === 'li';
      inner();
      flush();
      item = false;
      push(type + '_close', -1);
    } else {
      if (name === 'summary' || name === 'dt') styled({ type: 'strong' }, () => { inner(); flush(); });
      else inner();
      flush();
    }
  }

  walk(fragment(html));
  flush();
  return shown ? out : undefined;
}

// The tags in a paragraph, a heading or a cell. Markdown can stand between them.
function tags(state: Core, children: Token[]) {
  if (!children.some(token => token.type === 'html_inline')) return children;
  const { md } = state, out: Token[] = [], depth: Record<string, number> = {};
  const make = (type: string, nesting: -1 | 0 | 1) => new state.Token(type, '', nesting);
  const names = children.map(({ type, content }) => type === 'html_inline' ? /^<(\/?[a-z][a-z\d-]*)/i.exec(content)?.[1]?.toLowerCase() : undefined);
  // For each place, the next place that closes the same element.
  const closes: (number | undefined)[] = [], next = new Map<string, number>();
  for (let i = names.length - 1; i >= 0; i--) {
    const name = names[i];
    if (name?.startsWith('/')) next.set(name.slice(1), i);
    else if (name) closes[i] = next.get(name);
  }
  let code = 0, link: 'tag' | 'mark' | undefined;
  // One style inside the same one, as in <b>a **b** c</b>, changes nothing.
  const style = (token: Token) => {
    const key = token.type.replace(/_(?:open|close)$/, '');
    const now = depth[key] ?? 0;
    if (token.nesting === 1) { depth[key] = now + 1; if (!now) out.push(token); }
    else if (now) { depth[key] = now - 1; if (now === 1) out.push(token); }
  };
  for (let i = 0; i < children.length; i++) {
    const token = children[i]!, name = names[i];
    if (token.type !== 'html_inline') {
      if (/^(?:strong|em|s|mark)_(?:open|close)$/.test(token.type)) { style(token); continue; }
      if (token.type === 'link_open') { if (link === 'tag') out.push(make('link_close', -1)); link = 'mark'; }
      if (token.type === 'link_close') link = undefined;
      if (code && token.type === 'text') token.type = 'code_inline';
      out.push(token);
      continue;
    }
    if (!name) continue;
    const closing = name.startsWith('/'), tag = closing ? name.slice(1) : name;
    // Only these have an attribute that counts.
    const node = () => fragment(token.content).find(isElement);
    if (styles[tag]) style(make(styles[tag] + (closing ? '_close' : '_open'), closing ? -1 : 1));
    else if (mono.has(tag)) code = Math.max(0, code + (closing ? -1 : 1));
    else if (tag === 'br') out.push(make('hardbreak', 0));
    else if (closing) {
      if (tag === 'a' && link === 'tag') { out.push(make('link_close', -1)); link = undefined; }
    } else if (hidden.has(tag)) i = closes[i] ?? i;
    else if (tag === 'a') {
      const element = link || closes[i] === undefined ? undefined : node(), href = element && linkHref(md, element);
      if (!href) continue;
      const open = make('link_open', 1);
      open.attrs = [['href', href]];
      out.push(open);
      link = 'tag';
    } else if (tag === 'img') { const element = node(); if (element) out.push(imageToken(md, make, element)); }
    else if (media.has(tag)) {
      const end = closes[i];
      const element = end === undefined ? node() : fragment(children.slice(i, end + 1).filter((_, at) => names[i + at]).map(part => part.content).join('')).find(isElement);
      const found = element ? linkTokens(md, make, element) : [];
      if (!found.length) continue;
      out.push(...link ? [found[1]!] : found);
      i = end ?? i;
    } else if (tag === 'input') {
      const element = node();
      if (element && attribute(element, 'type')?.toLowerCase() === 'checkbox') {
        const box = make('text', 0);
        box.content = attribute(element, 'checked') === undefined ? '☐ ' : '☑ ';
        out.push(box);
      }
    }
  }
  return out;
}

const written = /<(?:([a-z][a-z\d-]*)(?:\s+[a-z_:][\w:.-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?|\/([a-z][a-z\d-]*)\s*)>/iy;
const ends = new WeakMap<Inline, { comment: number; link: number; open?: boolean }>();

export function htmlRules(md: Parser) {
  md.options.html = true;
  // Only known tags, in place of the rule of the parser. <your-key> and List<String> are text, and links are in them.
  md.inline.ruler.at('html_inline', (state, silent) => {
    const { src, pos } = state;
    if (src[pos] !== '<') return false;
    let end = ends.get(state);
    if (!end) ends.set(state, end = { comment: src.lastIndexOf('-->'), link: src.toLowerCase().lastIndexOf('</a') });
    let to: number;
    if (src.startsWith('<!--', pos)) {
      if (end.comment < pos + 4) return false;
      to = src.indexOf('-->', pos + 4) + 3;
    } else {
      written.lastIndex = pos;
      const found = written.exec(src), name = (found?.[1] ?? found?.[2])?.toLowerCase();
      if (!found || !known(name!)) return false;
      to = written.lastIndex;
      // An address between <a> and </a> is part of that link.
      if (!silent && name === 'a') {
        if (found[2] && end.open) { state.linkLevel--; end.open = false; }
        else if (found[1] && !end.open && end.link > pos && /\shref\s*=/i.test(found[0])) { state.linkLevel++; end.open = true; }
      }
    }
    if (to > state.posMax) return false;
    if (!silent) state.push('html_inline', '', 0).content = src.slice(pos, to);
    state.pos = to;
    return true;
  });

  // A line of only <your-key> is no HTML either. The rule of the parser has no name to call, so it is the one that goes when it is turned off.
  const { ruler } = md.block, all = ruler.getRules('');
  ruler.disable('html_block');
  const rest = ruler.getRules(''), block = all.find(rule => !rest.includes(rule))!;
  ruler.enable('html_block');
  ruler.at('html_block', (state, start, end, silent) => {
    const from = state.bMarks[start]! + state.tShift[start]!;
    if (state.src[from] !== '<') return false;
    const name = /^<\/?([a-z][a-z\d-]*)/i.exec(state.src.slice(from, Math.min(from + 80, state.eMarks[start]!)))?.[1]?.toLowerCase();
    return (name === undefined || known(name)) && block(state, start, end, silent);
  }, { alt: ['paragraph', 'reference', 'blockquote'] });

  md.core.ruler.after('callout', 'html', state => {
    const tokens: Token[] = [];
    for (const token of state.tokens) {
      if (token.type === 'inline' && token.children) token.children = tags(state, token.children);
      const fence = token.type === 'fence' && /^\s*html?(?:\s|$)/i.test(token.info);
      if (!fence && token.type !== 'html_block') { tokens.push(token); continue; }
      const [first, last] = token.map!;
      try {
        if (token.content.length > LARGEST) throw new Error('This HTML is too large.');
        const drawn = convert(state, token.content, first + Number(fence), last - 1);
        // The note can show the code of a fence in place of what is drawn from it.
        if (fence && drawn) {
          const box = new state.Token('html_box_open', '', 1);
          box.map = token.map;
          box.info = token.info;
          box.content = token.content;
          tokens.push(box);
        }
        // One push for each, because a call with very many arguments fails.
        for (const part of drawn ?? (fence ? [token] : [])) tokens.push(part);
        if (fence && drawn) tokens.push(new state.Token('html_box_close', '', -1));
      } catch {
        if (!fence) { token.type = 'fence'; token.info = 'html'; }
        tokens.push(token);
      }
    }
    state.tokens = tokens;
  });
}

// The start of a note without tags, for a preview.
export function withoutTags(text: string) {
  if (!text.includes('<')) return text;
  return text.replace(/<!--[\s\S]*?-->|^[ \t>]*<!--[\s\S]*$/gm, '')
    .replace(/<(script|style|title|template|noscript|noembed|noframes|xmp)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$(?![\s\S]))/gi, ' ')
    .replace(/<\/?([a-z][a-z\d-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, (tag, name: string) =>
      !known(name.toLowerCase()) ? tag : blocks.has(name.toLowerCase()) || /^br$/i.test(name) ? ' ' : '');
}
