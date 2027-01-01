import { codeRuns, colored } from '../src/viewers/code';
import { compile } from '../src/viewers/blocks';

const parts = (text: string, lang: string) => codeRuns(text, lang)?.filter(run => run.color).map(run => [run.text, run.color]);

test('the parts of code have colors', () => {
  expect(parts('const a = "x<y" // b', 'ts')).toEqual([['const', 'keyword'], ['"x<y"', 'string'], ['// b', 'comment']]);
  expect(parts('+a\n-b', 'diff')).toEqual([['+a', 'added'], ['-b', 'removed']]);
  expect(parts('{"a": 1}', 'json')).toEqual([['"a"', 'attr'], ['1', 'number']]);
});

const sample = 'class A<T> { /* "&\' <b> 한글 👨‍👩‍👧 */ x = `a${1 + 2}b`; }\n# c\n$ ls -la "x"\n<a href="b">&amp;</a>\n+ d\n- e\n';
test.each(['js', 'mjs', 'cjs', 'node', 'jsx', 'ts', 'tsx', 'python', 'py', 'rust', 'rs', 'json', 'jsonc', 'yaml', 'yml', 'sql', 'postgres', 'postgresql', 'mysql', 'sqlite',
  'css', 'html', 'htm', 'xml', 'svg', 'markdown', 'md', 'go', 'golang', 'java', 'cpp', 'c', 'c++', 'h', 'hpp', 'shell', 'bash', 'sh', 'zsh', 'console', 'shellsession',
  'diff', 'kotlin', 'swift'])('%s keeps every letter', lang => {
  const runs = codeRuns(sample, lang);
  expect(runs?.map(run => run.text).join('')).toBe(sample);
  runs!.forEach((run, i) => expect(run.color).not.toBe(i ? runs![i - 1]!.color : null));
});

test.each(['', 'text', 'dataview', 'constructor', '__proto__', 'toString'])('%s has one color', lang => expect(codeRuns(sample, lang)).toBeUndefined());

test('only code that is drawn as code, up to a limit', () => {
  const { blocks } = compile('a\n\n```TS{1,3} title=x\nconst a = 1\n```\n\n```mermaid\nflowchart\n```\n\n    const b', 'Note.md', []);
  expect(blocks.map(block => block.lang)).toEqual([undefined, 'TS', 'mermaid', undefined]);
  expect(blocks.some(block => block.kind === 'code' && block.runs)).toBe(false);
  expect(colored(blocks).map(block => block.kind === 'code' && !!block.runs)).toEqual([false, true, false, false]);
  const code = (length: number) => ({ kind: 'code', lang: 'js', text: 'let a;'.padEnd(length, ' ') } as { kind: string; lang: string; text: string; runs?: unknown });
  expect(colored([code(20_000), code(20_001), code(20_000), code(20_000), code(100)]).map(block => !!block.runs)).toEqual([true, false, true, true, false]);
  // The hidden code of an HTML box takes no colors from the code that shows.
  const html = { kind: 'html', lang: 'html', text: '<b>'.padEnd(20_000, ' ') } as ReturnType<typeof code>;
  expect(colored([html, code(20_000), code(20_000)]).map(block => !!block.runs)).toEqual([true, true, true]);
  expect(colored([html, code(20_000), code(20_000), code(20_000)]).map(block => !!block.runs)).toEqual([false, true, true, true]);
});

test.each(['js', 'ts', 'python', 'rust', 'json', 'yaml', 'sql', 'css', 'html', 'markdown', 'go', 'java', 'cpp', 'bash', 'console', 'diff', 'kotlin', 'swift'])(
  'hostile %s does not slow the note down', lang => {
    for (const text of ['a', 'a'.repeat(199) + ' ', '_'.repeat(199) + '-', '(', '<', '"', "'", '`', '{', '[', '/*', '\\', '_', '*', '=', '<a ', 'a.', 'a ', '\n ', '1', '${', 'a(', 'fn ', '---\n', '#']) {
      const from = performance.now();
      codeRuns(text.repeat(20_000 / text.length), lang);
      const spent = performance.now() - from;
      if (process.env.SHOW && spent > 60) process.stderr.write(`${lang} ${JSON.stringify(text)} ${Math.round(spent)}\n`);
      expect(spent).toBeLessThan(1500);
    }
  });
