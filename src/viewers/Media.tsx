import { useAndroidBack } from '../screens/androidBack';
import { requireNativeView } from 'expo';
import { useContext, useEffect, useEffectEvent, useRef, useState, type Ref } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View, type ViewProps } from 'react-native';
import { discard, thumbnail } from '../platform/io';
import { mediaKind, openMedia } from '../reader/files';
import { parent, type Catalog, type Entry } from '../server/catalog';
import { problem, ReaderError, refusing, unusable, type Client } from '../server/client';
import { PATIENCE, RETRY } from '../server/session';
import { AttachmentOwner, CopyContext, useCopy } from '../storage/Copies';
import { beginEntryCheck } from '../storage/access';
import { authorizedAsset, cacheFile, localFile, type Access } from '../storage/downloads';
import type { StoredAsset } from '../storage/library';
import { leaf } from '../screens/library/model';
import { Notice, useUI } from '../screens/ui';
import { NativeSheet } from '../screens/Native';
import { ReaderHeader, ReaderViewport, useReaderInsets, facts, type DocumentInfo } from '../screens/ReaderHeader';
import { ExitBar, NativeBar, Options, type BarItem, type Choice } from './Controls';

interface Viewport { page: number; pages: number; percent: number; metadata: string }
interface Controls { setZoom: (scale: number) => Promise<void>; showPage: (page: number) => Promise<void> }
const Surface = requireNativeView<ViewProps & {
  handle: string;
  topInset?: number;
  ref?: Ref<Controls>;
  onViewportChange?: (event: { nativeEvent: Viewport }) => void;
}>('ReaderIO', Platform.OS === 'android' ? 'ReaderMediaView' : undefined);

interface Props {
  client: Client;
  data: Catalog;
  path: string;
  expired: () => void;
  onThumbnail?: (entry: Entry, jpeg: string) => void;
  onUnavailable?: (entry: Entry) => void;
}

