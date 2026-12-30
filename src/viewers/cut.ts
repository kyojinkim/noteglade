// What belongs to the character before it: accents, the color of a skin, the parts of a flag, Korean vowels and ends,
// a vowel of Thai and Lao, and the marks of narrow Japanese letters.
const joined = /^[\p{M}\u0E33\u0EB3\uFF9E\uFF9F\u1160-\u11FF\u200C\u200D\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/u;
// The sign that joins two consonants of an Indian script into one character.
const virama = /[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0C4D\u0CCD\u0D4D]/;
// Two of these make the flag of a country.
const letter = /^[\u{1F1E6}-\u{1F1FF}]/u;

function between(text: string, from: number, at: number) {
  if (/^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(at - 1, at + 1)) || text[at - 1] === '\u200D') return false;
  const next = text.slice(at, at + 2);
  if (joined.test(next) || virama.test(text[at - 1]!)) return false;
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
