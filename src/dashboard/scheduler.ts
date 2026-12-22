// Only one page is mounted, but work cancelled by a previous page may still be
// stopping. Keep those slots occupied until the underlying promises settle.
let running = 0;
const waiting: (() => void)[] = [];

export function schedule(scope: AbortSignal, run: (signal: AbortSignal) => Promise<unknown>, onTimeout?: () => void) {
  return new Promise<unknown>((resolve, reject) => {
    if (scope.aborted) return reject(new Error('Dashboard closed'));
    if (waiting.length >= 32) return reject(new Error('Dashboard busy'));
    const task = new AbortController();
    const timer = setTimeout(() => {
      cancel('Dashboard timed out');
      onTimeout?.();
    }, 14000);

    function cleanup() {
      clearTimeout(timer);
      scope.removeEventListener('abort', close);
    }
    function close() { cancel('Dashboard closed'); }
    function cancel(message: string) {
      cleanup();
      const index = waiting.indexOf(start);
      if (index !== -1) waiting.splice(index, 1);
      task.abort();
      reject(new Error(message));
    }
    function start() {
      running++;
      void run(task.signal).then(resolve, reject).finally(() => {
        cleanup();
        running--;
        waiting.shift()?.();
      });
    }
    scope.addEventListener('abort', close);
    if (running < 4) start();
    else waiting.push(start);
  });
}