export function useFile({ client, data, path, expired, onUnavailable }: Props, existing?: string) {
  const copies = useContext(CopyContext);
  const access = copies?.access;
  const owner = useContext(AttachmentOwner);
  const entry = data.entries.find(item => item.kind === 'file' && item.path === path);
  const [asset, setAsset] = useState<StoredAsset>();
  const [handle, setHandle] = useState<string>();
  const [error, setError] = useState<string>();
  const [kept, setKept] = useState(false);
  const [retry, change] = useState(0);
  const sessionExpired = useEffectEvent(expired);
  const hold = useEffectEvent((reason: ReaderError) => {
    // Standalone Markdown images have no file entry. Forward an explicit
    // attachment denial through the parent so only that blob is revoked.
    if (entry) copies?.failed(entry, reason);
    else if (owner && (reason.revokedBlob || reason.confirmed)) copies?.failed(owner, reason);
  });
  const waiting = useEffectEvent(() => { if (entry) copies?.waiting(entry); });
  const digestIn = useEffectEvent((holder: Entry) => copies?.items
    .find(item => item.entry.kind === holder.kind && item.entry.id === holder.id)?.assets.find(item => item.path === path)?.digest);
  // Changes elsewhere in the vault must not reload a file that is already open.
  const latest = useEffectEvent(() => ({ access, data }));
  const lease = access?.lease, local = !!access?.offline;
  const unavailable = useEffectEvent(() => {
    const file = data.entries.find(item => item.kind === 'file' && item.path === path);
    if (file) onUnavailable?.(file);
  });

  useEffect(() => {
    // An enlarged inline image borrows its existing protected file.
    if (existing) return;
    const controller = new AbortController();
    const { signal } = controller;
    let current: string | undefined, digest: string | undefined, keptDigest: string | undefined, refused = false;
    let latestAsset: StoredAsset | undefined;
    // A listed file can have a copy of its own, or one with the note that shows it.
    async function stored({ scope, lease }: Access) {
      let failure = new ReaderError('offline');
      for (const holder of [entry, owner]) {
        if (!holder) continue;
        const guard = beginEntryCheck(lease, holder), digest = digestIn(holder);
        try {
          const handle = await localFile(scope, holder, path);
          if (guard.available()) return { handle, digest };
          void discard(handle);
        } catch (error) { failure = problem(error); }
      }
      throw failure;
    }
    async function load() {
      const { access, data } = latest();
      if (!access) return openMedia(client, data, path, signal);
      if (access.offline) {
        return (await stored(access)).handle;
      }
      const fresh = await authorizedAsset(access, path, signal);
      if (!signal.aborted) {
        ({ digest } = fresh);
        latestAsset = fresh;
        void cacheFile(access, fresh).catch(() => {});
      }
      return fresh.handle;
    }
    // Until the server answers, the copy on this phone stands in for the file.
    async function keep() {
      const { access } = latest();
      if (current || !access || access.offline) return !!current;
      const copy = await stored(access).catch(() => undefined);
      if (!copy) return !!current;
      if (current || refused || signal.aborted) {
        void discard(copy.handle);
        return !!current;
      }
      current = copy.handle;
      keptDigest = copy.digest;
      setHandle(current);
      setKept(true);
      return true;
    }
    let slow: ReturnType<typeof setTimeout>, again: ReturnType<typeof setTimeout>;
    function read() {
      const since = Date.now();
      slow = setTimeout(() => {
        // A large file takes long from a server that is there.
        if (client.heard < since) waiting();
        void keep();
      }, PATIENCE);
      load().then(value => {
        if (signal.aborted) { void discard(value); return; }
        setKept(false);
        // The same file is already open. Do not send its reader back to the first page.
        const same = current && digest === keptDigest;
        const spare = same ? value : current;
        if (!same) {
          current = value;
          setHandle(value);
        }
        setAsset(latestAsset && { ...latestAsset, handle: current });
        if (spare) void discard(spare);
      }).catch(async e => {
        if (signal.aborted) return;
        const reason = problem(e);
        if (reason.kind === 'session') sessionExpired();
        else {
          if (reason.kind !== 'pending') hold(reason);
          // Only a refusal closes a saved copy.
          if (refusing(reason)) {
            refused = true;
            setKept(false);
            setHandle(undefined);
            if (current) void discard(current);
            current = undefined;
            unavailable();
          } else if (await keep() || signal.aborted) {
            if (!signal.aborted && !unusable(reason)) again = setTimeout(read, RETRY);
            return;
          }
          setError(reason.message);
        }
      }).finally(() => clearTimeout(slow));
    }
    read();
    return () => {
      clearTimeout(slow);
      clearTimeout(again);
      controller.abort();
      if (current) void discard(current);
    };
  }, [client, path, existing, retry, lease, local, entry, owner]);

  function reload() {
    setError(undefined);
    setHandle(undefined);
    setAsset(undefined);
    setKept(false);
    change(n => n + 1);
  }
  return { error, handle: existing ?? handle, reload, asset, kept, offline: !!access?.offline };
}

interface FullScreenProps extends Props {
  name: string;
  close: () => void;
  handle?: string;
  caption?: string;
  onRead?: (entry: Entry) => void;
  // The current page of a PDF.
  start?: number;
  moved?: (page: number) => void;
}

