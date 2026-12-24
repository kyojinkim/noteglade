import { useAndroidBack } from '../screens/androidBack';
import { requireNativeView } from 'expo';
import { useContext, useEffect, useEffectEvent, useRef, useState, type Ref, type RefObject } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View, type ViewProps } from 'react-native';
import { discard, thumbnail } from '../platform/io';
import { mediaKind, openMedia } from '../reader/files';
import { parent, type Catalog, type Entry } from '../server/catalog';
import { closing, problem, ReaderError, refusing, unusable, type Client } from '../server/client';
import { PATIENCE, RETRY } from '../server/session';
import { AttachmentOwner, copyOf, CopyContext, useCopy } from '../storage/Copies';
import { versionKeys, watchHolds } from '../storage/access';
import { authorizedAsset, cacheFile, localFile, type Access } from '../storage/downloads';
import type { StoredAsset } from '../storage/library';
import { keyOf, leaf } from '../screens/library/model';
import { Notice, useUI } from '../screens/ui';
import { NativeSheet } from '../screens/Native';
import { ReaderHeader, ReaderViewport, useReaderInsets, facts, type DocumentInfo } from '../screens/ReaderHeader';
import { ExitBar, NativeBar, Options, type BarItem, type Choice } from './Controls';
import { assetOf, documentAt, standsIn, targetKey, targetOf, type Target } from './links';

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
  target: Target;
  expired: () => void;
  // The blob is the version of the file that the picture was made from.
  onThumbnail?: (entry: Entry, jpeg: string, blob?: string) => void;
}

// The file on screen, and the saved document that it came from or the version in the list that it was read for.
interface Shown { handle: string; blob?: string; file?: string; digest?: string; asset?: StoredAsset; holder?: Entry; version?: Entry; lease?: AbortSignal }
function drop(screen: RefObject<Shown | undefined>) {
  if (screen.current) void discard(screen.current.handle);
  screen.current = undefined;
}

// An image inside a note belongs to that version of the note. Anything else is a document of its own.
interface Inline { reloads: number }

