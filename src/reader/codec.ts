// SPDX-License-Identifier: Apache-2.0
// Adapted from Baalda bootstrapCodec.ts (see NOTICE). This variant validates an
// explicit selection of IDs and adds bounded gzip decoding and integrity checks.
import { Gunzip } from 'fflate';
import { check, PAGE_LIMIT, ReaderError, type Reply } from '../server/client';
import { vaultPath } from '../server/catalog';

export const NOTE_LIMIT = 10 * 1024 * 1024;
const HEADER = 12;
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let j = 0; j < 8; j++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

function inflate(bytes: Uint8Array): Uint8Array {
  check(bytes.length <= PAGE_LIMIT, 'limit');
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  check(bytes.length >= 18 && bytes[2] === 8 && !(bytes[3]! & 0xe0));
  const trailer = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 8, 8);
  const size = trailer.getUint32(4, true);
  check(size <= PAGE_LIMIT, 'limit');
  const out = new Uint8Array(size);
  let offset = 0;
  let crc = -1;
  const gunzip = new Gunzip(chunk => {
    check(offset + chunk.length <= size);
    out.set(chunk, offset);
    offset += chunk.length;
    for (let i = 0; i < chunk.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ chunk[i]!) & 255]!;
  });
  gunzip.onmember = () => { throw new ReaderError('invalid'); };
  // Bound the work before the next output-size check even for a highly compressed stream.
  for (let start = 0; start < bytes.length; start += 2048) {
    gunzip.push(bytes.subarray(start, start + 2048), start + 2048 >= bytes.length);
  }
  check(offset === size && (~crc >>> 0) === trailer.getUint32(0, true));
  return out;
}

export function decodePage(reply: Reply, expected: string) {
  const [item] = decodeRecords(reply, new Set([expected]));
  return item ? { path: item.path, update: item.update } : null;
}

export function decodeRecords(reply: Reply, expected: ReadonlySet<string>) {
  try {
    const bytes = inflate(reply.bytes);
    check(bytes.length >= HEADER);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    check(view.getUint32(0) === 0x424c4442 && bytes[4] === 1 && bytes[5] === 0);
    const count = view.getUint32(6, true);
    check(count <= expected.size);
    const docs = reply.headers['x-baalda-docs'];
    const length = reply.headers['x-baalda-bytes'];
    // Baalda counts encoded records, excluding the fixed BLDB header.
    check(docs === undefined || docs === String(count));
    check(length === undefined || length === String(bytes.length - HEADER));
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const records = [];
    const seen = new Set<string>();
    let offset = HEADER;
    for (let i = 0; i < count; i++) {
      check(offset + 7 <= bytes.length);
      const idEnd = offset + 7 + view.getUint8(offset);
      const pathEnd = idEnd + view.getUint16(offset + 1, true);
      const updateLength = view.getUint32(offset + 3, true);
      check(updateLength <= NOTE_LIMIT, 'limit');
      const end = pathEnd + updateLength;
      check(end <= bytes.length);
      const docId = decoder.decode(bytes.subarray(offset + 7, idEnd));
      check(docId && expected.has(docId) && !seen.has(docId));
      seen.add(docId);
      const path = vaultPath(decoder.decode(bytes.subarray(idEnd, pathEnd)));
      records.push({ docId, path, update: bytes.subarray(pathEnd, end) });
      offset = end;
    }
    check(offset === bytes.length);
    return records;
  } catch (error) {
    if (error instanceof ReaderError) throw error;
    throw new ReaderError('invalid');
  }
}
