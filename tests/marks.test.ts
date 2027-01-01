import { compile, preview, resume, bookmark } from '../src/viewers/blocks';
import { linkAddress, webAddress } from '../src/reader/external';
import type { Entry } from '../src/server/catalog';

const entry = (path: string): Entry => ({ kind: 'note', id: path, path, name: path });
const note = (text: string, entries: Entry[] = []) => compile(text, 'Note.md', entries);
// The text of each block, with [web address], =highlight= and ^footnote^ shown in it.
const shown = (text: string, entries?: Entry[]) => {
  const { blocks, web } = note(text, entries);
  return blocks.map(block => block.runs?.map(run => {
    const text = run.mark ? `=${run.text}=` : run.note ? `^${run.text}^` : run.text;
    return run.web === undefined ? text : `<${text} ${web![run.web]}>`;
  }).join('') ?? block.text);
};

describe('web links', () => {
  test.each([
    ['[Site](https://example.com/a)', '<Site https://example.com/a>'],
    ['a [Site](http://example.com) b', 'a <Site http://example.com/> b'],
    ['<https://example.com/a>', '<https://example.com/a https://example.com/a>'],
    ['[Mail](mailto:a@example.com)', '<Mail mailto:a@example.com>'],
    ['[Call](tel:+82-2-123)', '<Call tel:+82-2-123>'],
    ['[Site](www.example.com)', '<Site https://www.example.com/>'],
    ['[Site](//example.com/a)', '<Site https://example.com/a>'],
    ['[Site](example.com/page)', '<Site https://example.com/page>'],
    ['[Site](https://example.com/한글)', '<Site https://example.com/%ED%95%9C%EA%B8%80>'],
    ['[Site][s]\n\n[s]: https://example.com/a', '<Site https://example.com/a>'],
  ])('%s opens outside the app', (text, expected) => expect(shown(text)).toEqual([expected]));

  test.each(['[a](https://u:p@example.com)', '[a](file:///x)', '[a](obsidian://open)', '[a](#part)', '[a](mailto:x@y.test%0abcc:z)'])(
    '%s gets no address', text => expect(note(text).web).toEqual([]));

  test('a document of the vault comes before a host without https', () => {
    expect(note('[a](example.com/page)', [entry('example.com/page')]).links).toEqual([{ path: 'example.com/page', id: 'note:example.com/page' }]);
    expect(note('[a](www.plan.md) [b](me@home.md)', [entry('www.plan.md'), entry('me@home.md')])).toMatchObject({ web: [], links: [{ id: 'note:www.plan.md' }, { id: 'note:me@home.md' }] });
    for (const text of ['[a](John.Smith/plan.md) x', '[icon](icon@2x.png) x', 'logo@2x.png', '[a](me@home.md) x']) expect(note(text).web).toEqual([]);
  });

  test('they leave the links to documents as they are', () => {
    const { links, web, blocks } = note('[a](https://example.com) [b](B.md) [c](https://example.com)', [entry('B.md')]);
    expect([links.length, web]).toEqual([1, ['https://example.com/']]);
    expect(blocks[0]!.runs!.filter(run => run.text.trim()).map(run => [run.link, run.web])).toEqual([[undefined, 0], [0, undefined], [undefined, 0]]);
  });

  test('an image inside one opens it', () => {
    expect(note('[![x](a.png)](https://example.com)').blocks[0]).toMatchObject({ kind: 'image', web: 0 });
    expect(shown('[![Badge](https://example.com/b.svg)](https://example.com/a)')).toEqual(['<Badge https://example.com/a>']);
  });

  test('a file named inside one is part of its text', () => {
    expect(shown('[a ![[B.pdf]] c](https://example.com/a)')).toEqual(['<a  https://example.com/a><B.pdf https://example.com/a>< c https://example.com/a>']);
  });

  test('what opens is what the reader is asked about', () => {
    expect(webAddress('HTTPS://Example.com')).toBe('https://example.com/');
    expect(webAddress('https://example.com/\u202eexe')).toBeUndefined();
    // An empty name is dropped, so the reader sees the host that opens.
    expect(note('[a](https://@example.com)').web).toEqual(['https://example.com/']);
    expect(webAddress('https:///example.com')).toBeUndefined();
    expect(linkAddress('Notes/plan@home.md/x')).toBeUndefined();
    expect(webAddress('https://example.com/' + 'x'.repeat(4096))).toBeUndefined();
  });

  test('a file that has another name now does not become a website', () => {
    const folder: Entry = { ...entry('Work/Acme.co'), kind: 'folder' }, from = (text: string, entries: Entry[]) => compile(text, 'Work/Note.md', entries).web;
    // No site ends in .smith, so this is a folder. Without a type at its end it can still be a site, as in Baalda.
    for (const type of ['docx', 'csv', 'txt', 'json', 'zip', 'mp4', 'canvas', 'DOCX']) expect(note(`[a](John.Smith/report.${type}) x`).web).toEqual([]);
    expect(note('[a](John.Smith/page) x').web).toEqual(['https://john.smith/page']);
    // Nor does one end in a type of a file. Only the name before a type makes a file.
    for (const folder of ['Team.sh', 'Tools.py', 'Deploy.go', 'Notes.md']) expect(note(`[a](${folder}/report.docx) x`).web).toEqual([]);
    expect(note('[a](tools.py/page) [b](john.smith/.json)').web).toEqual(['https://tools.py/page', 'https://john.smith/.json']);
    // The end can be one of a site. The folders of the vault decide.
    for (const link of ['Acme.co/report.docx', 'Acme.co/a/report.csv#part']) {
      expect(from(`[a](${link}) x`, [])).toEqual(['https://acme.co/' + link.slice(8)]);
      expect(from(`[a](${link}) x`, [folder, entry('Work/Acme.co/a/b/Other.md')])).toEqual([]);
      expect(from(`[a](${link}) x`, [entry('Acme.co/Other.md')])).toHaveLength(1);
    }
    expect(from('[a](Acme.co/pricing) [b](https://acme.co/report.docx)', [folder])).toEqual(['https://acme.co/pricing', 'https://acme.co/report.docx']);
    expect(note('[a](example.com/robots.txt) x').web).toEqual(['https://example.com/robots.txt']);
    // The end of a page is no type of a file, no path of a vault has a port or an empty name, and the vault has no folder org.
    for (const link of ['acme.co/v2.0', 'acme.co/next.js', 'acme.co:8080/a.zip', 'acme.co/org/data.json']) {
      expect(from(`[a](${link}) x`, [{ ...folder, path: 'Work/acme.co' }])).toEqual(['https://' + link]);
    }
    for (const link of ['nas.local:8080/backup.zip', '3d.agency:8080/a.zip', 'acme.agency/f//a.zip']) expect(note(`[a](${link}) x`).web).toEqual(['https://' + link]);
  });

  test('a saved note keeps a link to a document whose path looks like an address', () => {
    const text = '[Plan](example.com/page) [Site](example.com/other)', plan = { ...entry('example.com/page'), id: 'plan' };
    const { wiki } = note(text, [plan]);
    // The document moved, or the list of saved documents does not hold it.
    for (const [now, id] of [[[{ ...plan, path: 'Moved.md' }], 'note:plan'], [[], 'note:plan']] as const) {
      const { blocks, links, web } = compile(text, 'Note.md', now, { assets: [], wiki });
      expect(web).toEqual(['https://example.com/other']);
      expect(blocks[0]!.runs!.map(run => [run.text, run.web])).toEqual([['Plan', undefined], [' ', undefined], ['Site', 0]]);
      expect(links.map(link => link.id)).toEqual([id]);
    }
  });

  test('a saved note keeps a link to a file of a folder that the saved list lacks', () => {
    const text = '[Old](Acme.co/Old.docx) [Site](acme.com/a.zip)', { wiki, web } = note(text, [entry('Acme.co/New.md')]);
    expect(web).toEqual(['https://acme.com/a.zip']);
    const saved = compile(text, 'Note.md', [], { assets: [], wiki, offline: true });
    expect([saved.web, saved.links]).toEqual([web, [{ path: 'Acme.co/Old.docx' }]]);
  });
});

