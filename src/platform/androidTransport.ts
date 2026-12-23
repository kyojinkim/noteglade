import { fetch } from 'expo/fetch';
import { active, ReaderError, type Transport } from '../server/client';

// Keep credentials scoped to the original request. The shared client handles 3xx.
export const androidTransport: Transport = async (options, signal) => {
  active(signal);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel);
  const timeout = setTimeout(cancel, 30000);
  try {
    const response = await fetch(options.url, {
      signal: controller.signal, credentials: 'omit', redirect: 'manual',
      method: options.body ? 'POST' : 'GET', body: options.body,
      headers: {
        ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(!options.compressListing ? { 'Accept-Encoding': 'identity' } : {}),
      },
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (reader) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > options.limit) {
        controller.abort();
        // Only a proxy sends an error page of this size.
        throw new ReaderError(response.status === 200 ? 'limit' : 'network');
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return { bytes, headers, status: response.status };
  } catch (error) {
    active(signal);
    if (error instanceof ReaderError) throw error;
    throw new ReaderError(controller.signal.aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
};
