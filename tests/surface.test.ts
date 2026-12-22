import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const host = readFileSync('modules/dashboard-view/resources/host.js', 'utf8');
const packet = { channel: 'baalda.dashboard.v1', id: '1', method: 'vault.info' };
const probe = { channel: 'vault.check', safe: true };

function mount(top = 0, bottom = 0) {
  const native = jest.fn(async (data: { check?: boolean }): Promise<string> => data.check ? 'baalda-view://test/document' : '{"result":"ok"}');
  const child = { postMessage: jest.fn() };
  const frame = { contentWindow: child, src: 'check', style: {} };
  const root = { clientWidth: 400, clientHeight: 800 };
  const body = { style: {} as { backgroundColor?: string } };
  const window = {
    addEventListener: (name: string, listener: (event: object) => Promise<void>) => {
      if (name === 'message') message = listener;
    },
    webkit: { messageHandlers: { vaultRelay: { postMessage: native } } },
    setVaultFit: (_fit: boolean) => {},
    setVaultInsets: (_top: number, _bottom: number) => {},
  };
  let message!: (event: object) => Promise<void>;
  runInNewContext(host + '("private", true, ' + top + ', ' + bottom + ');', {
    TextEncoder, window, requestAnimationFrame: (fn: () => void) => fn(),
    document: { getElementById: () => frame, documentElement: root, body },
  });
  const submit = (data: object, sender = {}) => message({
    isTrusted: true, source: child, origin: 'null', data, ...sender,
  });
  return { native, child, submit, frame, root, body, window };
}

test('only a trusted opaque child passes the probe and submits supported SDK messages', async () => {
  const { native, submit, frame, child } = mount();
  for (const sender of [{ isTrusted: false }, { origin: 'https://example.invalid' }, { source: {} }]) {
    await submit(probe, sender);
  }
  await submit({ ...probe, safe: false });
  await submit(packet);
  expect(frame.src).toBe('check');
  expect(native).not.toHaveBeenCalled();

  await submit(probe);
  expect(native).toHaveBeenCalledWith({ capability: 'private', check: true });
  expect(frame.src).toBe('baalda-view://test/document');
  native.mockClear();
  await submit(packet, { source: {} });
  await submit(packet, { origin: 'https://example.invalid' });
  await submit({ ...packet, channel: 'other' });
  await submit({ ...packet, id: 'a'.repeat(81) });
  await submit({ ...packet, method: 'notes.edit' });
  await submit({ ...packet, params: '€'.repeat(22000) });
  expect(native).not.toHaveBeenCalled();
  expect(child.postMessage).toHaveBeenCalledTimes(2);
  await submit(packet);
  expect(native).toHaveBeenCalledWith({ capability: 'private', request: JSON.stringify(packet) });
  expect(child.postMessage).toHaveBeenLastCalledWith({ channel: packet.channel, id: '1', result: 'ok' }, '*');
});

test('a stale response cannot reach a new window, repeated IDs cannot consume slots', async () => {
  const { native, submit, frame, child } = mount();
  await submit(probe);
  native.mockClear();
  let finish!: (result: string) => void;
  native.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const waiting = submit(packet);
  await submit(packet);
  expect(native).toHaveBeenCalledTimes(1);
  frame.contentWindow = { postMessage: jest.fn() };
  finish('{"result":"note"}');
  await waiting;
  expect(child.postMessage).not.toHaveBeenCalled();
  expect(frame.contentWindow.postMessage).not.toHaveBeenCalled();
});

test('100 requests allow at most 36 in-flight and reject 64 without entering native code', async () => {
  const { native, submit, child } = mount();
  await submit(probe);
  native.mockClear();
  await Promise.all(Array.from({ length: 100 }, (_, i) => submit({ ...packet, id: String(i) })));
  expect(native).toHaveBeenCalledTimes(36);
  expect(child.postMessage.mock.calls.filter(([msg]) => msg.error === 'Dashboard is busy.')).toHaveLength(64);
});

test('switching between fit and original size resizes the existing document with no new lease', async () => {
  const { submit, window, frame, root, native } = mount();
  await submit(probe);
  await submit({ channel: 'vault.layout', width: 1000 });
  expect(frame.style).toEqual({ top: '0px', width: '1000px', height: '2000px', transform: 'scale(0.4)' });
  window.setVaultFit(false);
  expect(frame.style).toEqual({ top: '0px', width: '400px', height: '800px', transform: 'scale(1)' });
  root.clientWidth = 800;
  root.clientHeight = 400;
  window.setVaultFit(true);
  expect(frame.style).toEqual({ top: '0px', width: '1000px', height: '500px', transform: 'scale(0.8)' });
  expect(native).toHaveBeenCalledTimes(1);
  expect(frame.src).toBe('baalda-view://test/document');
});

test('a scrolling page fills the screen and reserves both bars inside itself, even when scaled', async () => {
  const { child, submit, window, frame } = mount(130, 90);
  await submit(probe);
  await submit({ channel: 'vault.edges', top: true, bottom: true });
  expect(frame.style).toMatchObject({ top: '0px', height: '800px' });
  expect(child.postMessage).toHaveBeenLastCalledWith({ channel: 'vault.insets', top: 130, bottom: 90 }, '*');
  await submit({ channel: 'vault.layout', width: 800 });
  expect(child.postMessage).toHaveBeenLastCalledWith({ channel: 'vault.insets', top: 260, bottom: 180 }, '*');
  window.setVaultInsets(0, 0);
  expect(child.postMessage).toHaveBeenLastCalledWith({ channel: 'vault.insets', top: 0, bottom: 0 }, '*');
});

test('a page with pinned controls stays between the bars on its own background', async () => {
  const { submit, frame, body, native } = mount(130, 90);
  await submit(probe);
  native.mockClear();
  await submit({ channel: 'vault.edges', top: false, bottom: true, color: 'rgb(244, 243, 237)' });
  expect(frame.style).toMatchObject({ top: '130px', height: '670px' });
  await submit({ channel: 'vault.edges', top: false, bottom: false, color: 'url(https://example.invalid)' });
  expect(frame.style).toMatchObject({ top: '130px', height: '580px' });
  expect(body.style.backgroundColor).toBe('rgb(244, 243, 237)');
  expect(native).not.toHaveBeenCalled();
});
