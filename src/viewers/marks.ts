import type MarkdownIt from 'markdown-it';
import { linkAddress } from '../reader/external';

type Parser = InstanceType<typeof MarkdownIt>;
type Inline = Parameters<Parameters<Parser['inline']['ruler']['push']>[1]>[0];

// ==highlight==, by the rules of Baalda: exactly two marks, that open and close like those of ~~text~~.
function highlights(md: Parser) {
  md.inline.ruler.after('strikethrough', 'highlight', (state, silent) => {
    if (silent || state.src[state.pos] !== '=') return false;
    const { length, can_open, can_close } = state.scanDelims(state.pos, true);
    state.push('text', '', 0).content = '='.repeat(length);
    if (length === 2) state.delimiters.push({ marker: 0x3D, length: 0, token: state.tokens.length - 1, end: -1, open: can_open, close: can_close });
    state.pos += length;
    return true;
  });
  md.inline.ruler2.after('emphasis', 'highlight', state => {
    for (const delimiters of [state.delimiters, ...state.tokens_meta.map(meta => meta?.delimiters)]) for (const mark of delimiters ?? []) {
      if (mark.marker !== 0x3D || mark.end < 0) continue;
      for (const [token, type, nesting] of [[mark.token, 'mark_open', 1], [delimiters![mark.end]!.token, 'mark_close', -1]] as const) {
        Object.assign(state.tokens[token]!, { type, nesting, tag: 'mark', content: '' });
      }
    }
    return true;
  });
}

// A footnote stays where it is written, because the place of a reader in a note follows its lines.
const label = /\[\^([^\s[\]%]{1,200})\]/y;
function labelAt(text: string, at: number) {
  label.lastIndex = at;
  return label.exec(text)?.[1];
}
interface Notes { footnotes?: Set<string> }
export const footnoteKey = (name: string) => name.normalize('NFC').toLowerCase();

