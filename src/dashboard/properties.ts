import { parseDocument } from 'yaml';
import type { Entry } from '../server/catalog';
import { check } from '../server/client';

export interface PropertyFilter { key: string; value: string | number | boolean | null }

const encoder = new TextEncoder();
export const METADATA_LIMIT = 2 * 1024 * 1024;

// Keep the SDK projection separate from the Markdown body. Only Markdown
// records with a property map can satisfy this subset of notes.list.
export function properties(item: Entry, content: string) {
  const start = /^---\r?\n/.exec(content);
  if (!start) return;
  const rest = content.slice(start[0].length);
  const end = /^---\r?$/m.exec(rest);
  if (!end) return;
  const yaml = rest.slice(0, end.index);
  if (!yaml.trim()) return;
  check(encoder.encode(yaml).length <= 65536 && (yaml.match(/[&*]/g)?.length ?? 0) <= 32, 'limit');
  const doc = parseDocument(yaml, { logLevel: 'silent', strict: true });
  check(!doc.errors.length && !doc.warnings.length);
  const fields: unknown = doc.toJS({ maxAliasCount: 0 });
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return;
  const values = fields as Record<string, unknown>;
  const body = rest.slice(end.index + end[0].length);
  const title = (typeof values.title === 'string' && values.title.trim()) ||
    /^#\s+(.+?)\s*$/m.exec(body)?.[1]?.trim() || item.name.replace(/\.[^.]+$/, '');
  const tags = new Set<string>();
  const raw = typeof values.tags === 'string' ? values.tags.split(/[ ,]/) : values.tags;
  if (Array.isArray(raw)) {
    for (const tag of raw) {
      if (typeof tag === 'string') tags.add(tag.trim().replace(/^#+/, ''));
    }
    tags.delete('');
  }
  for (const match of body.matchAll(/(?:^|[^\p{L}\p{N}_/])#(\d*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu)) {
    tags.add(match[1]!);
  }
  check(item.updatedAt !== undefined);
  const row = {
    id: item.id, path: item.path, title, mtime: Math.floor(item.updatedAt / 1000),
    frontmatter: JSON.stringify(values), tags: [...tags].sort(),
  };
  return { values, row };
}

export type Metadata = ReturnType<typeof properties>;

export function filterProperties(notes: Metadata[], { key, value }: PropertyFilter, count: number) {
  const rows = [];
  let budget = METADATA_LIMIT;
  for (const note of notes) {
    if (rows.length >= count) break;
    if (!note || !Object.hasOwn(note.values, key)) continue;
    const candidate = note.values[key];
    if (!(Array.isArray(candidate) ? candidate.includes(value) : candidate === value)) continue;
    budget -= encoder.encode(JSON.stringify(note.row)).length;
    check(budget >= 0, 'limit');
    rows.push(note.row);
  }
  return rows;
}
