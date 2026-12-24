import * as Y from 'yjs';
import type { Catalog, Entry } from '../src/server/catalog';
import { Client, ReaderError, type Reply, type RequestOptions, type Transport } from '../src/server/client';

export const base = 'https://notes.example.org:9443/Personal';
export const entry: Entry = { kind: 'note', id: 'doc-1', path: 'Journée/Réunion.md', name: 'Réunion.md' };
export const data: Catalog = {
  vault: { id: 'personal', name: 'Personal' },
  entries: [entry, { ...entry, id: 'doc-2', path: 'Réunion.md' },
    { kind: 'file', id: 'file-1', path: 'Journée/Données.pdf', name: 'Données.pdf' }],
};
export const snapshot = { sessionId: 's', docs: 1, emptyDocs: [], emptyTruncated: false };
export const content = '# Weekly réunion\n\n![Phöto](../attachments/test.png)\n\n[Dáta](Données.pdf)';
// The copy of this text keeps the document that its link names.
export const linked = { '|Journée/Données.pdf': { path: 'Journée/Données.pdf', id: 'file:file-1' as const } };
const encoder = new TextEncoder();

export function update(text = content) {
  const document = new Y.Doc();
  document.getText('content').insert(0, text);
  const value = Y.encodeStateAsUpdate(document);
  document.destroy();
  return value;
}

// Independent writer for synthetic test values. Upstream golden bytes are pinned in reader.test.ts.
export function page(payload: Uint8Array = update(), item = entry) {
  const doc = encoder.encode(item.id);
  const path = encoder.encode(item.path);
  const bytes = new Uint8Array(19 + doc.length + path.length + payload.length);
  const view = new DataView(bytes.buffer);
  bytes.set([66, 76, 68, 66, 1, 0, 1]);
  bytes[12] = doc.length;
  view.setUint16(13, path.length, true);
  view.setUint32(15, payload.length, true);
  bytes.set(doc, 19);
  bytes.set(path, 19 + doc.length);
  bytes.set(payload, 19 + doc.length + path.length);
  return bytes;
}

export function response(value: unknown, status = 200, headers: Reply['headers'] = {}): Reply {
  return { status, headers, bytes: value instanceof Uint8Array ? value : encoder.encode(JSON.stringify(value)) };
}

export function mockServer(...queue: (Reply | Promise<Reply> | ReaderError)[]) {
  const requests: RequestOptions[] = [];
  const send: Transport = async options => {
    requests.push(options);
    const reply = queue.shift();
    if (!reply) throw new Error('Unexpected network call');
    if (reply instanceof ReaderError) throw reply;
    return reply;
  };
  return { client: new Client(base, send, 'test-token'), send, requests, signal: new AbortController().signal };
}

// A file opened from a saved copy, as the native library names it.
export const opened = (handle: string, blob = 'last', digest = 'b'.repeat(64)) => ({ handle, blob, digest });
