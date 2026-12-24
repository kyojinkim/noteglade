import { requireNativeModule } from 'expo';
import { passed, waits } from './order';
import { active, ReaderError, type Transport } from '../server/client';
import { androidTransport } from './androidTransport';

const io = requireNativeModule<{
  prepareDownload(request: string): string;
  download(id: string): Promise<string>;
  cancel(id: string): void;
  discard(handle: string): Promise<void>;
  thumbnail(handle: string): Promise<string | null>;
  clear(): Promise<void>;
}>('ReaderIO');

export const discard = (handle: string) => waits() ? passed().then(() => io.discard(handle)) : io.discard(handle);
export const thumbnail = (handle: string) => io.thumbnail(handle);
export const clearMedia = () => io.clear();
export const transfer: Transport = async (request, signal) => {
  if (!request.kind) return androidTransport(request, signal);
  active(signal);
  let id: string | undefined;
  const cancel = () => { if (id) io.cancel(id); };
  try {
    id = io.prepareDownload(JSON.stringify(request));
    signal.addEventListener('abort', cancel);
    const result = JSON.parse(await io.download(id));
    if (signal.aborted && result.handle) await discard(result.handle);
    active(signal);
    return { ...result, bytes: result.error ? new TextEncoder().encode(result.error) : new Uint8Array() };
  } catch (error) {
    active(signal);
    const code = (error as { code?: string }).code;
    throw new ReaderError(code === 'INTEGRITY' ? 'integrity' : code === 'LIMIT' ? 'limit' : code === 'MEDIA' ? 'media' : 'network');
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
};
