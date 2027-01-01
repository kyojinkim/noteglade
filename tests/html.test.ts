import { bookmark, compile, preview, resume } from '../src/viewers/blocks';
import { embedded } from '../src/reader/assets';
import type { Entry } from '../src/server/catalog';

const entry = (path: string): Entry => ({ kind: 'note', id: path, path, name: path });
const note = (text: string, entries: Entry[] = []) => compile(text, 'Note.md', entries);
const flags = { bold: 'b', italic: 'i', strike: 's', mark: 'm', sup: 'sup', sub: 'sub', underline: 'u', code: 'c' } as const;
// Each block in one line: its kind or marker, then its text with the styles.
// The code of an HTML box has tests of its own, below.
const shown = (text: string, entries?: Entry[]) => {
  const { blocks, web, links } = note(text, entries);
  const line = (runs: NonNullable<(typeof blocks)[number]['runs']>) => runs.map(run => {
    const styled = Object.entries(flags).reduce((text, [flag, name]) => run[flag as keyof typeof flags] ? `${name}(${text})` : text, run.text);
    return run.web !== undefined ? `<${styled} ${web![run.web]}>` : run.link !== undefined ? `<${styled} ${links[run.link]!.path}>` : styled;
  }).join('');
  return blocks.filter(block => block.kind !== 'html').map(block => {
    const head = [block.heading && 'h' + block.heading, block.quote && '>', block.marker, block.checked === undefined ? '' : block.checked ? '[x]' : '[ ]'].filter(Boolean).join(' ');
    const body = block.rows ? block.rows.map(row => row.map(line).join(' | ')).join(' / ') : block.runs ? line(block.runs) : `${block.kind}:${block.text ?? ''}`;
    return head ? head + ' ' + body : body;
  });
};

describe.each([['a block', (html: string) => html], ['a code block', (html: string) => '```html\n' + html + '\n```']])('HTML in %s', (_, wrap) => {
  test.each<[string, string[]]>([
    ['<h2>Plan <em>A</em></h2>\n<p>One\n  two<br>three</p>', ['h2 Plan i(A)', 'One two\nthree']],
    ['<div><b>a</b> <i>b</i> <u>c</u> <del>d</del> <mark>e</mark> <kbd>f</kbd> x<sup>2</sup> y<sub>1</sub></div>', ['b(a) i(b) u(c) s(d) m(e) c(f) xsup(2) ysub(1)']],
    ['<ul><li>a<ul><li>b</li></ul></li><li><input type="checkbox" checked> c</li><li><label><input type=checkbox>d</label></ul>', ['• a', '• b', '• [x] c', '• [ ] d']],
    ['<ol start="3"><li><p>a</p><p>b</p></li><li>c</li></ol>', ['3. a', 'b', '4. c']],
    ['<table><caption>T</caption><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1<br>2</td><td><ul><li>x</li><li>y</li></ul></td></tr></table>', ['T', 'A | B / 1\n2 | • x\n• y']],
    ['<blockquote><p>a</p></blockquote>\n<hr>\n<pre><code class="language-js">a &lt; b\n  c</code></pre>', ['> a', 'rule:', 'code:a < b\n  c']],
    ['<details><summary>More</summary>text</details>', ['b(More)', 'text']],
    ['<dl><dt>a</dt><dd>b</dd></dl>', ['b(a)', 'b']],
    ['<p>a</p><script>alert(1)</script><style>p{}</style><!-- c --><template>t</template><title>x</title>', ['a']],
    ['<div onclick="x()" style="position:fixed"><form action="https://example.com"><button>Go</button></form></div>', ['Go']],
    ['<p><a href="https://example.com/a">Site <b>x</b></a> and <a href="B.md">B</a> <a href="javascript:alert(1)">no</a></p>',
      ['<Site  https://example.com/a><b(x) https://example.com/a> and <B B.md> no']],
    ['<div><a href="https://example.com/a"><p>a</p><p>b</p></a></div>', ['<a https://example.com/a>', '<b https://example.com/a>']],
    ['<iframe src="https://example.com/v"></iframe>', ['<https://example.com/v https://example.com/v>']],
    ['<div><svg viewBox="0 0 1 1"><path d="M0"/></svg></div>', ['code:<svg viewBox="0 0 1 1"><path d="M0"/></svg>']],
    ['<div>List<String> and <your-key>x</your-key> <?php echo 1 ?></div>', ['List<String> and <your-key>x</your-key> <?php echo 1 ?>']],
    ['<!doctype html><html><head><title>T</title></head><body><p>a</p></body></html>', ['a']],
    ['<div>a **b** &amp; https://example.com</div>', ['a **b** & https://example.com']],
  ])('%s', (html, expected) => expect(shown(wrap(html))).toEqual(expected));
});

