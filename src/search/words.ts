import { parent, type Entry } from '../server/catalog';

const fold = (text: string) => text.normalize().toLowerCase().normalize();

const edges = /^[\s"'“”‘’()[\]{},;]+|[\s"'“”‘’()[\]{},;]+$/g;

// Every word must match, in any order. Punctuation alone remains a literal word,
// so a query can never turn into an empty condition that matches everything.
export function searchWords(query: string) {
  const parts = fold(query).split(/\s+/).filter(Boolean);
  return [...new Set(parts.map(part => part.replace(edges, '') || part))].slice(0, 32);
}

interface Name { entry: Entry; title: string; stem: string; file: string; place: string }

const cache = new WeakMap<readonly Entry[], Name[]>();

function names(entries: readonly Entry[]) {
  let list = cache.get(entries);
  if (!list) {
    list = entries.filter(entry => entry.kind !== 'folder').map(entry => {
      const file = fold(entry.name);
      // Almost every document is Markdown. Its extension says nothing about a match.
      const markdown = /\.(md|markdown|mdx)$/.test(file);
      return {
        entry, file, title: fold(entry.title ?? ''), stem: file.replace(/(.)\.[a-z0-9]{1,8}$/, '$1'),
        place: fold(parent(entry.path)) + (markdown ? '' : '\n' + file),
      };
    });
    cache.set(entries, list);
  }
  return list;
}

// 4 is the exact name, 3 its beginning, 2 all words in the name. 1 needs a folder or file type.
function rank({ title, stem, file, place }: Name, words: string[]) {
  const phrase = words.join(' ');
  if ([title, stem, file].includes(phrase)) return 4;
  if (title.startsWith(phrase) || stem.startsWith(phrase)) return 3;
  const named = (word: string) => title.includes(word) || (word.includes('.') ? file : stem).includes(word);
  if (words.every(named)) return 2;
  return words.every(word => named(word) || place.includes(word)) ? 1 : 0;
}

// A folder matches by its own name. Other words may name the folders around it.
export function matchFolders<T extends { path: string; name: string }>(folders: Iterable<T>, query: string): T[] {
  const words = searchWords(query), phrase = words.join(' ');
  const found: { folder: T; rank: number }[] = [];
  if (!words.length) return [];
  for (const folder of folders) {
    const name = fold(folder.name), place = fold(parent(folder.path));
    const named = words.filter(word => name.includes(word));
    if (!folder.path || !named.length || !words.every(word => named.includes(word) || place.includes(word))) continue;
    found.push({ folder, rank: name === phrase ? 4 : name.startsWith(phrase) ? 3 : named.length === words.length ? 2 : 1 });
  }
  const depth = (path: string) => path.split('/').length;
  return found.sort((a, b) => b.rank - a.rank || depth(a.folder.path) - depth(b.folder.path) ||
    a.folder.path.localeCompare(b.folder.path)).map(item => item.folder);
}

export interface NameMatches { named: Entry[]; placed: Entry[] }

export function matchNames(entries: readonly Entry[], query: string): NameMatches {
  const words = searchWords(query);
  if (!words.length) return { named: [], placed: [] };
  const found = names(entries).map(name => ({ entry: name.entry, rank: rank(name, words) })).filter(item => item.rank > 0);
  found.sort((a, b) => b.rank - a.rank || (b.entry.updatedAt ?? 0) - (a.entry.updatedAt ?? 0));
  return {
    named: found.filter(item => item.rank > 1).map(item => item.entry),
    placed: found.filter(item => item.rank === 1).map(item => item.entry),
  };
}