export function FullScreen({ name, close, handle: existing, caption, onRead, start, moved, ...props }: FullScreenProps) {
  const { c, s } = useUI();
  const { error, handle, reload, asset, kept, offline } = useFile(props, existing);
  const [full, expand] = useState(false);
  const insets = useReaderInsets(full);
  const [sheet, show] = useState<'options' | 'pages'>();
  const [viewport, setViewport] = useState<Viewport>();
  const surface = useRef<Controls>(null);
  // Another file starts at its first page. Go back to the page that was open.
  const [open, setOpen] = useState(handle);
  if (open !== handle) {
    setOpen(handle);
    setViewport(undefined);
  }
  useAndroidBack(true, () => {
    if (full) expand(false);
    else close();
  });
  const isPDF = mediaKind(props.path) === 'pdf';
  const entry = props.data.entries.find(item => item.kind === 'file' && item.path === props.path);
  const didRead = useEffectEvent(() => { if (entry) onRead?.(entry); });
  useEffect(() => { if (handle) didRead(); }, [handle]);
  const onThumbnail = props.onThumbnail;
  useEffect(() => {
    if (!handle || !entry || !onThumbnail) return;
    let disposed = false;
    void thumbnail(handle).then(jpeg => {
      if (jpeg && !disposed) onThumbnail(entry, jpeg);
    }).catch(() => { /* Keep the type icon if the file closes during decoding. */ });
    return () => { disposed = true; };
  }, [handle, entry, onThumbnail]);

  const { percent, page, pages, metadata } = viewport ?? { percent: 100, page: 0, pages: 0, metadata: '' };
  const setZoom = (scale: number) => { void surface.current?.setZoom(scale).catch(() => {}); };
  const go = (n: number) => { void surface.current?.showPage(n).catch(() => {}); };
  function follow(next: Viewport) {
    setViewport(next);
    if (!next.pages) return;
    if (!viewport && start && start > 1 && start <= next.pages) go(start);
    else moved?.(next.page);
  }
  const save = useCopy(entry, asset);
  const scope = leaf(parent(props.path)) || 'Vault root';
  const info: DocumentInfo = {
    path: props.path, facts: facts(isPDF ? 'PDF' : 'Image', offline, save?.saved, metadata), offline, saved: !!save?.saved,
  };
  const choices: Choice[] = [];
  const again = () => { setViewport(undefined); reload(); };
  if (!existing && !offline && (handle || error)) choices.push({ label: 'Refresh', icon: 'arrow.clockwise', action: again });
  if (save) choices.push(save);

  const paging: BarItem[] = pages ? [
    { id: 'previous', label: 'Previous page', icon: 'chevron.left', disabled: page <= 1 },
    { id: 'pages', label: 'Page ' + page + ' of ' + pages + '. Choose page', text: page + ' / ' + pages },
    { id: 'next', label: 'Next page', icon: 'chevron.right', disabled: page >= pages },
  ] : [];
  const zoom: BarItem[] = handle ? [
    { id: 'out', label: 'Zoom out', icon: 'minus', disabled: percent <= 100 },
    { id: 'fit', label: 'Fit to screen', text: percent === 100 ? '1×' : percent + '%', value: percent + '%' },
    { id: 'in', label: 'Zoom in', icon: 'plus', disabled: percent >= 500 },
  ] : [];
  const groups = [paging, zoom];
  function act(id: string) {
    switch (id) {
      case 'previous': if (page > 1) go(page - 1); break;
      case 'next': if (page < pages) go(page + 1); break;
      case 'pages': show('pages'); break;
      case 'out': setZoom(percent / 150); break;
      case 'fit': setZoom(1); break;
      case 'in': setZoom(percent * 1.5 / 100); break;
    }
  }

  return <View accessibilityViewIsModal style={[StyleSheet.absoluteFill, s.page, { paddingBottom: insets.edge }]}
    onAccessibilityEscape={sheet ? () => show(undefined) : full ? () => expand(false) : close}>
    <View style={s.flex}>
      <ReaderViewport {...insets} header={!full && <ReaderHeader mode="document" title={name} statusInset={insets.statusInset}
        detail={offline ? 'Offline' : kept ? 'Saved copy' : save?.status ? scope + ' · ' + save.status : scope} info={info}
        back={close} full={() => expand(true)} options={() => show('options')} />}>
      {error ? <View style={[s.middle, { paddingTop: insets.inset }]}><Notice text={error} retry={again} /></View> :
        !handle ? <ActivityIndicator style={s.flex} color={c.blue} /> :
          <Surface key={handle} handle={handle} topInset={insets.inset} ref={surface} style={[s.flex, { backgroundColor: isPDF ? c.wash : '#101114' }]}
            onViewportChange={({ nativeEvent }) => follow(nativeEvent)} />}
      </ReaderViewport>
      {!full && !isPDF && !!(caption || metadata) && <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
        {!!caption && <Text numberOfLines={3} style={s.text}>{caption}</Text>}
        {!!metadata && <Text style={[s.small, { marginTop: 4 }]}>{metadata}</Text>}
      </View>}
      {full ? <ExitBar leave={() => expand(false)} /> : <NativeBar groups={groups} act={act} />}
    </View>
    {sheet === 'options' && <Options title={name} info={info} choices={choices} close={() => show(undefined)} />}
    {sheet === 'pages' && <NativeSheet page={{ kind: 'pages', count: pages, current: page }} act={(action, value) => {
      show(undefined);
      const next = Number(value);
      if (action === 'page' && next >= 1 && next <= pages) go(next);
    }} />}
  </View>;
}
