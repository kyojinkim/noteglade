import { fetch } from 'expo/fetch';
import { androidTransport } from '../src/platform/androidTransport';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

function stream(chunks: number[][], status = 200) {
  const values = chunks.map(chunk => new Uint8Array(chunk));
  const read = async () => values.length ? { value: values.shift(), done: false } : { done: true };
  jest.mocked(fetch).mockResolvedValueOnce({
    status, headers: new Map([['X-Baalda-Docs', '1']]), body: { getReader: () => ({ read }) },
  } as unknown as Awaited<ReturnType<typeof fetch>>);
}

const request = { url: 'https://example.invalid/api/notes', limit: 4, token: 'test' };

test('Android transport keeps binary chunks and does not follow redirects or send cookies', async () => {
  stream([[0, 255], [12, 34]]);
  const reply = await androidTransport(request, new AbortController().signal);
  expect(reply.bytes).toEqual(new Uint8Array([0, 255, 12, 34]));
  expect(reply.headers['x-baalda-docs']).toBe('1');
  expect(fetch).toHaveBeenCalledWith(request.url, expect.objectContaining({
    redirect: 'manual', credentials: 'omit', headers: expect.objectContaining({ Authorization: 'Bearer test' }),
  }));
});

test('Android limits cumulative bytes and rejects cancelled requests', async () => {
  stream([[1, 2, 3], [4, 5]]);
  const controller = new AbortController();
  await expect(androidTransport(request, controller.signal)).rejects.toMatchObject({ kind: 'limit' });
  stream([[1, 2, 3], [4, 5]], 403);
  await expect(androidTransport(request, controller.signal)).rejects.toMatchObject({ kind: 'network' });
  controller.abort();
  await expect(androidTransport(request, controller.signal)).rejects.toMatchObject({ kind: 'cancelled' });
});
