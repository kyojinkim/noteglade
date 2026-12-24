// The storage works in the order of its calls. A command that still waits before it goes there can name a file,
// which must not be discarded before the command has reached the storage.
const early = new Set<Promise<void>>();

// Returns what ends the wait. Call it when the command is with the storage, or when it will never go there.
export function hold() {
  let end!: () => void;
  const wait = new Promise<void>(resolve => { end = resolve; });
  early.add(wait);
  return () => { early.delete(wait); end(); };
}

export async function passed() {
  while (early.size) await Promise.all(early);
}

export const waits = () => early.size > 0;
