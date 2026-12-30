import { requireNativeModule } from 'expo';
import { passed, waits } from './order';
import { active, ReaderError, type Reply, type RequestOptions, type Transport } from '../server/client';

interface ReaderIO {
  request(id: string, options: RequestOptions): Promise<Reply>;
  cancel(id: string): Promise<void>;
  discard(handle: string): Promise<void>;
  thumbnail(handle: string): Promise<string | null>;
  clear(): Promise<void>;
}

const io = requireNativeModule<ReaderIO>('ReaderIO');
const failures: Record<string, ReaderError['kind']> = {
  STORAGE: 'storage', FULL: 'full', TIMEOUT: 'timeout', INTEGRITY: 'integrity', LIMIT: 'limit', MEDIA: 'media',
};

let nextJob = 0;
export const discard = (handle: string) => waits() ? passed().then(() => io.discard(handle)) : io.discard(handle);
export const thumbnail = (handle: string) => io.thumbnail(handle);
export const clearMedia = () => io.clear();

export const transfer: Transport = async (options, signal) => {
  active(signal);
  const id = String(++nextJob);
  const cancel = () => { void io.cancel(id); };
  signal.addEventListener('abort', cancel);
  try {
    const reply = await io.request(id, options);
    if (signal.aborted && reply.handle) await discard(reply.handle);
    active(signal);
    return reply;
  } catch (error) {
    active(signal);
    const code = (error as { code?: string }).code ?? '';
    throw new ReaderError(failures[code] ?? 'network');
  } finally {
    signal.removeEventListener('abort', cancel);
  }
};
