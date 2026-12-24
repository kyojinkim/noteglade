import { requireNativeView } from 'expo';
import { useLayoutEffect, useRef, type Ref } from 'react';
import type { ViewProps } from 'react-native';
import type { PageAsset } from '../storage/downloads';

interface DocumentProps {
  path: string;
  html: string;
  fit: boolean;
  // The page reserves these bar heights inside its own scrolling content.
  topInset?: number;
  bottomInset?: number;
  // Where the page starts. Later changes don't move it. React Native reads
  // a property named "start" as a margin.
  startAt?: number;
}

interface Props extends DocumentProps {
  onAsset: (path: string, signal: AbortSignal) => Promise<PageAsset>;
  onRequest: (method: string, params: unknown) => Promise<unknown>;
  onError: (message: string) => void;
  onMove?: (position: number) => void;
}

interface Controls {
  reply: (id: string, json: string) => Promise<void>;
  supply: (id: string, mime: string, base64: string) => Promise<void>;
}

type Event<T> = (event: { nativeEvent: T }) => void;
const Native = requireNativeView<ViewProps & DocumentProps & {
  ref?: Ref<Controls>;
  onCommand: Event<{ id: string; request: string }>;
  onResource: Event<{ id: string; path: string }>;
  onCancel: Event<{ id: string }>;
  onFailure: Event<{ message: string }>;
  onPosition: Event<{ y: number }>;
}>('DashboardView');

// Viewer remounts this component for each session, page revision and connectivity
// change. Only the native lease knows how to route a reply to the original frame.
export function Surface({ onAsset, onRequest, onError, onMove, ...document }: Props) {
  const view = useRef<Controls>(null);
  // A saved file can stand in while its request goes on. The request ends with the page.
  const requests = useRef(new Map<string, AbortController>());
  useLayoutEffect(() => {
    const { current } = requests;
    return () => {
      for (const controller of current.values()) controller.abort();
      current.clear();
    };
  }, [document.html, document.path]);

  async function command(id: string, request: string) {
    const target = view.current;
    if (!target) return;
    let json: string;
    try {
      const { method, params } = JSON.parse(request);
      const result = await onRequest(method, params);
      json = JSON.stringify({ result: result ?? null });
    } catch (error) {
      json = JSON.stringify({ error: error instanceof Error ? error.message : 'Request unavailable' });
    }
    if (view.current === target) {
      await target.reply(id, json).catch(() => {
        if (view.current === target) onError('Dashboard disconnected.');
      });
    }
  }

  async function resource(id: string, path: string) {
    const target = view.current;
    if (!target) return;
    const controller = new AbortController();
    requests.current.set(id, controller);
    let asset: PageAsset;
    try {
      asset = await onAsset(path, controller.signal);
    } catch {
      // Fail only the missing or unauthorized subresource, never the entire page.
      asset = { mime: '', base64: '' };
    }
    const done = () => { if (requests.current.get(id) === controller) requests.current.delete(id); };
    if (asset.rest) void asset.rest.finally(done);
    else done();
    if (!controller.signal.aborted && view.current === target) {
      await target.supply(id, asset.mime, asset.base64).catch(() => {
        if (view.current === target) onError('Dashboard disconnected.');
      });
    }
  }

  return <Native {...document} ref={view} style={{ flex: 1 }}
    onCommand={({ nativeEvent: e }) => void command(e.id, e.request)}
    onResource={({ nativeEvent: e }) => void resource(e.id, e.path)}
    onCancel={({ nativeEvent }) => requests.current.get(nativeEvent.id)?.abort()}
    onPosition={({ nativeEvent }) => onMove?.(nativeEvent.y)}
    onFailure={({ nativeEvent }) => onError(nativeEvent.message)} />;
}
