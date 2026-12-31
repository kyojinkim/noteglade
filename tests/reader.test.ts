import { gzipSync } from 'fflate';
import * as Y from 'yjs';
import { decodePage, NOTE_LIMIT } from '../src/reader/codec';
import { extractText, readNote } from '../src/reader/documents';
import { openMedia, relativePath, resolveBlob, versions } from '../src/reader/files';
import { searchBodies } from '../src/search/bodies';
import { matchNames } from '../src/search/words';
import { catalog, listing } from '../src/server/catalog';
import { Client, normalizeServer, PAGE_LIMIT, passing, problem, ReaderError, refusing } from '../src/server/client';
import { signIn } from '../src/server/session';
import { base, content, data, entry, mockServer, page, response, snapshot, update } from './fixtures';
import { expo } from '../app.json';

jest.mock('../src/storage/secrets', () => ({ remember: jest.fn(), forget: jest.fn() }));

const read = (server: ReturnType<typeof mockServer>) => readNote(server.client, data, entry, server.signal);

describe('server selection and read-only access', () => {
  test('keeps case, port and prefix on every route and never retries at the root', async () => {
    expect(normalizeServer('  HTTPS://NOTES.EXAMPLE.ORG:9443/Personal//// ')).toBe(base);
    const server = mockServer(response({ ok: true, features: ['bootstrap-only'] }), response(snapshot), response(page()));
    await server.client.probe(server.signal);
    expect((await read(server)).content).toBe(content);
    expect(server.requests.map(r => r.url)).toEqual([
      base + '/health',
      base + '/api/vaults/personal/bootstrap?clientVersion=' + expo.version,
      base + '/api/vaults/personal/bootstrap/s?clientVersion=' + expo.version + '&cursor=0&maxBytes=' + PAGE_LIMIT,
    ]);
    expect(server.requests[0]?.token).toBeUndefined();
    expect(server.requests.slice(1).map(r => r.token)).toEqual(['test-token', 'test-token']);
    expect(server.requests.filter(r => r.body).map(r => JSON.parse(r.body!))).toEqual([{ only: ['doc-1'] }]);
  });

  test.each(['http://a.test', 'https://u:p@a.test', 'https://a.test/?x=1', 'https://a.test/#',
    'https://a.test/a/../b', 'https://a.test/%2f', 'https://a.test/%252e%252e', 'https://a.test/a\\b'])(
    'rejects an unsafe server %s', value => expect(() => normalizeServer(value)).toThrow());

  test('reports missing capability before authentication or content requests', async () => {
    const s = mockServer(response({ ok: true, features: [] }));
    await expect(s.client.probe(s.signal)).rejects.toMatchObject({ kind: 'incompatible' });
    expect(s.requests).toEqual([{ url: base + '/health', limit: 65536 }]);
  });

  test('a page too large for the probe is no answer from the server', async () => {
    const { signal } = new AbortController();
    const client = new Client(base, async () => { throw new ReaderError('limit'); });
    await expect(client.probe(signal)).rejects.toMatchObject({ kind: 'network' });
  });

  test('does not follow a redirect or reinterpret proxy HTML as a session', async () => {
    const s = mockServer(response({}, 302), response(new TextEncoder().encode('<html>Login</html>')));
    await expect(s.client.login('user@test.invalid', 'fixture', s.signal)).rejects.toMatchObject({ kind: 'redirect' });
    await expect(s.client.account(s.signal)).rejects.toMatchObject({ kind: 'invalid' });
    expect(s.requests.map(r => r.url)).toEqual([base + '/api/auth/sign-in/email', base + '/api/auth/get-session']);
  });

  test('a sign-in that Baalda refuses with a code is not a connection problem', async () => {
    const { client, signal } = mockServer(response({ code: 'EMAIL_NOT_VERIFIED', message: 'Email not verified' }, 403),
      response('<html>Sign in</html>', 403));
    await expect(client.login('user@test.invalid', 'fixture', signal)).rejects.toMatchObject({ kind: 'denied', foreign: false });
    await expect(client.login('user@test.invalid', 'fixture', signal)).rejects.toMatchObject({ foreign: true });
  });

  test('recognizes membership loss on vault reads even when the server omits the error code', async () => {
    const denied = response({ error: 'Not a member of this vault' }, 403);
    const { client, signal } = mockServer(denied, denied, denied, denied, denied, denied);
    const failure = { kind: 'denied', confirmed: true };
    await expect(client.search('personal', 'test', signal)).rejects.toMatchObject(failure);
    await expect(client.graph('personal', signal)).rejects.toMatchObject(failure);
    for (const name of ['notes', 'folders', 'files'] as const) {
      await expect(client.list(name, 'personal', undefined, signal)).rejects.toMatchObject(failure);
    }
    await expect(client.home('org', signal)).rejects.toMatchObject({ confirmed: false });
  });

  test('a gateway, a conflicting code or an unscoped response cannot confirm membership loss', async () => {
    const detail = 'Not a member of this vault';
    const { client, signal } = mockServer(response('<html>VPN</html>', 403),
      response({ error: detail, code: 'other' }, 403), response({ error: detail, code: 'not_a_member' }, 403));
    await expect(client.search('personal', 'test', signal)).rejects.toMatchObject({ confirmed: false });
    await expect(client.graph('personal', signal)).rejects.toMatchObject({ confirmed: false });
    await expect(client.list('vaults', undefined, undefined, signal)).rejects.toMatchObject({ confirmed: false });
  });

  test.each([[409, 'key_required', 'deviceKey'], [426, 'client_outdated', 'version'], [403, '', 'denied', 'You do not have access to this attachment'],
    [401, '', 'session', 'Authentication required'], [404, '', 'vault', 'Unknown vault'],
  ] as const)('stops on HTTP %s without fetching keys or another note', async (status, code, kind, error: string = 'Refused') => {
    const s = mockServer(response(snapshot), response({ error, code }, status));
    await expect(read(s)).rejects.toMatchObject({ kind });
    expect(s.requests).toHaveLength(2);
    expect(s.requests.filter(r => r.body).map(r => r.body)).toEqual(['{"only":["doc-1"]}']);
  });

  test.each([401, 403, 404])('a refusal in words that Baalda does not use (HTTP %i) says nothing about access', async status => {
    const { client, signal, requests } = mockServer(response({ error: 'Sign in to gateway' }, status));
    const error = problem(await client.list('vaults', undefined, undefined, signal).catch(problem));
    expect([passing(error), refusing(error)]).toEqual([true, false]);
    expect(requests).toHaveLength(1);
  });

  test.each([[426, { error: 'Upgrade required' }], [426, { error: 'Upgrade required', code: 'tls' }], [426, {}], [410, {}], [410, { error: 'Gone' }],
  ])('a proxy that answers HTTP %i says nothing about access (%j)', async (status, body) => {
    const { client, signal } = mockServer(response(body, status));
    const error = problem(await client.list('vaults', undefined, undefined, signal).catch(problem));
    expect([passing(error), refusing(error)]).toEqual([true, false]);
  });

  test('uses exact allowed IDs from paginated registry rows and keeps duplicate filenames', async () => {
    const s = mockServer(response({ folders: [] }), response({ notes: [
      { id: 'doc-1', rel_path: entry.path, vault_id: 'personal' }], nextAfter: entry.path }),
    response({ files: [] }), response({ notes: [{ id: 'doc-2', relPath: entry.name }] }),
    response({ results: [{ kind: 'note', docId: 'inaccessible' }, { kind: 'note', docId: 'doc-2' }] }));
    const result = await catalog(s.client, data.vault, s.signal);
    expect(result.entries.map(e => e.path)).toEqual([entry.path, entry.name]);
    expect(new URL(s.requests[3]!.url).searchParams.get('after')).toBe(entry.path);
    const { scores } = await searchBodies(s.client, result, 'Réunion', s.signal);
    expect([...scores.keys()].map(hit => hit.id)).toEqual(['doc-2']);
    expect(s.requests.every(r => !r.body)).toBe(true);
  });

  test('requests HTTP compression only for JSON lists, preserving the original snapshot bytes', async () => {
    const s = mockServer(response({ notes: [] }), response(snapshot), response(page()));
    await listing(s.client, 'notes', data.vault.id, s.signal);
    await read(s);
    expect(s.requests.map(r => r.compressListing)).toEqual([true, undefined, undefined]);
  });

  test('keeps registry labels and times for browsing and matches a normalized title without opening a file', async () => {
    const stamp = '2026-12-01T08:00:00Z';
    const s = mockServer(response({ folders: [] }), response({ notes: [
      { id: 'test', title: 'Zürich übersicht'.normalize('NFD'), rel_path: 'Plans.md', last_edited_at: stamp },
    ] }), response({ files: [{ id: 'f', path: 'Map.pdf', created_at: stamp }] }));
    const result = await catalog(s.client, data.vault, s.signal);
    expect(result.entries.map(e => e.updatedAt)).toEqual([Date.parse(stamp), Date.parse(stamp)]);
    expect(matchNames(result.entries, 'Zürich').named.map(e => e.name)).toEqual(['Plans.md']);
    expect(s.requests).toHaveLength(3);
    expect(s.requests.every(req => !req.body)).toBe(true);
  });

  test('rejects repeated cursors and cross-vault records', async () => {
    const repeated = response({ notes: [], nextAfter: 'loop' });
    const s = mockServer(repeated, repeated, response({ notes: [{ vaultId: 'other' }] }));
    for (let i = 0; i < 2; i++) {
      await expect(listing(s.client, 'notes', 'personal', s.signal)).rejects.toMatchObject({ kind: 'invalid' });
    }
  });
});

