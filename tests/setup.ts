import { TextDecoder, TextEncoder } from 'node:util';

Object.assign(globalThis, { TextEncoder, TextDecoder });

jest.mock('expo-crypto', () => {
  const { createHash, webcrypto } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (algorithm: string, input: string) =>
      createHash(algorithm).update(input).digest('hex'),
  };
});

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true), setOptions: jest.fn(), hide: jest.fn(),
}));

// Every native view and module of this app has one stand-in, in native.tsx.
jest.mock('expo', () => jest.requireActual('./native').expo);
