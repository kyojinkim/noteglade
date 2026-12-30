import { compile, preview, source } from '../src/viewers/blocks';
import { embedded } from '../src/reader/assets';
import { parser } from '../src/viewers/links';
import type { Entry } from '../src/server/catalog';

const image: Entry = { kind: 'file', id: 'map', path: 'Map.png', name: 'Map.png' };
const blocks = (text: string) => compile(text, 'Note.md', [image]).blocks;
// A comment as [text], with the name of its author as <name>.
const shown = (text: string) => blocks(text).map(({ kind, runs, text }) => runs ?
  runs.map(run => run.comment ? run.bold ? `<${run.text}>` : `[${run.text}]` : run.text).join('').replaceAll('\u202F', '|') : kind + '=' + text);

describe('comments in a note', () => {
  test.each([
    ['a signed comment and its reply', 'It moves to May. %%Mia Chen: Is it ready?%% %%Claude: Yes.%% Then June.',
      ['It moves to May. [|]<Mia Chen:>[ Is it ready?][|] [|]<Claude:>[ Yes.][|] Then June.']],
    ['one without a name', 'Text %%an aside%% goes on', ['Text [|][an aside][|] goes on']],
    ['an address is no name', '%%https://example.invalid%%', ['[|][https://example.invalid][|]']],
    ['two lines of a paragraph', 'a %%Mia: one\ntwo%% b', ['a [|]<Mia:>[ one][\n][two][|] b']],
    ['text before the author ends the line', '%%Mia:\ntwo%%', ['[|]<Mia:>[\n][two][|]']],
    ['an empty one', 'a %%%% b', ['a  b']],
    ['a mark without a partner', '50%% off', ['50%% off']],
    ['the third mark', '%%a%% 50%% off', ['[|][a][|] 50%% off']],
    ['marks in two paragraphs', 'a %%b\n\nc%% d', ['a %%b', 'c%% d']],
    ['code', '`%%a%%` and %%b `%%` c%%', ['%%a%% and [|][b ][%%][ c][|]']],
    ['the address of a link', '[a](https://example.invalid/%%20) b%%', ['a b%%']],
    ['an escaped mark', String.raw`\%%a%%`, ['%%a%%']],
    ['a heading', '# Plan %%Mia: ok?%%', ['Plan [|]<Mia:>[ ok?][|]']],
    ['an image', 'a %%![b](Map.png)%% c', ['a', 'image=b', 'c']],
  ])('%s', (_, text, expected) => expect(shown(text)).toEqual(expected));

  test('a comment keeps the style and the links of its text', () => {
    expect(blocks('%%Mia: **see** [[Map.png]]%%')[0]!.runs).toEqual([
      { text: '\u202F', comment: true }, { text: 'Mia:', bold: true, comment: true }, { text: ' ', comment: true },
      { text: 'see', bold: true, comment: true }, { text: ' ', comment: true }, { text: 'Map.png', link: 0, comment: true },
      { text: '\u202F', comment: true },
    ]);
  });

  test('a table keeps its comments in their cells', () => {
    const [table] = blocks('a|b\n-|-\n1 %%Mia: x%%|2');
    expect(table!.rows![1]!.map(cell => cell.map(run => !!run.comment))).toEqual([[false, true, true, true, true], [false]]);
  });

  test.each([
    ['ends the paragraph before it', 'a\n%%\nMia: **one**\n\ntwo\n%%\nb', ['a', '<Mia:>[ **one**\n\ntwo]', 'b']],
    ['goes on to the end without a second mark', 'a\n\n%%\nhidden\n# b', ['a', '[hidden\n# b]']],
    ['can be empty', 'a\n%%\n\n%%\nb', ['a', 'b']],
    ['can follow a list', '- a\n%%\nb\n%%\n- c', ['a', '[b]', 'c']],
    ['can stand in a list', '- a\n  %%\n  b\n  %%\n- c', ['a', '[b]', 'c']],
    ['is not in code', '```\n%%\na\n%%\n```', ['code=%%\na\n%%']],
    ['in a quote is part of the paragraph', '> a\n> %%\n> b\n> %%\n> c', ['a\n[\n][|][b][\n][|]\nc']],
  ])('a block %s', (_, text, expected) => expect(shown(text)).toEqual(expected));

  test('a long block is drawn in parts that keep their lines', () => {
    const note = compile('a\n%%\n\n' + 'word '.repeat(300).concat('\n').repeat(4) + '%%\nb', 'Note.md', []);
    expect(note.blocks.length).toBeGreaterThan(3);
    expect(note.locations!.lines).toEqual([0, 3, 5, 8]);
  });

  test('many marks do not slow the note down', () => {
    const start = performance.now();
    compile('%%a'.repeat(60000), 'Note.md', []);
    compile('`%%'.repeat(60000), 'Note.md', []);
    compile('%%\n'.repeat(60000), 'Note.md', []);
    preview('`%%'.repeat(60000));
    expect(performance.now() - start).toBeLessThan(5000);
  });

  test('a preview reads only the paragraphs that it shows', () => {
    const inline = jest.spyOn(parser.inline, 'parse');
    expect(preview('a %%b%% c\n\n' + 'word '.repeat(1000) + '\n\n' + '[%%d%%\n\n'.repeat(20_000)).slice(0, 8)).toBe('a c word');
    expect(inline).toHaveBeenCalledTimes(2);
    inline.mockRestore();
  });

  test('the name of an author keeps its link', () => {
    const other: Entry = { kind: 'note', id: 'other', path: 'Other.md', name: 'Other.md' };
    expect(compile('%%[Mia:](Other.md) cool%%', 'Note.md', [other]).blocks[0]!.runs).toContainEqual(
      { text: 'Mia:', bold: true, comment: true, link: 0 });
    const [paragraph] = compile('%%[Mia](Other.md): cool: yes%%', 'Note.md', [other]).blocks;
    expect(paragraph!.runs!.slice(1, 4)).toEqual([{ text: 'Mia', bold: true, comment: true, link: 0 },
      { text: ':', bold: true, comment: true }, { text: ' cool: yes', comment: true }]);
  });

  test('the name after an image takes nothing from the text after the comment', () => {
    const runs = compile('![](Map.png)%% Mia:%%😀', 'Note.md', []).blocks.flatMap(block => block.runs ?? []);
    expect(runs.filter(run => run.bold).map(run => run.text)).toEqual(['Mia:']);
    expect(runs.at(-1)).toEqual({ text: '😀' });
  });

  test('a long text never ends or starts with half an emoji', () => {
    const text = 'x'.repeat(3994) + '😀';
    for (const note of ['%%\nMia: ' + text + '\n%%', '```\n' + 'x'.repeat(1999) + '😀' + text + '\n```']) {
      const parts = blocks(note).map(block => block.text ?? block.runs!.map(run => run.text).join(''));
      expect(parts.join('')).toContain('😀');
      for (const part of parts) expect(part).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
    expect(preview('x'.repeat(239) + '😀 more')).toBe('x'.repeat(239));
  });

  test('the original text shows them as they are, and an image in one is saved with the note', () => {
    expect(source('a %%b%%').blocks[0]!.text).toBe('a %%b%%');
    expect([...embedded('Note.md', '%%![](Map.png)%%', [image]).paths]).toEqual(['Map.png']);
  });
});

test.each([
  ['a %%Mia: b%% c', 'a c'], ['a\n%%\nb\n%%\nc', 'a c'], ['a\n%%\nb', 'a'], ['50%% off\n\n50%% off', '50%% off 50%% off'],
  ['`%%a%%` b', '%%a%% b'], ['```\n%%\na\n```\nb', '%% a b'], ['%%' + 'long '.repeat(500) + '%% text', 'text'],
  ['a %%Mia: ' + 'x'.repeat(100_000) + '%% c', 'a c'], ['`%%Mia: x%% ' + 'z'.repeat(100_000) + '`', '%%Mia: x%% ' + 'z'.repeat(229)],
  ['~~~\n%%abc%%\n~~~\nafter', '%%abc%% after'], ['50%% off\n> 30%% off', '50%% off 30%% off'],
  ['a\r\n%%\r\nb\r\n%%\r\nc', 'a c'], ['%% a `%%` b %% c', 'c'],
  ['- 50%% off\n- 30%% off', '- 50%% off - 30%% off'], ['# 50%% off\n30%% off', '50%% off 30%% off'], ['> %%a\n> b%% c', 'c'],
  ['| 50%% | a |\n|--|--|\n| 30%% | b %%c%% |', '| 50%% | a | |--|--| | 30%% | b |'],
  ['```matlab\n%% One\n\nx = 1\n%% Two\n```', 'matlab %% One x = 1 %% Two'], ['a %%\n> b %%c%%', 'a %% b'],
  ['[r]: /%20\n\n[a](/%20%%) %%b%% \\%%% c', '[r]: /%20 a \\%%% c'], ['---\ntitle: a\n---\n%%b%% c', 'c'],
])('a preview leaves comments out (%#)', (text, expected) => expect(preview(text)).toBe(expected));
