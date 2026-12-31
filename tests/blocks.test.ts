import { compile, preview, source } from '../src/viewers/blocks';
import { parser } from '../src/viewers/links';
import type { Entry } from '../src/server/catalog';

describe('deep lists and quotes', () => {
  const list = (depth: number) => Array.from({ length: depth }, (_, i) => '  '.repeat(i) + '- Level ' + (i + 1) + '.').join('\n');
  const blocks = (note: string) => compile(note, 'Note.md', []).blocks;
  const shown = (note: string) => blocks(note).flatMap(block => block.runs ?? []).map(run => run.text).join('\n');

  test.each([11, 12, 13, 24, 25, 80])('no text of a list with %i levels is lost', depth => {
    const text = shown(list(depth));
    for (let i = 1; i <= depth; i++) expect(text).toContain(`Level ${i}.`);
    expect(Math.max(...blocks(list(depth)).map(block => block.depth ?? 0))).toBeLessThanOrEqual(12);
  });

  test.each([23, 24, 47, 48, 49, 5000])('no text of %i quotes in each other is lost', depth => {
    const note = '>'.repeat(depth) + ' Last.';
    expect(shown('Before\n\n' + note)).toContain('Last.');
    expect(preview('%%\nMia: a\n%%\n' + note.slice(-60))).toContain('Last.');
  });
});

// The accent and the Korean letters are separate characters here, followed by joined ones of Hindi, Thai and Japanese.
test.each(['👨‍👩‍👧', '🇰🇷', '👍🏽', '1️⃣', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', 'e\u0301', '\u1112\u1161\u11AB', '\u0915\u094D\u0937', '\u0E17\u0E33', '\uFF76\uFF9E'])('a long text is not cut inside %s', character => {
  // One block takes two pieces of 2000.
  for (let before = 3980; before <= 4000; before++) {
    const text = 'x'.repeat(before) + character.repeat(3) + 'y'.repeat(2500);
    const cuts = source(text).blocks.map(block => block.text!);
    const parts = compile('%%\n' + text + '\n%%', 'Note.md', []).blocks.map(block => block.runs!.map(run => run.text).join(''));
    for (const pieces of [cuts, parts]) {
      expect(pieces.length).toBeGreaterThan(1);
      expect(pieces.join('')).toBe(text);
      for (const piece of pieces) expect(piece.replaceAll(character, '').replace(/[xy]/g, '')).toBe('');
    }
  }
  for (let before = 220; before <= 240; before++) {
    expect(preview('x'.repeat(before) + character.repeat(9)).replaceAll(character, '')).toBe('x'.repeat(before));
  }
});

test('a character that never ends is cut all the same', () => {
  const text = 'e' + '\u0301'.repeat(9000) + '\n\n' + '🇰🇷'.repeat(3000);
  expect(source(text).blocks.map(block => block.text!).join('')).toBe(text);
});

describe('brackets', () => {
  const map: Entry = { kind: 'note', id: 'map', path: 'Map.md', name: 'Map.md' };
  const shown = (note: string) => compile(note, 'Note.md', [map]).blocks[0]!.runs!.map(run => [run.text, run.link !== undefined]);

  test('a [[link]] can be as long as in Baalda', () => {
    const long = 'x'.repeat(995);
    expect(shown(`[[Map|${long}y]]`)).toEqual([[long + 'y', true]]);
    expect(shown(`[[Map|${long}yz]]`)).toEqual([[`[[Map|${long}yz]]`, false]]);
  });

  test('a [ without an end is text, and links before it stay links', () => {
    expect(shown('[[Map]] [[a ![b [c')).toEqual([['Map', true], [' [[a ![b [c', false]]);
    expect(shown('[[a\n[[Map]] [[b')).toEqual([['[[a', false], ['\n', false], ['Map', true], [' [[b', false]]);
  });

  test('many of them do not slow the note down', () => {
    const label = jest.spyOn(parser.helpers, 'parseLinkLabel');
    const many = '['.repeat(100_000) + '!['.repeat(100_000);
    expect(preview(`a %%${many}%% b`)).toBe('a b');
    expect(compile(many, 'Note.md', []).blocks.map(block => block.runs!.map(run => run.text).join('')).join('')).toBe(many);
    expect(label).not.toHaveBeenCalled();
    label.mockRestore();
  });
});

describe('diagrams', () => {
  const blocks = (note: string) => compile(note, 'Note.md', []).blocks;
  const fence = (info: string, text = 'graph TD\n  A --> B') => '```' + info + '\n' + text + '\n```';

  test.each(['mermaid', 'Mermaid', 'mmd', ' mermaid', 'mermaid {theme:dark}', 'mermaid title=Plan'])('```%s is a diagram', info => {
    expect(blocks(fence(info))).toMatchObject([{ kind: 'code', text: 'graph TD\n  A --> B', diagram: true }]);
  });

  test.each(['', 'ts', 'mermaidjs', 'text mermaid'])('```%s stays code', info => {
    expect(blocks(fence(info))).toMatchObject([{ kind: 'code', text: 'graph TD\n  A --> B', diagram: undefined }]);
  });

  test('code without a language, an empty diagram and a very large one stay code', () => {
    for (const note of ['    mermaid\n    graph TD', fence('mermaid', ''), fence('mermaid', 'graph TD\n' + '%'.repeat(20_000))]) {
      expect(blocks(note)[0]!.kind).toBe('code');
      expect(blocks(note)[0]!.diagram).toBeUndefined();
    }
  });

  test('a diagram in a list keeps the number and the level of its item', () => {
    expect(blocks('3. ```mermaid\n   graph TD\n   ```')).toMatchObject([{ kind: 'code', text: 'graph TD', depth: 1, marker: '3.', diagram: true }]);
  });

  test('the source of the note shows its text', () => {
    expect(source(fence('mermaid')).blocks).toEqual([{ kind: 'source', text: fence('mermaid') }]);
  });
});
