import { compile, preview, source } from '../src/viewers/blocks';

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
