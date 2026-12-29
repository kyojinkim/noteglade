import { transfer } from '../src/platform/io.android';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('expo', () => {
  const io = {
    prepareDownload: jest.fn(), download: jest.fn(), cancel: jest.fn(), discard: jest.fn(),
  };
  return { requireNativeModule: () => io };
});

const io = jest.requireMock('expo').requireNativeModule() as Record<'prepareDownload' | 'download' | 'cancel' | 'discard', jest.Mock>;
const request = { url: 'https://example.invalid/file', kind: 'image' as const, limit: 4 };

beforeEach(() => jest.resetAllMocks());

test('cancelling a queued transfer targets its own reservation before the native promise settles', async () => {
  const first = new AbortController();
  const second = new AbortController();
  io.prepareDownload.mockReturnValueOnce('first').mockReturnValueOnce('second');
  let complete!: (reply: string) => void;
  let reject!: (error: Error) => void;
  io.download.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }))
    .mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  const running = transfer(request, first.signal);
  const queued = transfer(request, second.signal);
  second.abort();
  expect(io.cancel.mock.calls).toEqual([['second']]);
  reject(new Error('cancelled'));
  await expect(queued).rejects.toMatchObject({ kind: 'cancelled' });
  complete(JSON.stringify({ status: 200, handle: 'ok' }));
  await expect(running).resolves.toMatchObject({ handle: 'ok' });
});

test('a completion racing with cancellation discards the temporary file', async () => {
  const controller = new AbortController();
  io.prepareDownload.mockReturnValue('id');
  io.download.mockResolvedValue(JSON.stringify({ status: 200, handle: 'late' }));
  const pending = transfer(request, controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
  expect(io.discard).toHaveBeenCalledWith('late');
});

test.each([['INTEGRITY', 'integrity'], ['LIMIT', 'limit'], ['MEDIA', 'media'], ['FULL', 'full'], ['CANCELLED', 'network']])(
  'a failed download keeps its reason (%s)', async (code, kind) => {
    io.prepareDownload.mockReturnValue('id');
    io.download.mockRejectedValue(Object.assign(new Error('refused'), { code }));
    await expect(transfer(request, new AbortController().signal)).rejects.toMatchObject({ kind });
  });
