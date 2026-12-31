// The last part of a name that is a file of the vault and no host: icon@2x.png, plans/home.md
const file = /\.(?:md|html?|pdf|png|jpe?g|gif|webp|heic|heif)$/i;

// The other types that Baalda keeps in a vault. A site can have such a file too: example.com/robots.txt
const kept = /\.(?:7z|aac|avif|bmp|canvas|csv|docx|flac|go|gz|ico|jfif|json|m4[av]|markdown|mdx|mov|mp[34]|ogg|pptx|py|rs|sh|sql|svg|tar|tgz|tiff?|toml|tsv|txt|url|wav|webloc|webm|xls[mx]|xml|ya?ml|zip)$/i;
// The ends of a host that Baalda takes for a site, besides those of two letters. Smith in John.Smith/a.docx is none.
const sites = new Set(('com net org edu gov mil int info biz io ai app dev xyz tech site online cloud page blog shop store so me tv fm gg ' +
  'sh news wiki pro art design live world today space website link email systems tools software').split(' '));

// An address outside the vault that may open in another app, in the form in which it opens. The reader sees it
// before that. Nothing else gets an address: no other scheme, no name or password, and no text that hides the host.
export function webAddress(href: string): string | undefined {
  if (href.length > 4096 || /[\s\\\u202a-\u202e\u2066-\u2069]/.test(href)) return;
  if (/^mailto:/i.test(href)) return /^mailto:[^/?#]+@[^/?#]+(?:\?[^#]*)?$/i.test(href) && !/%0[ad]/i.test(href) ? href : undefined;
  if (/^tel:/i.test(href)) return /^tel:\+?[\d().-]*\d[\d().-]*$/i.test(href) ? href : undefined;
  if (!/^https?:\/\/[^/]/i.test(href) || href.split(/[/?#]/)[2]?.includes('@')) return;
  try {
    const url = new URL(href);
    return /^https?:$/.test(url.protocol) && url.hostname && !url.username && !url.password ? url.href : undefined;
  } catch { return; }
}

// The address that a link of a note names, also as people type it: www.example.com, //example.com or name@example.com.
export function linkAddress(href: string) {
  const mail = /^[^\s@/:?#]+@(?:[a-z\d-]+\.)+[a-z]{2,}$/i.test(href) && !file.test(href);
  return webAddress(href.startsWith('//') ? 'https:' + href : /^www\./i.test(href) ? 'https://' + href : mail ? 'mailto:' + href : href);
}

// example.com/page reads as a path too. The caller looks for such a document first.
export function hostAddress(href: string) {
  const [, end, path] = /^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+([a-z]{2,24})(?::\d{1,5})?(\/[^?#]*)/i.exec(href) ?? [];
  if (!end || !path || file.test(path)) return;
  return end.length === 2 || sites.has(end.toLowerCase()) || !kept.test(path) ? webAddress('https://' + href) : undefined;
}