describe('addresses without marks', () => {
  const site = '<https://example.com/a https://example.com/a>';
  test.each([
    ['see https://example.com/a.', `see ${site}.`], ['(https://example.com/a)를', `(${site})를`],
    ['**https://example.com/a**를', `${site}를`], ['「https://example.com/a」에서', `「${site}」에서`],
    ['https://example.com에서 봅니다', '<https://example.com https://example.com/>에서 봅니다'],
    ['주소:https://example.com/a, 끝', `주소:${site}, 끝`], ['==https://example.com/a==', '<=https://example.com/a= https://example.com/a>'],
    ['https://example.com/a_b_c/_d_/e?x==&y=z', '<https://example.com/a_b_c/_d_/e?x==&y=z https://example.com/a_b_c/_d_/e?x==&y=z>'],
    ['https://ko.wikipedia.org/wiki/한국_(국가)', '<https://ko.wikipedia.org/wiki/한국_(국가) https://ko.wikipedia.org/wiki/%ED%95%9C%EA%B5%AD_(%EA%B5%AD%EA%B0%80)>'],
    ['https://example.com/?a=1&amp;b=2', '<https://example.com/?a=1&b=2 https://example.com/?a=1&b=2>'],
    ['http://localhost:3000/x', '<http://localhost:3000/x http://localhost:3000/x>'],
    ['go to www.example.com now', 'go to <www.example.com https://www.example.com/> now'],
    ['a_b+c@example.com으로', '<a_b+c@example.com mailto:a_b+c@example.com>으로'],
    ['- [ ] https://example.com/a', site], ['<own href="https://example.com/a">', `<own href="${site}">`],
  ])('%s', (text, expected) => expect(shown(text)).toEqual([expected]));

  test.each(['README.md and main.rs', 'a@b', '@name', 'x://y', 'https://', 'www.', '`https://example.com`', 'https://u:p@example.com/a', 'https://…',
    'xhttps://example.com'])('%s is text', text => expect(note(text).web).toEqual([]));

  test('the text of a link is no second link', () => {
    expect(shown('[https://example.org/x](https://example.com/a)')).toEqual(['<https://example.org/x https://example.com/a>']);
    expect(note('[see https://example.com/a](B.md) x', [entry('B.md')])).toMatchObject({ web: [], links: [{ path: 'B.md' }] });
    expect(note('```\nhttps://example.com\n```').web).toEqual([]);
  });

  test('a table keeps them in their cells', () => {
    const { blocks, web } = note('| a | b |\n|-|-|\n| https://example.com/a | ==x== |');
    expect(blocks[0]!.rows![1]).toMatchObject([[{ web: 0 }], [{ text: 'x', mark: true }]]);
    expect(web).toEqual(['https://example.com/a']);
  });
});