test.each<[string, string[]]>([
  ['H<sub>2</sub>O and <kbd>Ctrl</kbd><br>x <!-- hidden --> y', ['Hsub(2)O and c(Ctrl)\nx  y']],
  ['<b>a **b** c</b> d', ['b(a b c) d']],
  ['a <a href="https://example.com/a">https://example.com/b</a> https://example.com/c', ['a <https://example.com/b https://example.com/a> <https://example.com/c https://example.com/c>']],
  ['<a name="x"></a>b [c](https://example.com/a)', ['b <c https://example.com/a>']],
  ['a <a href="https://example.com/a">b [c](https://example.com/c) d</a> e', ['a <b  https://example.com/a><c https://example.com/c> d e']],
  ['Map<String> of <your-key> and a < b > c', ['Map<String> of <your-key> and a < b > c']],
  ['<your-key>\n**b**', ['<your-key>\nb(b)']],
  ['a <script>alert(1)</script> b', ['a  b']],
  ['a <span style="color:red">b</span> <font>c</font>', ['a b c']],
  ['| a | b |\n|-|-|\n| 1<br>2 | <b>x</b> |', ['a | b / 1\n2 | b(x)']],
  ['`<b>` and ```<br>```', ['c(<b>) and c(<br>)']],
  ['a <!-- not closed', ['a <!-- not closed']],
  ['a <video controls><source src="clip.mp4">no</video> b', ['a <clip.mp4 clip.mp4> b']],
  ['# <img src="https://example.com/x.png" alt="L"> T', ['caption:Image unavailable · L', 'h1 T']],
  ['<details>\n<summary>More</summary>\n\n**b**\n\n</details>', ['b(More)', 'b(b)']],
  ['- a\n\n  <p>b</p>\n- <p>c</p>', ['• a', 'b', '• c']],
  ['> <p>a</p>', ['> a']],
  ['<tr><td>a</td><td>b</td></tr>', ['a | b']],
])('with Markdown: %s', (text, expected) => expect(shown(text)).toEqual(expected));

test('images and links lead where those of Markdown do, and images are saved with the note', () => {
  const text = '<p align="center"><img src="a b.png" alt="A" width="20"></p>\n\nx <img src=\'c.png\'>\n\n```html\n<img src="d.png">\n```';
  expect(note(text).images.map(image => image.path)).toEqual(['a b.png', 'c.png', 'd.png']);
  expect(note(text).blocks[0]).toMatchObject({ kind: 'image', text: 'A' });
  expect([...embedded('Note.md', text).paths]).toEqual(['a b.png', 'c.png', 'd.png']);
  expect(embedded('Note.md', '<img src="https://example.com/a.png">').partial).toBe(true);
  expect(note('<p><a href="B.md">B</a></p>', [entry('B.md')]).blocks[0]).toMatchObject({ kind: 'link', text: 'B' });
  expect(note('<a href="https://example.com"><img src="a.png"></a>').blocks[0]).toMatchObject({ kind: 'image', web: 0 });
});

test('code without anything to show stays code', () => {
  for (const html of ['<script>a()</script>', '<style>p{}</style>', '<div class="x"></div>', '<!-- a -->']) {
    expect(note('```html\n' + html + '\n```').blocks).toMatchObject([{ kind: 'code', text: html, lang: 'html' }]);
    expect(note(html).blocks).toEqual([]);
  }
  expect(note('```html title=a\n<b>x</b>\n```').blocks).toMatchObject([{ kind: 'html', lang: 'html' }, { kind: 'text' }]);
  expect(note('```html5\n<b>x</b>\n```').blocks).toMatchObject([{ kind: 'code' }]);
});

test('a code block of HTML keeps its code beside what is drawn from it', () => {
  const html = '<style>p{}</style>\n<h2>A</h2>\n<table><tr><td>1</td></tr></table>\n<pre><code class="language-html">&lt;b></code></pre>\n<img src="x.png">';
  const { blocks } = note('a\n\n```HTML\n' + html + '\n```\n\nb');
  expect(blocks.map(({ kind, box }) => [kind, box])).toEqual([['text', undefined], ['html', 1], ['text', 1], ['table', 1], ['code', 1], ['image', 1], ['text', undefined]]);
  expect(blocks[1]).toMatchObject({ text: html, lang: 'HTML' });
  // HTML between the text has no code to show, and the source view has the whole note.
  for (const text of ['<h2>A</h2>\n\nb', 'a <b>b</b>']) expect(note(text).blocks.some(block => block.box !== undefined)).toBe(false);
  // Two boxes do not run together.
  expect(note('```html\na\n```\n```html\nb\n```').blocks.map(block => block.box)).toEqual([0, 0, 2, 2]);
  // Nothing is drawn, so the code stays.
  expect(note('```html\n<p>&nbsp;</p>\n```\n\nb').blocks).toMatchObject([{ kind: 'code', box: undefined, text: '<p>&nbsp;</p>' }, { kind: 'text' }]);
});

