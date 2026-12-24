import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Surface } from '../src/dashboard/Surface';
import { commands } from './native';

async function emit(event: string, data: object) {
  await fireEvent(screen.getByTestId('DashboardView'), event, { nativeEvent: data });
}

beforeEach(() => jest.clearAllMocks());

test('the SDK returns typed replies and exposes only a failed subresource when an image is missing', async () => {
  const onError = jest.fn();
  const onRequest = jest.fn().mockResolvedValueOnce({ name: 'Travel' }).mockRejectedValueOnce(new Error('Denied'));
  const onAsset = jest.fn().mockResolvedValueOnce({ mime: 'image/png', base64: 'YQ==' }).mockRejectedValueOnce(new Error());
  await render(<Surface html="<h1>Page</h1>" path="Demo.html" fit {...{ onRequest, onAsset, onError }} />);
  await emit('onCommand', { id: 'a', request: '{"method":"vault.info"}' });
  await emit('onCommand', { id: 'b', request: '{"method":"notes.read","params":"A.md"}' });
  expect(onRequest).toHaveBeenLastCalledWith('notes.read', 'A.md');
  expect(commands.reply.mock.calls).toEqual([['a', '{"result":{"name":"Travel"}}'], ['b', '{"error":"Denied"}']]);
  await emit('onResource', { id: 'c', path: 'A.png' });
  await emit('onResource', { id: 'd', path: 'B.png' });
  expect(commands.supply.mock.calls).toEqual([['c', 'image/png', 'YQ=='], ['d', '', '']]);
  expect(onError).not.toHaveBeenCalled();
  await emit('onFailure', { message: 'Isolation check failed' });
  expect(onError).toHaveBeenCalledWith('Isolation check failed');
});

test('a request that a saved file stands in for ends with the page, and a finished one is forgotten', async () => {
  const signals: AbortSignal[] = [];
  let finish!: () => void;
  const rest = new Promise<void>(resolve => { finish = resolve; });
  async function onAsset(path: string, signal: AbortSignal) {
    signals.push(signal);
    return { mime: 'image/png', base64: 'YQ==', rest: path === 'Done.png' ? undefined : path === 'Late.png' ? rest : new Promise<void>(() => {}) };
  }
  await render(<Surface html="Hello" path="Demo.html" fit onError={jest.fn()} onAsset={onAsset} onRequest={jest.fn()} />);
  await emit('onResource', { id: 'a', path: 'Done.png' });
  await emit('onResource', { id: 'b', path: 'Late.png' });
  await emit('onResource', { id: 'c', path: 'Open.png' });
  expect(commands.supply).toHaveBeenCalledTimes(3);
  await act(async () => { finish(); });
  await screen.unmount();
  expect(signals.map(signal => signal.aborted)).toEqual([false, false, true]);
});

test('stopped assets and responses arriving after close never reach another page', async () => {
  const signals: AbortSignal[] = [];
  let resolve!: () => void;
  const delayed = new Promise<void>(finish => { resolve = finish; });
  async function onAsset(_path: string, signal: AbortSignal) {
    signals.push(signal);
    await delayed;
    return { mime: 'image/png', base64: 'YQ==' };
  }
  await render(<Surface html="Hello" path="Demo.html" fit onError={jest.fn()}
    onAsset={onAsset} onRequest={() => delayed} />);
  await emit('onCommand', { id: 'a', request: '{"method":"notes.read","params":"A.md"}' });
  await emit('onResource', { id: 'b', path: 'B.png' });
  await emit('onResource', { id: 'c', path: 'C.png' });
  await emit('onCancel', { id: 'c' });
  expect(signals.map(signal => signal.aborted)).toEqual([false, true]);
  await screen.unmount();
  expect(signals[0]?.aborted).toBe(true);
  resolve();
  await delayed;
  await Promise.resolve();
  expect(commands.reply).not.toHaveBeenCalled();
  expect(commands.supply).not.toHaveBeenCalled();
});
