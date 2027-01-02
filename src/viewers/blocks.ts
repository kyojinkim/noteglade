import { hostAddress, linkAddress } from '../reader/external';
import { mediaKind, relativePath } from '../reader/files';
import { parent, type Entry } from '../server/catalog';
import { signature, withoutComments } from './comments';
import { withoutTags } from './html';
import { cut } from './cut';
import { calloutOf, footnoteOf, isTitle, type Callout } from './marks';
import { documentAt, embedOf, hasFolder, isWiki, linkTarget, parser, placed, plainKey, plainPath, settle, targetKey, wikiName, withKept, type Kept, type Target } from './links';

// Text with its style. A link or image is an index into the resolved targets,
// so the native view never receives or returns a vault path.
// In a table an image is part of its cell: `image` is its index and `text` its caption.
// `comment`: not part of the text of the note. It is drawn on a color of its own.
// `web`: an index into the addresses outside the vault. `note`: the number of a footnote.
interface Run {
  text: string; bold?: true; italic?: true; strike?: true; code?: true; mark?: true; note?: true; sup?: true; sub?: true; underline?: true;
  link?: number; web?: number; missing?: true; image?: number; comment?: true;
}
interface Block {
  kind: 'text' | 'code' | 'html' | 'rule' | 'link' | 'image' | 'caption' | 'table' | 'source';
  runs?: Run[]; text?: string; target?: number; pdf?: boolean;
  // On an image inside a link: a tap opens the link.
  link?: number; web?: number;
  heading?: number; quote?: boolean; depth?: number; marker?: string;
  // Set on a task. The box replaces its bullet.
  checked?: boolean;
  rows?: Run[][][];
  // The language of code, as the note has it.
  lang?: string;
  // On code that describes a Mermaid diagram. A view that cannot draw it shows the code.
  diagram?: true;
  // An `html` block has the code of an HTML box. The blocks drawn from that code follow it, and `box` is the index of the
  // `html` block on all of them. Their `depth` and `quote` count from the box, which has its own in the `html` block.
  box?: number;
  // On every block of a callout, which is a quote too. Its first block is the title.
  callout?: Callout; title?: true;
}
// `outside` is set when the note has an image that is not a file of the vault.
export interface Compiled { locations?: Locations; unresolvedImages?: string[]; blocks: Block[]; links: Target[]; web?: string[]; images: Target[]; outside?: true; wiki?: ReadonlyMap<string, Target> }