describe('selected snapshot', () => {
  test('matches the upstream single-document fixture and refuses a second document', () => {
    // Apache-2.0 fixtures from Baalda bootstrapCodec.test.ts, see NOTICE.
    const a = Buffer.from('424c44420100010000000000020400030000006431612e6d64010203', 'hex');
    const b = Buffer.from('424c44420100020000000000020400030000006431612e6d64010203020600000000006432622f632e6d64', 'hex');
    const record = decodePage(response(new Uint8Array(a)), 'd1');
    expect(record?.path).toEqual('a.md');
    expect(Array.from(record!.update)).toEqual([1, 2, 3]);
    expect(() => decodePage(response(new Uint8Array(b)), 'd1')).toThrow();
  });

  test('handles gzip with accented content and checks the record bytes header', async () => {
    const raw = page();
    const compressed = gzipSync(raw);
    const s = mockServer(response(snapshot), response(compressed, 200, {
      'x-baalda-docs': '1', 'x-baalda-bytes': String(raw.length - 12),
    }));
    expect(await read(s)).toMatchObject({ content, path: entry.path });
    compressed[compressed.length - 8] = compressed[compressed.length - 8]! ^ 1;
    expect(() => decodePage(response(compressed), entry.id)).toThrow();
  });

  test('advances cursors and refuses a loop, duplicate or unrelated response', async () => {
    const empty = new Uint8Array([66, 76, 68, 66, 1, 0, 0, 0, 0, 0, 0, 0]);
    const continuation = response(empty, 200, { 'x-baalda-cursor': '1' });
    const s = mockServer(response(snapshot), continuation, response(page()));
    expect((await read(s)).content).toBe(content);
    expect(s.requests[2]?.url).toContain('cursor=1');
    for (const pages of [[continuation, continuation], [response(page(), 200, { 'x-baalda-cursor': '1' }), response(page())],
      [response(page(update(), data.entries[1]))], [response(empty)]]) {
      await expect(read(mockServer(response(snapshot), ...pages))).rejects.toThrow();
    }
  });

  test('accepts an explicitly empty note, never an omitted ID or truncated empty list', async () => {
    const none = { sessionId: 's', docs: 0 };
    expect((await read(mockServer(response({ ...none, emptyDocs: [entry.id] })))).content).toBe('');
    expect((await read(mockServer(response(snapshot), response(page(new Uint8Array()))))).content).toBe('');
    await expect(read(mockServer(response(none)))).rejects.toMatchObject({ kind: 'missing' });
    // A damaged answer is no refusal.
    for (const answer of [{ ...none, emptyTruncated: true }, { sessionId: 's' }, { ...none, docs: '0' }, { ...none, docs: 2 }, { ...none, docs: 0.5 }, { ...none, docs: -1 }]) {
      await expect(read(mockServer(response(answer)))).rejects.toMatchObject({ kind: 'invalid' });
    }
    await expect(read(mockServer(response({ ...none, emptyDocs: ['other'] })))).rejects.toThrow();
  });

  test('limits both compressed and decoded data and rejects bad layouts', () => {
    const input = page();
    for (const i of [0, 4, 5, 6, 12, 13, 15]) {
      const bytes = input.slice();
      bytes[i] = 255;
      expect(() => decodePage(response(bytes), entry.id)).toThrow();
    }
    const oversize = gzipSync(input);
    new DataView(oversize.buffer, oversize.byteOffset).setUint32(oversize.length - 4, PAGE_LIMIT + 1, true);
    for (const bytes of [input.slice(0, -1), oversize, new Uint8Array(PAGE_LIMIT + 1), new Uint8Array([...input, 0])]) {
      expect(() => decodePage(response(bytes), entry.id)).toThrow();
    }
    expect(() => extractText(new Uint8Array(NOTE_LIMIT + 1), new AbortController().signal)).toThrow();
  });

  test('destroys the temporary Yjs document even for malformed data', () => {
    const value = update();
    const destroy = jest.spyOn(Y.Doc.prototype, 'destroy');
    const signal = new AbortController().signal;
    try {
      expect(extractText(value, signal)).toEqual(content);
      expect(() => extractText(new Uint8Array([1]), signal)).toThrow();
      expect(destroy).toHaveBeenCalledTimes(2);
    } finally { destroy.mockRestore(); }
  });

  // The answer of Baalda to a snapshot that it no longer has.
  const expired = response({ error: 'Bootstrap session expired', code: 'session_expired' }, 410);
  test('honors Retry-After and shares two retries across a single 410 restart', async () => {
    jest.useFakeTimers();
    try {
      const busy = response({}, 503);
      const s = mockServer(response({}, 503, { 'retry-after': '2' }), response(snapshot),
        expired, busy, response(snapshot), busy);
      const reading = expect(read(s)).rejects.toMatchObject({ kind: 'busy' });
      await jest.advanceTimersByTimeAsync(1999);
      expect(s.requests).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(1001);
      await reading;
      expect(s.requests).toHaveLength(6);
      expect(new Set(s.requests.filter(r => r.body).map(r => r.body))).toEqual(new Set(['{"only":["doc-1"]}']));
    } finally { jest.useRealTimers(); }
  });

  test('stops after the second 410 and drops late responses after cancellation', async () => {
    const s = mockServer(expired, expired);
    await expect(read(s)).rejects.toMatchObject({ kind: 'expired' });
    const controller = new AbortController();
    const client = new Client(base, async () => { controller.abort(); return response(snapshot); }, 'fixture');
    await expect(readNote(client, data, entry, controller.signal)).rejects.toMatchObject({ kind: 'cancelled' });
  });
});