test.each([
  ['a ==b== c', 'a =b= c'], ['==강조==를', '=강조=를'], ['==a== ==b==', '=a= =b='], ['a == b == c', 'a == b == c'], ['===a===', '===a==='],
  ['a ==b', 'a ==b'], ['`==a==`', '==a=='], ['if a==b', 'if a==b'], ['==a **b** c==', '=a ==b== c='],
])('highlight: %s', (text, expected) => expect(shown(text)).toEqual([expected]));

describe('footnotes', () => {
  test('the text of a footnote is shown, with the number of its place', () => {
    expect(shown('One[^b] two[^a] one[^B].\n\n[^a]: First **bold**\n[^b]: Second')).toEqual(['One^[1]^ two^[2]^ one^[1]^.', 'First bold', 'Second']);
    expect(note('One[^b] two[^a].\n\n[^a]: First\n[^b]: Second').blocks.map(block => [block.marker, block.depth])).toEqual([[undefined, undefined], ['[2]', 1], ['[1]', 1]]);
  });

  test('it can hold more paragraphs, a list and links', () => {
    expect(shown('a[^1]\n\n[^1]: One\n    more\n\n    Two https://example.com/a\n\n    - [x] Three\n\nAfter')).toEqual([
      'a^[1]^', 'One\nmore', 'Two <https://example.com/a https://example.com/a>', 'Three', 'After']);
    expect(shown('a[^1]\n\n[^1]:\n    Below')).toEqual(['a^[1]^', 'Below']);
    expect(shown('> a[^1]\n>\n> [^1]: In a quote\n\nb')).toEqual(['a^[1]^', 'In a quote', 'b']);
    expect(shown('- a[^1]\n\n  [^1]: In a list\n- b')).toEqual(['a^[1]^', 'In a list', 'b']);
  });

  test('nothing is lost without its other half', () => {
    expect(shown('a[^1] [^x y] [^]')).toEqual(['a[^1] [^x y] [^]']);
    expect(shown('[^1]: Alone\n\n[^2]:')).toEqual(['Alone', '']);
    expect(shown('[r]: https://example.com\n\n[r]')).toEqual(['<r https://example.com/>']);
  });

  test('a place in the note stays the same', () => {
    const text = 'a[^1]\n\n[^1]: One\n\nTwo\n\n[^2]: Three', compiled = note(text);
    expect(compiled.locations!.lines).toEqual([0, 2, 4, 6]);
    for (let i = 0; i < 4; i++) expect(resume(compiled, text, bookmark(compiled, i)).start).toBe(i);
  });
});

