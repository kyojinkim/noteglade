// The storage works in the order of its calls. A command that still waits before it goes there can name a file,
// which must not be discarded before the command has reached the storage.
const early = new Set<Promise<void>>();
let last: Promise<void> | undefined;

// `turn`: the commands before this one are with the storage. Call `sent` when this one is there too, or when it will
// never go there.
export function hold() {
  let end!: () => void;
  const turn = last, wait = new Promise<void>(resolve => { end = resolve; });
  early.add(wait);
  last = wait;
  return { turn, sent() { early.delete(wait); end(); } };
}

export async function passed() {
  while (early.size) await Promise.all(early);
}

export const waits = () => early.size > 0;
