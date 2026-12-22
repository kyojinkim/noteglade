const HOUR = 60 * 60 * 1000;

// How long a later start still returns to the last place. After that it opens Home.
export const returnLimits = {
  never: { label: 'Never', age: -1 },
  '1h': { label: 'For 1 hour', age: HOUR },
  '8h': { label: 'For 8 hours', age: 8 * HOUR },
  '1d': { label: 'For 1 day', age: 24 * HOUR },
  always: { label: 'Always', age: Infinity },
} as const;
export type ReturnLimit = keyof typeof returnLimits;
export const DEFAULT_LIMIT: ReturnLimit = '8h';

export const isReturnLimit = (value: unknown): value is ReturnLimit =>
  typeof value === 'string' && Object.hasOwn(returnLimits, value);