export function useFile({ client, data, target, expired }: Props, existing?: string, inline?: Inline) {
  const copies = useContext(CopyContext);
  const access = copies?.access;
  const owner = useContext(AttachmentOwner);
  const entry = documentAt(data.entries, target);
  const [asset, setAsset] = useState<{ value: StoredAsset; entry?: Entry }>();
  const [file, setFile] = useState<Shown>();
  const [error, setError] = useState<string>();
  const [kept, setKept] = useState(false);
  const [retry, change] = useState(0);
  const sessionExpired = useEffectEvent(expired);
  const hold = useEffectEvent((reason: ReaderError) => {
    // Standalone Markdown images have no file entry. Forward an explicit
    // attachment denial through the parent so only that blob is revoked.
    if (entry) copies?.failed(entry, reason);
    else if (owner && (reason.revokedBlob || closing(reason))) copies?.failed(owner, reason);
  });
  const waiting = useEffectEvent(() => { if (entry) copies?.waiting(entry); });
  // Changes elsewhere in the vault must not reload a file that is already open.
  const latest = useEffectEvent(() => ({ access, data, target, items: copies?.items, inside: !!inline, holders: inline ? [owner, entry] : [entry, owner] }));
  const lease = access?.lease, local = !!access?.offline;

  // The file on screen stays open while a newer version is on its way. The lease is that of the answer it came with.
  const screen = useRef<Shown>(undefined);
  const key = targetKey(entry ? targetOf(entry) : target);
  useEffect(() => () => {
    drop(screen);
    setFile(undefined);
  }, [key]);

  useEffect(() => {
    // An enlarged inline image borrows its existing protected file.
    if (existing) return;
    const controller = new AbortController();
    const { signal } = controller;
    let refused = false;
    // A note is saved with the version of a file that belongs to it. A listed file can also have a copy of
    // its own. The copy of the note can hold another file at this path.
    async function stored(access: Access): Promise<Shown> {
      const { items, holders, target, data, inside } = latest();
      let failure = new ReaderError('offline');
      for (const holder of holders) {
        // Without a connection an image of a note is only the one that the note was saved with.
        if (!holder || (inside && access.offline && owner && holder !== owner)) continue;
        const copy = copyOf(items, holder), assets = items?.find(item => keyOf(item.entry) === keyOf(holder))?.assets ?? [];
        // An image of a note is kept at the path that the text names. A linked file is kept under its ID.
        const path = holder === entry ? copy.path : inside ? target.path : assetOf(assets, target)?.path ?? target.path;
        try {
          const file = await localFile(access, copy, path);
          // Without a connection a note shows the images that it was saved with.
          const same = (inside && holder === owner && access.offline) || !target.id || !file.file || target.id === 'file:' + file.file;
          // With a connection the file of a note stands in for the one on the server, which can be another one.
          if (same && (access.offline || holder === entry || standsIn(file, target, data.entries))) return { ...file, holder };
          void discard(file.handle);
        } catch (error) { failure = problem(error); }
      }
      throw failure;
    }
    async function load(): Promise<Shown> {
      const { access, data, target } = latest();
      if (!access) return { handle: await openMedia(client, data, target.path, signal) };
      if (access.offline) return stored(access);
      const fresh = await authorizedAsset(access, target, signal);
      if (!signal.aborted) void cacheFile(access, fresh).catch(() => {});
      return { ...fresh, asset: fresh, lease, version: entry };
    }
    // Until the server answers, the copy on this phone stands in for the file.
    async function keep() {
      const { access } = latest();
      if (!access || access.offline) return !!screen.current;
      if (!screen.current) {
        const copy = await stored(access).catch(() => undefined);
        if (copy && (screen.current || refused || signal.aborted)) void discard(copy.handle);
        else if (copy) {
          screen.current = copy;
          setFile(copy);
          setError(undefined);
        }
      }
      if (screen.current && !signal.aborted) setKept(!lease || screen.current.lease !== lease || screen.current.version !== entry);
      return !!screen.current;
    }
    let slow: ReturnType<typeof setTimeout>, again: ReturnType<typeof setTimeout>;
    function refuse(reason: ReaderError) {
      refused = true;
      clearTimeout(again);
      setKept(false);
      setFile(undefined);
      setAsset(undefined);
      drop(screen);
      setError(reason.message);
    }
    // Another request can bring the refusal of the file that is open here.
    const unwatch = watchHolds(lease, ids => {
      const shown = screen.current;
      if (!shown) return;
      const keys = [entry, shown.holder].flatMap(item => item ? [keyOf(item)] : []);
      if (shown.blob) keys.push(...versionKeys({ ...shown, blob: shown.blob }));
      if (keys.some(key => ids.has(key))) refuse(new ReaderError('denied'));
    });
    function read() {
      const since = Date.now();
      slow = setTimeout(() => {
        // A large file takes long from a server that is there.
        if (client.heard < since) waiting();
        void keep();
      }, PATIENCE);
      load().then(value => {
        if (signal.aborted) { void discard(value.handle); return; }
        const last = screen.current;
        // The same file is already open. Do not send its reader back to the first page.
        const same = last && value.digest && last.digest === value.digest;
        const handle = same ? last.handle : value.handle;
        screen.current = { ...value, handle };
        setFile(screen.current);
        setKept(false);
        setError(undefined);
        setAsset(local || !value.asset ? undefined : { value: { ...value.asset, handle }, entry });
        if (last) void discard(same ? value.handle : last.handle);
      }).catch(async e => {
        if (signal.aborted) return;
        const reason = problem(e);
        if (reason.kind === 'session') sessionExpired();
        else {
          if (reason.kind !== 'pending') hold(reason);
          // Only a refusal closes a saved copy. That of one version leaves another one readable. The hold has closed
          // the file if it is that version.
          if (refusing(reason) && !reason.revokedBlob) { refuse(reason); return; }
          if (refused) return;
          if (await keep() || signal.aborted) {
            // The server gives this version to nobody. A reload asks for the one that it has then.
            if (!signal.aborted && !local && !unusable(reason) && !reason.revokedBlob) again = setTimeout(read, RETRY);
            return;
          }
          setError(reason.message);
        }
      }).finally(() => clearTimeout(slow));
    }
    read();
    return () => {
      unwatch();
      clearTimeout(slow);
      clearTimeout(again);
      controller.abort();
    };
  }, [client, key, existing, retry, lease, local, entry, owner, inline?.reloads]);

  function reload() {
    drop(screen);
    setError(undefined);
    setFile(undefined);
    setAsset(undefined);
    setKept(false);
    change(n => n + 1);
  }
  // After an edit in the list, the file on screen is not the version to save.
  // Whether the file on screen is the document that the list has there: the answer of the server for it, its own copy,
  // or a file that a note was saved with under its ID.
  const from = file?.version ?? (file?.holder?.kind === 'file' ? file.holder : undefined);
  const own = !!entry && !!file && (from ? keyOf(from) === keyOf(entry) : entry.kind === 'file' && file.file === entry.id);
  return { error, own, handle: existing ?? file?.handle, blob: file?.blob, reload, asset: asset?.entry === entry ? asset?.value : undefined, kept, offline: !!access?.offline };
}

interface FullScreenProps extends Props {
  name: string;
  close: () => void;
  // An enlarged image follows the file of its note.
  handle?: string;
  // That file is not known to be the document that the list has at its path.
  foreign?: boolean;
  blob?: string;
  saved?: boolean;
  caption?: string;
  onRead?: (entry: Entry) => void;
  // The current page of a PDF.
  start?: number;
  moved?: (page: number) => void;
}

export function FullScreen({ name, close, handle: existing, blob: existingBlob, foreign, saved, caption, onRead, start, moved, ...props }: FullScreenProps) {
  const { c, s } = useUI();
  const { error, handle, blob = existingBlob, reload, asset, kept, offline } = useFile(props, existing);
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
  const listed = documentAt(props.data.entries, props.target), path = listed?.path ?? props.target.path;
  // What is read, pictured and saved here is the document. Another file that a note shows at its path is not.
  const entry = foreign ? undefined : listed;
  const isPDF = mediaKind(path) === 'pdf';
  const didRead = useEffectEvent(() => { if (entry) onRead?.(entry); });
  useEffect(() => { if (handle) didRead(); }, [handle]);
  const onThumbnail = props.onThumbnail;
  useEffect(() => {
    if (!handle || !entry || !onThumbnail) return;
    let disposed = false;
    void thumbnail(handle).then(jpeg => {
      if (jpeg && !disposed) onThumbnail(entry, jpeg, blob);
    }).catch(() => { /* Keep the type icon if the file closes during decoding. */ });
    return () => { disposed = true; };
  }, [handle, blob, entry, onThumbnail]);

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
  const scope = leaf(parent(path)) || 'Vault root';
  const info: DocumentInfo = {
    path, facts: facts(isPDF ? 'PDF' : 'Image', offline, save?.saved, metadata), offline, saved: !!save?.saved,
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
        detail={offline ? 'Offline' : kept || saved ? 'Saved copy' : save?.status ? scope + ' · ' + save.status : scope} info={info}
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