test('an HTML box in a list or a quote has the place, and its content counts from the box', () => {
  const html = '```html\n<ul><li>x</li></ul><blockquote>y</blockquote>\n```';
  const inside = (text: string) => note(text).blocks.map(({ kind, box, depth, quote, callout, marker }) => ({ kind, box, depth, quote, callout, marker }));
  const drawn = (box: number) => [{ kind: 'text', box, depth: 1, marker: '•' }, { kind: 'text', box, quote: true }];
  expect(inside('1. a\n   - ' + html.replaceAll('\n', '\n     ') + '\n2. c')).toEqual([{ kind: 'text', depth: 1, marker: '1.' }, { kind: 'text', depth: 2, marker: '•' },
    { kind: 'html', box: 2, depth: 2 }, ...drawn(2), { kind: 'text', depth: 1, marker: '2.' }]);
  expect(inside('> [!tip] T\n> ' + html.replaceAll('\n', '\n> ') + '\n> c')).toEqual([{ kind: 'text', quote: true, callout: 'tip' },
    { kind: 'html', box: 1, quote: true, callout: 'tip' }, ...drawn(1), { kind: 'text', quote: true, callout: 'tip' }]);
  // A task after the box is still a task.
  expect(note('- ' + html.replaceAll('\n', '\n  ') + '\n- [x] c').blocks.at(-1)).toMatchObject({ checked: true });
});

test('a place in the note stays the same', () => {
  const text = '# T\n\n<div>\n<p>a</p>\n<p>b</p>\n<table>\n<tr><td>1</td></tr>\n<tr><td>2</td></tr>\n</table>\n</div>\n\nafter\n\n```html\n<p>c</p>\n<p>d</p>\n```\n\nend';
  const compiled = note(text), { lines, rows } = compiled.locations!;
  expect(lines).toEqual([0, 3, 4, 5, 11, 13, 14, 15, 18]);
  expect(rows.get(3)).toEqual([6, 7]);
  lines.forEach((_, i) => expect(resume(compiled, text, bookmark(compiled, i)).start).toBe(i));
  expect(resume(compiled, text, bookmark(compiled, 3, 1))).toEqual({ start: 3, startRow: 1 });
  // Text between the rows of a table moves before it, and lines never go back.
  const moved = note('<table>\n<tr><td>1</td></tr>\nlost\n<tr><td>2</td></tr>\n</table>\n\nend').locations!.lines;
  expect([...moved].sort((a, b) => a - b)).toEqual(moved);
});

test.each([
  ['<p>One</p><p>two</p>', 'One two'], ['a <!-- hidden --> b', 'a b'], ['<script>\nhidden()\n</script>\n\nb', 'b'], ['<style>hidden{}</style>\nb', 'b'],
  ['<!-- hidden\n\nhidden', ''], ['use <your-key> here', 'use <your-key> here'], ['a -> b', 'a -> b'], ['> <b>a</b>', 'a'], ['1<br>2 H<sub>2</sub>O', '1 2 H2O'],
  ['<img alt="a > b" src="x.png">c', 'c'], ['<div>\n%%hidden%%\n</div>\n\na %%hidden%%', '%%hidden%% a'], ['<b>x</b> %%hidden%% y', 'x y'],
])('a preview of %s', (text, expected) => expect(preview(text)).toBe(expected));

const total = (text: string) => compile(text, 'Note.md', []).blocks.map(block => (block.text ?? '') + (block.runs ?? []).map(run => run.text).join('')).join('\n');
test('too large, too deep or too many elements: the source is shown', () => {
  const deep = '<div>'.repeat(5000) + 'x', large = '<p>' + 'x'.repeat(100_001) + '</p>';
  const many = Array.from({ length: 3000 }, (_, i) => `<b a=${i}>`).join('') + '<p>x'.repeat(3000);
  for (const html of [deep, large, '<div>' + many]) {
    expect(note(html).blocks).toMatchObject([{ kind: 'code', text: html }]);
    expect(note('```html\n' + html + '\n```').blocks).toMatchObject([{ kind: 'code', text: html }]);
  }
  expect(total('```html\n' + '<ul><li>'.repeat(30) + 'x\n```')).toContain('x');
});

test.each(['<', '<a ', '<a>', '<b>', '<!--', '<!-- ', '</a>', '<a href=x>', '<br>', '<img src=a.png>', '<div>\n\n', '<div>x\n\n', '<p>', '<x>', '<a x="', '<video>', '<script>', '<svg>',
  '<input type=checkbox>', '<a href=x>a</a>', '<table><tr><td>', '<!-->', '<?', '&amp;<', '<b a=1><p>', "<a x='"])('many of %s do not slow the note down', text => {
  for (const start of ['', 'a ', '<div>']) for (const size of start === '<div>' ? [99_000] : [400_000]) {
    const from = performance.now();
    const source = start + text.repeat(size / text.length);
    compile(source, 'Note.md', []);
    preview(source);
    const spent = performance.now() - from;
    if (process.env.SHOW && spent > 700) process.stderr.write(`${JSON.stringify(start + text)} ${Math.round(spent)}\n`);
    expect(spent).toBeLessThan(10_000);
  }
});