// Properties at the top of a note are not part of its text. Without this,
// Markdown reads their closing line as the underline of a heading.
export function splitProperties(content: string) {
  const [block, properties] = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content) ?? [];
  if (!block || !properties || !/^[^\s:#][^:\n]*:/.test(properties)) return { body: content };
  return { properties: properties.replace(/\r/g, '').trim(), body: content.slice(block.length) };
}

// Deeper lists have no room on a phone.
const DEEPEST = 12;

// A longer note is shown as it is written.
const LARGEST = 512 * 1024;

// The same limit as in Baalda. A larger diagram stays code.
const LARGEST_DIAGRAM = 20_000;

const language = (info: string) => /^[^\s{]+/.exec(info.trim())?.[0];

// More can follow the language: ```mermaid title=Plan
function isDiagram(info: string, text: string) {
  return /^\s*(?:mermaid|mmd)(?:\s|$)/i.test(info) && !!text && text.length <= LARGEST_DIAGRAM;
}

// The first words of a note as plain text, for a list row.
export function preview(content: string) {
  const { body } = splitProperties(content);
  const start = body.slice(0, 4000);
  // Where a comment ends, only the whole text says. A note that is too large shows its comments as they are written.
  let text = start;
  if (start.includes('%%') && content.length <= LARGEST) try { text = withoutComments(parser, body, start.length); } catch { /* It is too deep. */ }
  text = withoutTags(text);
  const words = text.slice(0, cut(text, 0, 800)).replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[[ xX]\]\s/gm, '$1')
    .replace(/^((?:\s*>)+\s*)\[![\w-]+\][+-]?/gm, '$1')
    .replace(/\[\^[^\s[\]%]+\]:?/g, '')
    .replace(/(?<!=)==(?=[^\s=])([^\n]*?[^\s=])==(?!=)/g, '$1')
    // Links and images of Markdown first, so ![[1]](image.png) is not read as ![[1]].
    .replace(/!?\[((?:\[[^\]]*\]|[^[\]])*)\]\(\s*(?:<[^>\n]*>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, '$1')
    // Again, for an image inside a link.
    .replace(/!?\[((?:\[[^\]]*\]|[^[\]])*)\]\(\s*(?:<[^>\n]*>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, '$1')
    .replace(/!\[\[[^\]|\n]+\.(?:png|jpe?g|gif|webp|heic|heif)(?:\|[^\]\n]*)?\]\]/gi, '')
    // The number after | is a width, so the name of the file is the text.
    .replace(/!\[\[([^\]|\n]+)\|\s*\d+(?:x\d+)?\s*\]\]/g, '$1')
    .replace(/!?\[\[(?:[^\]|\n]*\|)?([^\]\n]+)\]\]/g, '$1')
    .replace(/^(?:[ \t]*>)+|[#*_~`]/gm, '').replace(/\s+/g, ' ').trim();
  // Half an emoji at the end is not valid text, and the whole list would not be shown.
  return words.slice(0, cut(words, 0, 240));
}

// One very long Text is slow to lay out and can exceed the largest texture.
function chunks(content: string, lines?: number[]) {
  const parts: string[] = [];
  let part: string | undefined;
  for (const [lineNumber, line] of content.split(/\r?\n/).entries()) {
    let at = 0;
    do {
      // Half an emoji is not valid text, and the native view would show nothing.
      const next = cut(line, at, 2000);
      if (part !== undefined && part.length > 2000) { parts.push(part); part = undefined; }
      if (part === undefined) lines?.push(lineNumber);
      const piece = line.slice(at, next);
      part = part === undefined ? piece : part + (at ? '' : '\n') + piece;
      at = next;
    } while (at < line.length);
  }
  if (part) parts.push(part);
  return parts;
}

// The note exactly as it is stored.
export function source(content: string): Compiled {
  return { blocks: chunks(content).map(text => ({ kind: 'source', text })), links: [], images: [] };
}

function plain(content: string): Compiled {
  return { links: [], images: [], blocks: [
    { kind: 'caption', text: 'Showing the original text for this large or complex note.' },
    ...chunks(content).map((text): Block => ({ kind: 'text', runs: [{ text }] })),
  ] };
}

// Ordinary space only, so a space written as &nbsp; stays.
// A loop, because a pattern for "space at the end" reads a long run of spaces again from each of its characters.
const blank = (text: string, at: number) => text[at] === ' ' || text[at] === '\t' || text[at] === '\n';
function start(text: string) {
  let at = 0;
  while (blank(text, at)) at++;
  return text.slice(at);
}
function end(text: string) {
  let at = text.length;
  while (blank(text, at - 1)) at--;
  return text.slice(0, at);
}

// A narrow space that does not break, so the color of a comment starts before its first letter.
const pad: Run = { text: '\u202F', comment: true };

// Nonnegative positions from older builds are block indices. New positions
// identify a source line and the block within it (several inline images can share a line).
interface Locations { lines: number[]; rows: Map<number, number[]>; legacyPlain: boolean }
const stride = 1_000_000; // More blocks than can fit on one line under the source size limit.

export function bookmark(note: Compiled, block: number, row = 0) {
  const loc = note.locations;
  if (!loc || loc.lines[block] === undefined) return block;
  const line = loc.rows.get(block)?.[row] ?? loc.lines[block]!;
  let first = block;
  while (first && loc.lines[first - 1] === line) first--;
  return -(line * stride + block - first + 1);
}

export function resume(note: Compiled, content: string, saved = 0) {
  const loc = note.locations;
  if (!loc || !saved || !loc.lines.length || !Number.isSafeInteger(saved)) return { start: Math.max(0, saved) };
  let line: number;
  if (saved > 0) {
    if (!loc.legacyPlain) return { start: saved };
    const starts: number[] = [];
    chunks(content, starts);
    // Block zero was the large-note warning.
    line = starts[saved - 1] ?? 0;
  } else line = Math.floor((-saved - 1) / stride);
  const ordinal = saved < 0 ? (-saved - 1) % stride : 0;
  let start = 0;
  while (start + 1 < loc.lines.length && loc.lines[start + 1]! < line) start++;
  if (loc.lines[start] !== line && loc.lines[start + 1] === line) start++;
  if (loc.lines[start + ordinal] === line) start += ordinal;
  const rows = loc.rows.get(start);
  if (!rows) return { start };
  let startRow = 0;
  while (startRow + 1 < rows.length && rows[startRow + 1]! <= line) startRow++;
  return { start, startRow };
}

export function compile(content: string, path: string, entries: readonly Entry[], kept?: Kept): Compiled {
  if (content.length > LARGEST) return plain(content);
  const known = kept ? withKept(entries, kept) : entries;
  const { properties, body } = splitProperties(content);
  let tokens;
  try { tokens = parser.parse(body, {}); } catch { return plain(content); }

  const blocks: Block[] = properties ? [{ kind: 'caption', text: properties }] : [];
  const offset = content.slice(0, content.length - body.length).split(/\r\n?|\n/).length - 1;
  const locations: Locations = { lines: properties ? [0] : [], rows: new Map(), legacyPlain: tokens.length > 5000 };
  let line = offset, tableLine = offset;
  let rowLines: number[] = [];
  // The names of images that lead nowhere now.
  let unresolvedImages: string[] | undefined;
  let wiki: Map<string, Target> | undefined;
  const links: Target[] = [], web: string[] = [], images: Target[] = [];
  let lists: (number | null)[] = [];
  const depth = () => Math.min(lists.length, DEEPEST) || undefined;
  // The callout of each open quote. A quote inside a callout is part of it.
  let quotes: (Callout | undefined)[] = [];
  // The open HTML box, and the lists and quotes around it.
  let box: { index: number; lists: typeof lists; quotes: typeof quotes } | undefined;
  let title: true | undefined;
  let heading: number | undefined, marker: string | undefined, checked: boolean | undefined;
  // True until a list item gets its first content. Only that content can make the item a task.
  let fresh = false;
  let rows: Run[][][] | undefined;
  let outside: true | undefined;

  // Text before an image keeps no space or line break at its end.
  function trail(runs: Run[]) {
    const fixed = (run?: Run) => !run || run.code || run.image !== undefined;
    for (let last = runs[runs.length - 1]; !fixed(last) && !(last!.text = end(last!.text)); last = runs[runs.length - 1]) runs.pop();
  }
  const places = new Map([[links, new Map<string, number>()], [images, new Map<string, number>()]]);
  function reference(list: Target[], target: Target) {
    const known = places.get(list)!, key = targetKey(target);
    const index = known.get(key) ?? list.push(target) - 1;
    known.set(key, index);
    return index;
  }
  const find = (target?: Target) => target && settle(target, entries);
  const relative = (href: unknown) => {
    const target = relativePath(path, String(href ?? ''));
    return find(target === undefined ? undefined : { path: target });
  };
  // Where a link leads. The copy of the note keeps the document that it led to, for a [[name]] and for a path.
  function follow(part: Parameters<typeof linkTarget>[0]) {
    const led = linkTarget(part, path, known, kept), target = find(led);
    const named = wikiName(part), plain = plainPath(part, path);
    if (named !== undefined && target) (wiki ??= new Map()).set(named, target);
    // Only a document has an ID to follow.
    if (plain !== undefined && target?.id) (wiki ??= new Map()).set(plainKey(plain), target);
    return { led, target, named };
  }
  // Every block inside a quote is drawn as part of it.
  function put(block: Block) {
    locations.lines.push(line);
    if (box) block = { ...block, box: box.index };
    blocks.push(quotes.length ? { ...block, quote: true, callout: quotes[quotes.length - 1], title } : block);
    title = undefined;
  }
  function add(runs: Run[]) {
    if (!runs.length && !marker) return;
    put({ kind: 'text', runs, heading, depth: depth(), marker, checked });
    marker = checked = undefined;
  }
  // An image, table, rule or inner list does not sit beside a number, so the number or box of its list item goes on a line before it.
  function lead() {
    if (marker) add([]);
  }

  // A footnote has the number of the first place that names it. Any that no place names come after those.
  const notes = new Map<string, number>();
  for (const { type, children, meta } of [...tokens.filter(token => token.type === 'inline'), ...tokens.filter(token => token.type === 'footnote_open')]) {
    for (const found of type === 'inline' ? children ?? [] : [{ meta }]) {
      const name = footnoteOf(found);
      if (name !== undefined && !notes.has(name)) notes.set(name, notes.size + 1);
    }
  }
  const numbered = (token: { meta: unknown }) => `[${notes.get(footnoteOf(token) ?? '')}]`;
  const addresses = new Map<string, number>();
  // Where a link leads out of the vault, as an index into `web`.
  function outward(part: Parameters<typeof linkTarget>[0]) {
    if (isWiki(part)) return;
    const href = String(part.attrGet('href') ?? ''), file = plainPath(part, path);
    // A document at that path comes before an address that is written without https: or mailto:.
    // So does the one that was there when the note was saved, also when it has another path now.
    if (file !== undefined && (kept?.wiki?.has(plainKey(file)) || documentAt(entries, { path: file }))) return;
    const address = linkAddress(href) ?? hostAddress(href, file === undefined ? undefined : () => {
      if (!hasFolder(entries, parent(file))) return false;
      // The file has another name now. The saved list can lack the folder, so the copy of the note keeps the path.
      (wiki ??= new Map()).set(plainKey(file), { path: file });
      return true;
    });
    if (address === undefined) return;
    const index = addresses.get(address) ?? web.push(address) - 1;
    addresses.set(address, index);
    return index;
  }

  for (const token of tokens) {
    if (token.map) line = offset + token.map[0];
    switch (token.type) {
      case 'heading_open': heading = Number(token.tag.slice(1)); fresh = false; break;
      case 'heading_close': heading = undefined; break;
      case 'blockquote_open': quotes.push(calloutOf(token) ?? quotes[quotes.length - 1]); fresh = false; break;
      case 'blockquote_close': quotes.pop(); break;
      case 'footnote_open': lead(); lists.push(null); marker = numbered(token); break;
      case 'footnote_close': add([]); lists.pop(); break;
      case 'bullet_list_open': lead(); lists.push(null); break;
      case 'ordered_list_open': lead(); lists.push(Number(token.attrGet('start') ?? '1')); break;
      case 'ordered_list_close':
      case 'bullet_list_close': lists.pop(); break;
      case 'list_item_open': {
        const n = lists[lists.length - 1];
        marker = n == null ? '•' : n + '.';
        if (n != null) lists[lists.length - 1] = n + 1;
        fresh = true;
        break;
      }
      case 'list_item_close': add([]); fresh = false; break;
      case 'hr': lead(); put({ kind: 'rule' }); fresh = false; break;
      case 'code_block':
      case 'fence': {
        // Code is drawn beside the number of its list item, like text.
        const text = token.content.trimEnd();
        put({ kind: 'code', text, depth: depth(), marker, lang: language(token.info), diagram: isDiagram(token.info, text) || undefined });
        marker = undefined;
        fresh = false;
        break;
      }
      case 'html_box_open':
        lead();
        fresh = false;
        put({ kind: 'html', text: token.content.trimEnd(), depth: depth(), lang: language(token.info), box: blocks.length });
        box = { index: blocks.length - 1, lists, quotes };
        lists = [];
        quotes = [];
        break;
      case 'html_box_close': {
        const { index } = box!;
        ({ lists, quotes } = box!);
        box = undefined;
        fresh = false;
        // Nothing was drawn, as from <p>&nbsp;</p>, so only the code is there to show.
        if (index === blocks.length - 1) blocks[index] = { ...blocks[index]!, kind: 'code', box: undefined };
        break;
      }
      case 'comment_block': {
        lead();
        fresh = false;
        const text = token.content.trim(), starts: number[] = [];
        // The text starts below the line of the mark, and below empty lines.
        const first = line + token.content.slice(0, token.content.indexOf(text)).split('\n').length;
        for (const [index, part] of chunks(text, starts).entries()) {
          line = first + starts[index]!;
          const name = index ? '' : signature(part), runs: Run[] = name ? [{ text: name, bold: true, comment: true }] : [];
          put({ kind: 'text', runs: [...runs, { text: part.slice(name.length), comment: true }], depth: depth() });
        }
        break;
      }
      case 'table_open': lead(); tableLine = line; rowLines = []; rows = []; fresh = false; break;
      case 'tr_open': rowLines.push(line); rows?.push([]); break;
      case 'table_close':
        line = tableLine;
        locations.rows.set(blocks.length, rowLines);
        if (rows) put({ kind: 'table', rows });
        rows = undefined;
        break;
      case 'inline': {
        const parts = token.children ?? [];
        title = isTitle(token) || undefined;
        const [first, middle, last] = parts;
        const box = fresh && first?.type === 'text' && /^\[([ xX])\](?:\s+|$)/.exec(first.content);
        fresh = false;
        if (box) {
          checked = box[1] !== ' ';
          first.content = first.content.slice(box[0].length);
        }
        if (!rows && parts.length === 3 && first?.type === 'link_open' && !isWiki(first) && middle?.type === 'text' && last?.type === 'link_close') {
          const target = outward(first) === undefined ? follow(first).target : undefined;
          if (target) {
            put({ kind: 'link', text: middle.content, target: reference(links, target),
              pdf: mediaKind(target.path) === 'pdf', marker, depth: depth() });
            marker = undefined;
            break;
          }
        }
        let runs: Run[] = [];
        let bold = false, italic = false, strike = false, mark = false, sup = false, sub = false, underline = false;
        let link: number | undefined, web: number | undefined, missing: true | undefined;
        // Set inside ![[…]]. 'image': its text is not shown beside the image.
        // 'inner': it is inside a link, so its text is part of that link.
        let embedded: 'image' | 'inner' | undefined;
        // True from an image to the next text.
        let after = false;
        // 'open' until the comment gets its first text. An empty one shows nothing.
        let comment: 'open' | 'more' | undefined;
        // How much of the name of its author is still to come. A link can hold only a part of the name.
        let name = 0;
        const author = (from: number) => {
          let text = '';
          for (let at = from; at < parts.length; at++) {
            const part = parts[at]!;
            if (part.type === 'text') text += part.content;
            else if (part.type === 'softbreak') text += '\n';
            else if (!part.nesting || part.type === 'comment_close' || embedOf(part) !== undefined) break;
          }
          return signature(text).length;
        };
        const picture = (target: Target | undefined, caption: string) => {
          const found = target && mediaKind(target.path) === 'image' ? reference(images, placed(target, entries)) : undefined;
          // An image that cannot be shown is text inside a table, and inside a link it is the text of that link.
          if (found === undefined && (rows || link !== undefined || web !== undefined)) { runs.push({ text: caption || 'Image', link, web }); return; }
          if (rows) { trail(runs); runs.push({ text: caption, image: found, link, web }); return; }
          trail(runs);
          if (runs.length) add(runs);
          else lead();
          runs = [];
          after = true;
          if (found !== undefined) put({ kind: 'image', text: caption, target: found, link, web });
          else put({ kind: 'caption', text: 'Image unavailable · ' + (caption || 'External source') });
        };
        for (const [at, part] of parts.entries()) {
          switch (part.type) {
            case 'strong_open': case 'strong_close': bold = part.nesting === 1; break;
            case 'em_open': case 'em_close': italic = part.nesting === 1; break;
            case 's_open': case 's_close': strike = part.nesting === 1; break;
            case 'mark_open': case 'mark_close': mark = part.nesting === 1; break;
            case 'sup_open': case 'sup_close': sup = part.nesting === 1; break;
            case 'sub_open': case 'sub_close': sub = part.nesting === 1; break;
            case 'u_open': case 'u_close': underline = part.nesting === 1; break;
            case 'footnote_ref': runs.push({ text: numbered(part), note: true, link, web, comment: comment && true }); after = false; break;
            case 'softbreak': case 'hardbreak': if (!after) runs.push({ text: '\n', comment: comment && true }); break;
            case 'comment_open': comment = 'open'; name = author(at + 1); break;
            case 'comment_close': comment = undefined; name = 0; if (runs[runs.length - 1]?.comment) runs.push(pad); break;
            case 'link_open': {
              const address = outward(part);
              if (address !== undefined) { web = address; break; }
              const { led, target, named } = follow(part);
              const caption = embedOf(part);
              if (caption !== undefined && !target && mediaKind(String(part.meta?.wiki ?? '').split(/[|#]/)[0]!.trim()) === 'image') (unresolvedImages ??= []).push(named ?? '');
              if (caption !== undefined && led && mediaKind(led.path) === 'image') {
                picture(led, caption);
                embedded = 'image';
                break;
              }
              if (caption !== undefined && (link !== undefined || web !== undefined || missing)) { embedded = 'inner'; break; }
              link = target ? reference(links, target) : undefined;
              missing = !target && isWiki(part) || undefined;
              break;
            }
            // The end of ![[image.png]] does not end a link around it.
            case 'link_close': if (embedded) embedded = undefined; else link = web = missing = undefined; break;
            case 'image': {
              const src = String(part.attrGet('src') ?? '').trim();
              const target = relative(src);
              // An image from outside the vault. An empty address, a place in the page and inline data are not.
              if (!target && src && !src.startsWith('#') && !/^data:/i.test(src)) outside = true;
              picture(target, part.content);
              break;
            }
            default:
              // Text after an image starts on its own line, so it keeps no space from that side.
              const beside = after || runs[runs.length - 1]?.image !== undefined;
              const text = beside && part.type !== 'code_inline' ? start(part.content) : part.content;
              name = Math.max(0, name - (part.content.length - text.length));
              if (!text || embedded === 'image') break;
              // The name of the author stands out.
              const named = text.slice(0, name);
              name -= named.length;
              if (comment === 'open') runs.push(pad);
              if (named) runs.push({ text: named, bold: true, link, web, missing, comment: true });
              comment &&= 'more';
              if (named.length < text.length) runs.push({ text: text.slice(named.length), bold: bold || undefined, italic: italic || undefined,
                strike: strike || undefined, mark: mark || undefined, sup: sup || undefined, sub: sub || undefined, underline: underline || undefined, code: part.type === 'code_inline' || undefined, link, web, missing, comment: comment && true });
              after = false;
          }
        }
        if (rows) rows[rows.length - 1]?.push(runs);
        // A task without text still takes its box here, so a later block cannot get it.
        else if (box || runs.some(run => run.text.trim())) add(runs);
        title = undefined;
      }
    }
  }
  return { blocks, links, web, images, outside, locations, unresolvedImages, wiki };
}