describe('callouts', () => {
  const parts = (text: string) => note(text).blocks.map(block => [block.callout, block.title, block.runs?.map(run => run.text).join('') ?? block.kind]);
  test('the first line is the title and the rest is its text', () => {
    expect(parts('> [!warning] Be **careful**\n> One\n> two\n>\n> - Three\n\nAfter')).toEqual([
      ['warning', true, 'Be careful'], ['warning', undefined, 'One\ntwo'], ['warning', undefined, 'Three'], [undefined, undefined, 'After']]);
    expect(note('> [!note] A\n> b\n>\n> c').locations!.lines).toEqual([0, 1, 3]);
  });

  test.each([['tldr', 'note', 'Tldr'], ['HINT', 'tip', 'Hint'], ['faq', 'warning', 'Faq'], ['bug', 'danger', 'Bug'], ['cite', 'quote', 'Cite'], ['own-kind', 'note', 'Own-kind']])(
    '[!%s] without a title', (word, kind, title) => {
      expect(parts(`> [!${word}]-\n> Text`)).toEqual([[kind, true, title], [kind, undefined, 'Text']]);
      expect(parts(`> [!${word}]`)).toEqual([[kind, true, title]]);
      expect(parts(`> [!${word}]\n>\n> \`\`\`\n> x\n> \`\`\``)).toEqual([[kind, true, title], [kind, undefined, 'code']]);
    });

  test('one inside another has its own kind', () => {
    expect(parts('> [!tip] A\n> > [!bug] B\n> > c\n>\n> d')).toEqual([['tip', true, 'A'], ['danger', true, 'B'], ['danger', undefined, 'c'], ['tip', undefined, 'd']]);
    expect(parts('> [!tip] A\n> > b')).toEqual([['tip', true, 'A'], ['tip', undefined, 'b']]);
  });

  test('other quotes stay quotes, and a style across lines stays whole', () => {
    expect(parts('> a\n> [!note] b')).toEqual([[undefined, undefined, 'a\n[!note] b']]);
    expect(parts('[!note] a')).toEqual([[undefined, undefined, '[!note] a']]);
    expect(parts('> - [!note] a')).toEqual([[undefined, undefined, '[!note] a']]);
    expect(note('> [!note] **a\n> b** c\n> d').blocks.map(block => block.runs!.filter(run => run.bold).map(run => run.text))).toEqual([['a', 'b'], []]);
    expect(note('> [!note] %%Mia: a\n> b%%\n> c').blocks[0]!.runs!.every(run => run.comment)).toBe(true);
  });
});

test.each([
  ['a ==b== c', 'a b c'], ['> [!tip]- Title\n> text', 'Title text'], ['a[^1] b\n\n[^1]: Note', 'a b Note'],
  ['a[^1]\n\n[^1]: b %%hidden%% c', 'a b c'], ['> [!note] a %%hidden%% b\n> c', 'a b c'],
  ['https://example.com/50%25 %%hidden%% b', 'https://example.com/50%25 b'], ['%%see https://example.com/a%% b', 'b'],
  ['if a == b == c', 'if a == b == c'], ['> 50%% [!a]\n\n[^1]: 30%% off', '50%% [!a] 30%% off'],
])('a preview of %s', (text, expected) => {
  expect(preview(text)).toBe(expected);
  const drawn = note(text).blocks.flatMap(block => block.runs ?? []);
  expect(drawn.filter(run => !run.comment).some(run => run.text.includes('hidden'))).toBe(false);
});

test.each([
  ['=', 200_000], ['==a', 60_000], ['==a ', 60_000], ['[^', 100_000], ['[^1]', 100_000], ['[^1]: a\n', 40_000], ['http://', 60_000], ['https://a.b/ ', 30_000], ['https://a.b/)', 30_000],
  ['a@', 200_000], ['a.', 200_000], ['www.', 100_000], ['> [!a]\n\n', 50_000], ['https://a:', 40_000], ['a@b.', 100_000],
])('many of %s do not slow the note down', (text, count) => {
  const started = performance.now();
  const compiled = compile(('[^1]: x\n\n' + text.repeat(count)).slice(0, 500_000), 'Note.md', []);
  expect(compiled.blocks.length).toBeGreaterThan(0);
  const spent = performance.now() - started;
  if (process.env.SHOW) process.stderr.write(`${JSON.stringify(text)} ${Math.round(spent)}\n`);
  expect(spent).toBeLessThan(10_000);
});
