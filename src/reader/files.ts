import { listing, parent, vaultPath, type Catalog } from '../server/catalog';
import { check, field, id, type Client, type MediaKind } from '../server/client';

export function relativePath(from: string, href: string): string | undefined {
  try {
    const path = decodeURIComponent(href.split(/[?#]/)[0] ?? '');
    if (!path || /^(\/|[a-z][\w+.-]*:)/i.test(path) || /[\\\x00-\x1f]/.test(path)) return;
    const parts = parent(from).split('/').filter(Boolean);
    for (const part of path.split('/')) {
      if (part === '..') {
        if (!parts.pop()) return;
      } else if (part !== '.') {
        if (!part) return;
        parts.push(part);
      }
    }
    return vaultPath(parts.join('/'));
  } catch { return; }
}

export function mediaKind(path: string): MediaKind | undefined {
  if (/\.pdf$/i.test(path)) return 'pdf';
  if (/\.(png|jpe?g|gif|webp|heic|heif)$/i.test(path)) return 'image';
}

// Since 0.1.132 Baalda keeps every version of a picture in `attachments/`, and lists them from the first to the last
// one sent. The last one counts, as on the pages that Baalda shares. The server does not say that its list has this
// order, so a feature that came with the same release stands for it. Another list keeps all versions, and then
// resolveBlob takes none of them. A registered file has two versions only while a new one arrives.
export async function versions(client: Client, vault: string, signal: AbortSignal) {
  const rows = await listing(client, 'blobs', vault, signal);
  if (!client.features.includes('blob-batch')) return rows;
  const place = ({ docId, relPath }: typeof rows[number]) =>
    docId === null && typeof relPath === 'string' && relPath.startsWith('attachments/') ? relPath : undefined;
  const last = new Map(rows.map(row => [place(row), row]));
  return rows.filter(row => place(row) === undefined || last.get(place(row)) === row);
}

export function resolveBlob(data: Catalog, path: string, rows: Record<string, unknown>[], presentation = false) {
  vaultPath(path);
  const kind = presentation ? 'asset' : mediaKind(path);
  check(kind, 'media');
  const tree = data.entries.filter(item => item.path === path);
  check(tree.length <= 1 && (!tree.length || tree[0]?.kind === 'file'), 'unlisted');
  const file = tree[0];
  const matches = rows.filter(blob => file ? blob.docId === file.id :
    path.startsWith('attachments/') && blob.docId === null && blob.relPath === path);
  const blob = matches[0];
  // During an upload the list can have no row for a file, or two. This is not a refusal.
  check(blob && matches.length === 1 && (blob.status == null || blob.status === 'ready'), 'unlisted');
  const digest = field(blob.sha256).toLowerCase();
  check(/^[\da-f]{64}$/.test(digest), 'integrity');
  check(typeof blob.size === 'number' && Number.isSafeInteger(blob.size) && blob.size > 0, 'media');
  check(blob.size <= (presentation ? 8 : 128) * 1024 * 1024, 'limit');
  return { blob: id(blob.id), verify: { kind, digest, limit: blob.size } };
}

export async function openMedia(client: Client, data: Catalog, path: string, signal: AbortSignal) {
  const rows = await versions(client, data.vault.id, signal);
  const { blob, verify } = resolveBlob(data, path, rows);
  return client.download(blob, verify, signal);
}
