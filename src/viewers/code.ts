import highlighter from 'highlight.js/lib/core';
import type { LanguageFn } from 'highlight.js';
import bash from 'highlight.js/lib/languages/bash';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

const languages: Record<string, LanguageFn> = {
  bash, cpp, css, diff, go, java, javascript, json, kotlin, markdown, python, rust, shell, sql, swift, typescript, xml, yaml,
};
const names: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', rs: 'rust', jsonc: 'json', yml: 'yaml', postgres: 'sql', postgresql: 'sql', mysql: 'sql', sqlite: 'sql',
  html: 'xml', htm: 'xml', svg: 'xml', md: 'markdown', golang: 'go', c: 'cpp', 'c++': 'cpp', h: 'cpp', hpp: 'cpp',
  sh: 'bash', zsh: 'bash', console: 'shell', shellsession: 'shell', patch: 'diff', kt: 'kotlin', kts: 'kotlin',
};
// The languages that another one holds.
const inner: Record<string, string[]> = { xml: ['css', 'javascript'], markdown: ['xml'], shell: ['bash'] };

export type CodeColor = 'keyword' | 'string' | 'number' | 'comment' | 'name' | 'attr' | 'added' | 'removed';
export interface CodeRun { text: string; color?: CodeColor }
const colors: Record<string, CodeColor> = {
  keyword: 'keyword', type: 'keyword', built_in: 'keyword', 'selector-tag': 'keyword', name: 'keyword',
  string: 'string', regexp: 'string', char: 'string', link: 'string', code: 'string',
  number: 'number', literal: 'number', symbol: 'number', bullet: 'number',
  comment: 'comment', quote: 'comment', doctag: 'comment',
  title: 'name', section: 'name', 'selector-class': 'name', 'selector-id': 'name',
  attr: 'attr', attribute: 'attr', property: 'attr', variable: 'attr', 'template-variable': 'attr', meta: 'attr',
  addition: 'added', deletion: 'removed',
};
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'" };

function register(name: string) {
  if (highlighter.getLanguage(name)) return;
  highlighter.registerLanguage(name, languages[name]!);
  inner[name]?.forEach(register);
}

// The parts of some code with their colors. Undefined for a language without colors.
export function codeRuns(text: string, language: string): CodeRun[] | undefined {
  const lang = language.toLowerCase();
  const name = Object.hasOwn(names, lang) ? names[lang]! : lang;
  // The patterns of some languages read a very long word again from each of its letters.
  if (!Object.hasOwn(languages, name) || /[\w$]{200}/.test(text)) return;
  let html: string;
  try {
    register(name);
    html = highlighter.highlight(text, { language: name, ignoreIllegals: true }).value;
  } catch { return; }
  const runs: CodeRun[] = [], open: (CodeColor | undefined)[] = [];
  for (const [part, scope, entity] of html.matchAll(/<span class="([^"]*)">|<\/span>|&(amp|lt|gt|quot|#x27);|[^<&]+|[<&]/g)) {
    if (scope !== undefined) {
      const kind = /^hljs-(\S+)/.exec(scope)?.[1];
      // A part without a color of its own has the color around it, except in code of another language.
      open.push(kind === undefined ? undefined : colors[kind] ?? open[open.length - 1]);
    } else if (part === '</span>') open.pop();
    else {
      const color = open[open.length - 1], last = runs[runs.length - 1], piece = entity ? entities[entity]! : part;
      if (last && last.color === color) last.text += piece;
      else runs.push(color ? { text: piece, color } : { text: piece });
    }
  }
  return runs.some(run => run.color) && runs.map(run => run.text).join('') === text ? runs : undefined;
}

// Longer code has one color, because the note waits for the colors.
const LARGEST = 20_000, TOTAL = 60_000;

export function colored<T extends { kind: string; text?: string; lang?: string; diagram?: true }>(blocks: readonly T[]) {
  let left = TOTAL;
  const colors = new Map<T, ReturnType<typeof codeRuns>>();
  // The code of an HTML box is hidden at first, so the code that shows gets its colors before it.
  for (const shown of ['code', 'html']) for (const block of blocks) {
    const { kind, text, lang, diagram } = block;
    if (kind !== shown || !text || !lang || diagram || text.length > LARGEST || text.length > left) continue;
    const runs = codeRuns(text, lang);
    if (!runs) continue;
    left -= text.length;
    colors.set(block, runs);
  }
  return blocks.map(block => colors.has(block) ? { ...block, runs: colors.get(block) } : block);
}
