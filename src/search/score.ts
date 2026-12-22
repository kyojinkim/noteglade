// The server's own ranking (upstream index/search-score.ts), for notes it left out of a full page.
// Any word of the query counts here, unlike in names.

export function tokens(text: string) {
  return [...new Set(text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu))];
}

export interface WordSet { text: string; count: number }

export function wordSet(text: string): WordSet {
  const words = tokens(text);
  return { text: ' ' + words.join(' ') + ' ', count: words.length };
}

export function score(query: string[], words: WordSet) {
  if (!query.length) return 0;
  const weight = 1 / (1 + 1.2 * (0.25 + 0.75 * words.count / 150));
  let total = 0;
  for (const word of query) {
    if (!words.text.includes(word)) continue;
    total += 0.1 + (words.text.includes(' ' + word + ' ') ? weight : 0);
  }
  return total / query.length;
}