function footnotes(md: Parser) {
  // Before 'reference', which reads [^1]: as the address of a link and drops its text.
  md.block.ruler.before('reference', 'footnote', (state, start, end, silent) => {
    if (state.sCount[start]! - state.blkIndent >= 4) return false;
    const from = state.bMarks[start]! + state.tShift[start]!, max = state.eMarks[start]!;
    const name = state.src.startsWith('[^', from) ? labelAt(state.src, from) : undefined;
    let at = from + (name?.length ?? 0) + 4;
    if (name === undefined || at > max || state.src[at - 1] !== ':') return false;
    if (silent) return true;
    ((state.env as Notes).footnotes ??= new Set()).add(footnoteKey(name));
    const open = state.push('footnote_open', '', 1);
    open.map = [start, end];
    open.meta = { footnote: footnoteKey(name) };
    while (at < max && (state.src[at] === ' ' || state.src[at] === '\t')) at++;
    const { tShift, sCount, blkIndent, listIndent, parentType, tight } = state;
    const begin = state.bMarks[start]!, shift = tShift[start]!, count = sCount[start]!;
    // More paragraphs belong to it if they are indented.
    state.listIndent = blkIndent;
    state.blkIndent = count + 4;
    state.bMarks[start] = at;
    tShift[start] = 0;
    sCount[start] = state.blkIndent;
    state.parentType = 'list';
    if (at < max) state.md.block.tokenize(state, start, end);
    else {
      // The text can start on the next line.
      state.line = start + 1;
      const next = state.skipEmptyLines(start + 1);
      if (next < end && sCount[next]! >= state.blkIndent) state.md.block.tokenize(state, next, end);
    }
    state.bMarks[start] = begin;
    tShift[start] = shift;
    sCount[start] = count;
    Object.assign(state, { blkIndent, listIndent, parentType, tight });
    open.map[1] = state.line;
    state.push('footnote_close', '', -1);
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

  // Without a footnote of that name, [^1] is text.
  md.inline.ruler.before('link', 'footnote_ref', (state, silent) => {
    if (!state.src.startsWith('[^', state.pos)) return false;
    const name = labelAt(state.src, state.pos);
    if (name === undefined || !(state.env as Notes).footnotes?.has(footnoteKey(name))) return false;
    if (!silent) state.push('footnote_ref', '', 0).meta = { footnote: footnoteKey(name) };
    state.pos += name.length + 3;
    return true;
  });
}

export const footnoteOf = (token: { meta: unknown }) => (token.meta as { footnote?: string } | null)?.footnote;

// Web and mail addresses without any marks. The last part of a host is ASCII, so in "example.com에서" the particle is
// not part of it. A host with a name or password before it is no address.
const part = '[\\w\\u00a1-\\uffff-]+\\.';
const addresses = new RegExp(`(?<![a-z\\d])(?:https?:\\/\\/(?:${part})*[a-z\\d-]+|www\\.(?:${part})*[a-z\\d-]+\\.[a-z]{2,})(?::\\d{1,5})?` +
  '(?!:?[^\\s/?#]{0,200}@)(?:[/?#][^\\s<>"`]{0,4000})?' +
  '|(?<![\\w.+-]|:\\/\\/[^\\s/]{0,64})(?:mailto:)?[\\w.+-]{1,64}@(?:[a-z\\d-]{1,63}\\.){1,8}[a-z]{2,24}(?![\\w-])', 'gi');
interface Address { start: number; end: number; text: string; href: string }

// The marks around an address are not part of it: (https://example.com/a), **https://example.com/a**.
function trimmed(text: string, highlighted: boolean) {
  const open: string[] = [], pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  let end = 0;
  for (; end < text.length; end++) {
    const c = text[end]!, two = text.slice(end, end + 2);
    if (two === '%%' || two === '**' || two === '~~' || (highlighted && two === '==') || /[」』】》〉’”]/.test(c)) break;
    if ('([{'.includes(c)) open.push(c);
    else if (pairs[c] && open.pop() !== pairs[c]) break;
  }
  while (end && /[?!.,:;*_~'。，、！？]/.test(text[end - 1]!)) end--;
  return text.slice(0, end);
}

const found = new WeakMap<Inline, Address[]>();
function addressesIn(state: Inline) {
  let list = found.get(state);
  if (list) return list;
  found.set(state, list = []);
  const { src, md } = state, mark = src.indexOf('==');
  if (!/:\/\/|www\.|@/i.test(src)) return list;
  addresses.lastIndex = 0;
  for (let match = addresses.exec(src); match; match = addresses.exec(src)) {
    const written = trimmed(match[0], mark >= 0 && mark < match.index);
    const end = match.index + written.length;
    addresses.lastIndex = Math.max(end, match.index + 1);
    const text = md.utils.unescapeAll(written), href = written && linkAddress(md.normalizeLink(text));
    if (href) list.push({ start: match.index, end, text, href });
  }
  return list;
}

function bareAddresses(md: Parser) {
  // Before 'text', which would read the start of an address as an ordinary word.
  md.inline.ruler.before('text', 'address', (state, silent) => {
    // The text of a link is no second link.
    if (silent || state.linkLevel > 0) return false;
    const list = addressesIn(state), { pos, src } = state;
    let low = 0, high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle]!.start < pos) low = middle + 1; else high = middle;
    }
    const next = list[low];
    if (!next || next.end > state.posMax) return false;
    if (next.start > pos) {
      // The words before it, up to anything that another rule can read.
      let at = pos;
      while (at < next.start && !/[\n$%&*+\-:<=>@[\\\]^_`{}~!#]/.test(src[at]!)) at++;
      if (at < next.start) return false;
      state.pending += src.slice(pos, at);
      state.pos = at;
      return true;
    }
    state.push('link_open', 'a', 1).attrs = [['href', next.href]];
    state.push('text', '', 0).content = next.text;
    state.push('link_close', 'a', -1);
    state.pos = next.end;
    return true;
  });
}

export function markRules(md: Parser) {
  highlights(md);
  footnotes(md);
  bareAddresses(md);
  callouts(md);
}

// The kinds of a callout in Baalda. Any other word is a note.
const kinds = {
  tip: ['tip', 'hint', 'important', 'success', 'check', 'done'],
  warning: ['warning', 'caution', 'attention', 'question', 'help', 'faq'],
  danger: ['danger', 'error', 'bug', 'failure', 'fail', 'missing'],
  quote: ['quote', 'cite'],
};
export type Callout = keyof typeof kinds | 'note';

type Token = ReturnType<Parser['parse']>[number];
interface CalloutMeta { callout?: Callout; title?: true }
export const calloutOf = (token: Token) => (token.meta as CalloutMeta | null)?.callout;
export const isTitle = (token: Token) => !!(token.meta as CalloutMeta | null)?.title;

// > [!tip] Title: the first line of a quote makes it a callout. That line becomes a text of its own, the title.
function callouts(md: Parser) {
  md.core.ruler.after('inline', 'callout', state => {
    const tokens: Token[] = [];
    let quote: Token | undefined;
    for (const [i, token] of state.tokens.entries()) {
      if (token.type === 'blockquote_open') quote = token;
      const parts = token.children ?? [], first = parts[0];
      const [mark, word] = quote && state.tokens[i - 2] === quote && first?.type === 'text'
        ? /^\[!([\w-]+)\][+-]?[ \t]*/.exec(first.content) ?? [] : [];
      tokens.push(token);
      if (!mark || !word) continue;
      const name = word.toLowerCase();
      quote!.meta = { callout: (Object.keys(kinds) as (keyof typeof kinds)[]).find(kind => kinds[kind].includes(name)) ?? 'note' };
      first!.content = first!.content.slice(mark.length);
      // A style or a comment that goes on below the first line is not cut in two.
      let depth = 0;
      const end = parts.findIndex(part => !(depth += part.nesting + (part.type === 'comment_open' ? 1 : part.type === 'comment_close' ? -1 : 0)) &&
        (part.type === 'softbreak' || part.type === 'hardbreak'));
      const head = end < 0 ? parts : parts.slice(0, end);
      if (head.every(part => part === first && !part.content)) {
        first!.content = name[0]!.toUpperCase() + name.slice(1);
        head.splice(0, head.length, first!);
      }
      token.meta = { title: true };
      token.children = head;
      if (end < 0) continue;
      const rest = new state.Token('inline', '', 0);
      Object.assign(rest, { level: token.level, block: true, map: token.map && [token.map[0] + 1, token.map[1]], children: parts.slice(end + 1) });
      tokens.push(rest);
    }
    state.tokens = tokens;
  });
}
