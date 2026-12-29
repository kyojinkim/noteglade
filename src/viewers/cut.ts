// What belongs to the character before it: accents, the color of a skin, the parts of a flag, Korean vowels and ends.
const joined = /^[\p{M}\u1160-\u11FF\u200C\u200D\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/u;
// Two of these make the flag of a country.
const letter = /^[\u{1F1E6}-\u{1F1FF}]/u;

function between(text: string, from: number, at: number) {
  if (/^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(at - 1, at + 1)) || text[at - 1] === '\u200D') return false;
  const next = text.slice(at, at + 2);
  if (joined.test(next)) return false;
  if (!letter.test(next)) return true;
  let first = at;
  while (first - 2 >= from && letter.test(text.slice(first - 2, first))) first -= 2;
  return (at - first) % 4 === 0;
}

// Where a piece of at most `length` ends that does not cut a character, such as an emoji of several parts, in two.
// Hermes has no Intl.Segmenter. A character that never ends is cut, but not to text that is not valid.
export function cut(text: string, from: number, length: number) {
  const end = from + length;
  if (end >= text.length) return text.length;
  for (let at = end; at > Math.max(from, end - 200); at--) if (between(text, from, at)) return at;
  return /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end;
}