describe('attachment access', () => {
  const image = { id: 'img', relPath: 'attachments/test.png', docId: null, sha256: 'a'.repeat(64), size: 12 };
  test('resolves only vault-relative assets and requires a unique registered or standalone identity', () => {
    expect(relativePath(entry.path, '../attachments/test.png')).toBe(image.relPath);
    expect(relativePath(entry.path, 'Donn%C3%A9es.pdf')).toBe('Journée/Données.pdf');
    for (const path of ['%2e%2e/../private.png', 'file:///a.png', '//host/img', 'https://a.test/file.png']) {
      expect(relativePath(entry.path, path)).toBeUndefined();
    }
    const pdf = { ...image, docId: 'file-1', relPath: 'old.pdf' };
    expect(resolveBlob(data, 'Journée/Données.pdf', [pdf]).blob).toBe('img');
    expect(() => resolveBlob(data, 'Journée/Données.pdf', [image])).toThrow();
    for (const rows of [[image, image], [{ ...image, status: 'pending' }], [{ ...image, docId: 'revoked' }]]) {
      expect(() => resolveBlob(data, image.relPath, rows)).toThrow();
    }
  });

  describe('a picture that was replaced under the same name', () => {
    const next = { ...image, id: 'next', sha256: 'b'.repeat(64) }, other = { ...image, id: 'other', relPath: 'attachments/other.png' };
    const open = (features: string[], blobs: object[], path = image.relPath) => {
      const s = mockServer(response({ ok: true, features: ['bootstrap-only', ...features] }), response({ blobs }),
        response({ direct: false }), { ...response(new Uint8Array()), handle: 'temp' });
      return s.client.probe(s.signal).then(() => openMedia(s.client, data, path, s.signal)).then(() => s.requests[3]);
    };

    test('opens in the version that was sent last', async () => {
      expect(await open(['blob-batch'], [other, image, next])).toMatchObject({ url: expect.stringContaining('/api/blobs/next?'), digest: next.sha256 });
      expect(await open(['blob-batch'], [other, image, next], other.relPath)).toMatchObject({ url: expect.stringContaining('/api/blobs/other?') });
    });

    test('stays closed on a server whose list has no known order', async () => {
      await expect(open([], [image, next])).rejects.toMatchObject({ kind: 'unlisted' });
    });

    test('says nothing about a registered file, which has two versions only for a moment', async () => {
      const path = 'Journée/Données.pdf', file = { ...image, docId: 'file-1', relPath: path };
      await expect(open(['blob-batch'], [file, { ...file, id: 'next' }], path)).rejects.toMatchObject({ kind: 'unlisted' });
      // Neither does a file that lost its document.
      await expect(open(['blob-batch'], [{ ...image, docId: 'gone' }, { ...next, docId: 'gone' }])).rejects.toMatchObject({ kind: 'unlisted' });
    });

    test('is known right after a sign-in too', async () => {
      const s = mockServer(response({ user: { id: 'reader', email: 'reader@example.org' }, token: 'new' }), response({ blobs: [image, next] }));
      const { client } = await signIn({ base, features: ['bootstrap-only', 'blob-batch'] }, 'reader@example.org', 'fixture', s.send, s.signal);
      expect(await versions(client, data.vault.id, s.signal)).toEqual([next]);
    });
  });

  test('passes exact verification constraints and no token to a signed download', async () => {
    const url = 'https://storage.example.org/file?sig=a%2Bb';
    const s = mockServer(response({ blobs: [image] }), response({ direct: true, url }),
      { ...response(new Uint8Array()), handle: 'temp' });
    expect(await openMedia(s.client, data, image.relPath, s.signal)).toBe('temp');
    expect(s.requests[2]).toEqual({ url, limit: image.size, digest: image.sha256, kind: 'image' });
    expect(s.requests[2]).not.toHaveProperty('token');
  });

  test('uses the prefixed authorized route for a legacy or proxied blob', async () => {
    for (const target of [response({}, 404), response({ direct: false, url: 'https://elsewhere.invalid' })]) {
      const s = mockServer(response({ blobs: [image] }), target, { ...response(new Uint8Array()), handle: 'temp' });
      await openMedia(s.client, data, image.relPath, s.signal);
      expect(s.requests[2]?.url).toBe(base + '/api/blobs/img?clientVersion=' + expo.version);
      expect(s.requests[2]?.token).toBe('test-token');
    }
  });
});
