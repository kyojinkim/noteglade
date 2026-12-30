import type MarkdownIt from 'markdown-it';

// Comments that people and AI tools leave in a note, by the rules of Baalda: %%Name: text%% within a paragraph, or a
// block from a line of only %% to the next such line. A block without an end goes on to the end of the note.
const fence = /^\s*%%\s*$/;
const signed = /^([^:%\n]{1,60}):(?=\s|$)/;

export function commentRules(md: InstanceType<typeof MarkdownIt>) {
  md.block.ruler.before('hr', 'comment_block', (state, start, end, silent) => {
    // The whole line, because %% inside a quote is not a block.
    const text = (line: number) => state.src.slice(line ? state.eMarks[line - 1]! + 1 : 0, state.eMarks[line]);
    if (!fence.test(text(start))) return false;
    if (silent) return true;
    let last = start + 1;
    while (last < end && !fence.test(text(last))) last++;
    const token = state.push('comment_block', '', 0);
    token.map = [start, Math.min(last + 1, end)];
    token.content = state.src.slice(state.eMarks[start]! + 1, state.eMarks[last - 1]);
    state.line = token.map[1];
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

  // Code and the address of a link keep their %%, because their own rules read them whole.
  md.inline.ruler.after('backticks', 'comment', (state, silent) => {
    if (state.pos + 2 > state.posMax || !state.src.startsWith('%%', state.pos)) return false;
    if (!silent) {
      const mark = state.push('comment_mark', '', 0);
      mark.content = '%%';
      mark.meta = { at: state.pos };
    }
    state.pos += 2;
    return true;
  });
  // The first mark goes with the second, and so on. One that is left over, as in "50%% off", is text.
  md.inline.ruler2.before('fragments_join', 'comment', state => {
    const marks = state.tokens.filter(token => token.type === 'comment_mark');
    marks.forEach((mark, i) => {
      mark.type = i % 2 ? 'comment_close' : i + 1 < marks.length ? 'comment_open' : 'text';
    });
    return true;
  });
}

// The name of the author at the start of a comment, with its colon.
export function signature(text: string) {
  const found = signed.exec(text);
  return found?.[1]!.trim() ? found[0] : '';
}

// The start of the text without its comments, for a preview: at least `length` characters, or all of it. The parser
// finds them, so a preview and its note always agree. It reads single paragraphs only as far as they are needed.
export function withoutComments(md: InstanceType<typeof MarkdownIt>, content: string, length: number) {
  if (!content.includes('%%')) return content;
  const text = content.replace(/\r\n?/g, '\n'), starts = [0];
  for (const { index } of text.matchAll(/\n/g)) starts.push(index + 1);
  const at = (line: number) => starts[line] ?? text.length;
  let shown = '', from = 0;
  const leave = (start: number, end: number) => {
    shown += text.slice(from, start);
    from = Math.max(from, end);
  };
  // Where each % of the current block is. The parser drops what stands before a line, such as > or -, but never a %.
  let percents: number[] = [], passed = 0;
  const tokens: ReturnType<typeof md.parse> = [], env = {};
  md.block.parse(text.replaceAll('\0', '\uFFFD'), md, env, tokens);
  for (const token of tokens) {
    const top = token.map ? at(token.map[0]) : 0;
    if (shown.length + top - from >= length) return shown + text.slice(from, top);
    if (token.type === 'comment_block') leave(at(token.map![0]), at(token.map![1]));
    // The cells of a table say nothing of their place, but their row does.
    if (token.map && (token.type === 'inline' || token.type === 'tr_open')) {
      const start = at(token.map[0]);
      percents = Array.from(text.slice(start, at(token.map[1])).matchAll(/%/g), found => start + found.index);
      passed = 0;
    }
    if (token.type !== 'inline') continue;
    const own = new Map(Array.from(token.content.matchAll(/%/g), (found, i) => [found.index, passed + i]));
    let open = 0;
    const parts: typeof tokens = [];
    md.inline.parse(token.content, md, env, parts);
    for (const { type, meta } of parts) {
      if (type !== 'comment_open' && type !== 'comment_close') continue;
      const place = percents[own.get(meta!.at as number)!]!;
      if (type === 'comment_open') open = place;
      else leave(open, place + 2);
    }
    passed += own.size;
  }
  return shown + text.slice(from);
}
