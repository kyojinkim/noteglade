import { useAndroidBack } from '../screens/androidBack';
import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { readNote, type Note } from '../reader/documents';
import { Viewer, type NoteAccess } from '../dashboard/Viewer';
import type { DashboardApprovals } from '../dashboard/approvals';
import { AttachmentOwner, copyOf, CopyContext, useCopy } from '../storage/Copies';
import { pageAssets } from '../storage/downloads';
import { beginEntryCheck, watchHolds } from '../storage/access';
import { putItem, readSaved } from '../storage/library';
import { mediaKind } from '../reader/files';
import { parent, type Catalog, type Entry } from '../server/catalog';
import { closing, passing, problem, ReaderError, refusing, unusable, type Client } from '../server/client';
import { PATIENCE, RETRY } from '../server/session';
import { dayOrTime, keyOf, leaf, titleOf } from '../screens/library/model';
import { Notice, useUI } from '../screens/ui';
import { ReaderHeader, ReaderViewport, useReaderInsets, facts, type DocumentInfo } from '../screens/ReaderHeader';
import { ExitBar, Options, type Choice } from './Controls';
import { FullScreen } from './Media';
import { NativeNote } from './NativeNote';
import { documentAt, targetKey, targetOf, type Target } from './links';

interface Props {
  approvals?: DashboardApprovals;
  client: Client;
  data: Catalog;
  initial: Entry;
  close: () => void;
  expired: () => void;
  home?: { fullScreen: (value: boolean) => void; bottomInset: number };
  onRead?: (entry: Entry, text?: string) => void;
  onThumbnail?: (entry: Entry, jpeg: string, blob?: string) => void;
  onUnavailable?: (entry: Entry) => void;
  canSetHome?: boolean;
  setHome?: (entry: Entry) => void;
  // Documents to open again after an app restart. A reader for another document ignores them.
  start?: Trail;
  onStarted?: () => void;
  onTrail?: (trail: Trail) => void;
}
export type Trail = { entry: Entry; position: number }[];
// The owner is the note as it was when it opened the file. A later edit of the note must not load the file again.
// `own`: the borrowed file of a note is the document that the list has at that path.
interface Attachment { target: Target; owner: Entry; handle?: string; blob?: string; kept?: boolean; own?: boolean; caption?: string }

const isPage = (path: string) => /\.html?$/i.test(path);

const sizes = { Small: 16, Default: 18, Large: 21, 'Extra large': 24 };

export function Reader(props: Props) {
  // A newly chosen Home must never inherit the previous Home's stack or loaded text.
  return <Document key={props.initial.kind + ':' + props.initial.id} {...props} />;
}

function Document({ client, data, initial, expired, close, home, onRead, onThumbnail, onUnavailable, setHome, canSetHome, approvals,
  start, onStarted, onTrail }: Props) {
  const { c, s } = useUI();
  const [opening] = useState(() => start?.[0] && keyOf(start[0].entry) === keyOf(initial) ? start : undefined);
  const [stack, setStack] = useState(() => {
    const notes = opening?.slice(1).filter(item => item.entry.kind === 'note').map(item => item.entry);
    return [initial, ...notes ?? []];
  });
  // Where each document was left, by key. Back and a restart return there.
  const [places, setPlaces] = useState<Record<string, number>>(() =>
    Object.fromEntries(opening?.map(item => [keyOf(item.entry), item.position]) ?? []));
  const current = stack[stack.length - 1]!;
  const [note, setNote] = useState<Note>();
  const [noteAccess, setNoteAccess] = useState<NoteAccess>();
  const [media, setMedia] = useState<Attachment | undefined>(() => {
    const last = opening && opening.length > 1 ? opening.at(-1)!.entry : undefined;
    return last?.kind === 'file' ? { target: targetOf(last), owner: current } : undefined;
  });
  const [retry, refresh] = useState(0);
  const [reloads, reload] = useState(0);
  const [error, setError] = useState<string>();
  const [linkError, setLinkError] = useState<string>();
  const [loading, setLoading] = useState(true);
  // The document whose saved copy stands in for an answer of the server.
  const [kept, setKept] = useState<string>();
  // The document, in the version of the list, that the text on screen was read for.
  const [read, setRead] = useState<Entry>();
  // No answer came for this version of the document, so what is on the screen can be an older one.
  const [overdue, setOverdue] = useState<Entry>();
  // A note can show another file than the document that has its path now. Then no place or trail is kept for that document.
  const mediaEntry = media && (!media.handle || media.own) ? documentAt(data.entries, media.target) : undefined;
  const started = useEffectEvent(() => onStarted?.());
  const report = useEffectEvent((trail: Trail) => onTrail?.(trail));
  useEffect(() => {
    started();
    return () => report([]);
  }, []);
  useEffect(() => {
    report([...stack, ...mediaEntry ? [mediaEntry] : []].map(entry => ({ entry, position: places[keyOf(entry)] ?? 0 })));
  }, [stack, mediaEntry, places]);
  const moved = (entry?: Entry) => (position: number) => {
    if (entry) setPlaces(items => items[keyOf(entry)] === position ? items : { ...items, [keyOf(entry)]: position });
  };
  const restart = (entry?: Entry) => moved(entry)(0);
  const copies = useContext(CopyContext);
  const access = copies?.access;
  const offline = !!access?.offline;
  const save = useCopy(current, !loading && !error && !kept && read === current ? note : undefined);
  const copyPath = copyOf(copies?.items, current).path;
  const loadAsset = useMemo(() => access && note
    ? pageAssets(kept === current.id ? { ...access, offline: true } : access, { ...current, path: copyPath })
    : async () => { throw new ReaderError('missing'); }, [access, current, note, kept, copyPath]);
  const [size, setSize] = useState<number>(sizes.Default);
  const [fit, setFit] = useState(true);
  // Each note opens formatted.
  const [source, showSource] = useState<string>();
  const [full, expand] = useState(false);
  const [sheet, show] = useState<'size' | 'options'>();
  const [catalog, follow] = useState(data);
  if (catalog !== data) {
    // Carry the open documents over to a newer catalog. Stop at the first one that is gone.
    follow(data);
    const live = stack.map(item => data.entries.find(entry => entry.kind === item.kind && entry.id === item.id));
    const gone = live.indexOf(undefined);
    const next = (gone < 0 ? live : live.slice(0, gone)) as Entry[];
    if (next.length && (next.length < stack.length || next.some((item, i) => item !== stack[i]))) setStack(next);
    if (next.length && next.length < stack.length) {
      setNote(undefined);
      setMedia(undefined);
      setError(undefined);
      setLinkError('That note is no longer available in this vault.');
      setLoading(true);
      expand(false);
    }
  }
  const atHome = stack.length === 1 ? home : undefined;
  const insets = useReaderInsets(full, !!home && offline && !!atHome);
  const coverTabs = !!home && (!atHome || full || !!media);
  const toggleBar = useEffectEvent((hidden: boolean) => home?.fullScreen(hidden));
  useEffect(() => {
    if (!coverTabs) return;
    toggleBar(true);
    return () => toggleBar(false);
  }, [coverTabs]);

  const didRead = useEffectEvent((value: Note) => onRead?.(current, isPage(value.path) ? undefined : value.content));
  const unavailable = useEffectEvent(() => onUnavailable?.(current));
  const sessionExpired = useEffectEvent(() => expired());
  const hold = useEffectEvent((error: unknown) => copies?.failed(current, error));
  const waiting = useEffectEvent(() => copies?.waiting(current));
  // Changes elsewhere in the vault must not read an open note again.
  const latest = useEffectEvent(() => ({ access, data, copy: copyOf(copies?.items, current) }));
  const reading = useEffectEvent(() => !loading && !!note);
  const covered = useEffectEvent(() => !!note);
  const lease = access?.lease;
  useEffect(() => {
    if (current.kind !== 'note') return;
    const controller = new AbortController();
    const { signal } = controller;
    const { access, data } = latest();
    const update = reading();
    const opening = !access?.offline && !retry ? access?.takeOpening?.(current) : undefined;
    const guard = beginEntryCheck(access?.lease, current);
    let again: ReturnType<typeof setTimeout>;
    // Something readable is on screen, or the server refused it.
    let shown = update, refused = false;
    async function keep() {
      if (!access || access.offline) return false;
      const guard = beginEntryCheck(access.lease, current);
      const value = await readSaved(access.scope, latest().copy).catch(() => undefined);
      if (!value || shown || refused || signal.aborted || access.lease?.aborted || !guard.available()) return shown;
      shown = true;
      setNote(value);
      setKept(current.id);
      setError(undefined);
      setLoading(false);
      didRead(value);
      return true;
    }
    function refuse(reason: ReaderError) {
      refused = true;
      clearTimeout(again);
      setNote(undefined);
      setKept(undefined);
      setError(reason.message);
      setLoading(false);
      unavailable();
    }
    // The check of the saved copies can bring the refusal of the document that is open here.
    // During a refresh its text is only covered, so it goes too.
    const unwatch = watchHolds(access?.lease, ids => {
      if ((shown || covered()) && !refused && ids.has(keyOf(current))) refuse(new ReaderError('denied'));
    });
    const since = Date.now();
    const slow = setTimeout(() => {
      if (client.heard < since) waiting();
      setOverdue(current);
      if (!shown) void keep();
    }, PATIENCE);
    const source = access?.offline ? readSaved(access.scope, current) : opening ?? readNote(client, data, current, signal);
    source.then(value => {
      if (signal.aborted || access?.lease?.aborted) return;
      if (access && !access.offline && !opening) {
        guard.authorize();
        void putItem(access.scope, current, value.content, [], value.checkedAt, false, false).catch(() => {});
      } else guard.require();
      shown = true;
      setNote(value);
      setRead(current);
      setKept(undefined);
      setError(undefined);
      didRead(value);
    }, async e => {
      if (signal.aborted) return;
      const reason = problem(e);
      // After a refusal of the document, only the end of the session or of the membership still counts.
      if (refused && reason.kind !== 'session' && !closing(reason)) return;
      setOverdue(current);
      // Without a connection, keep showing the version that is already open.
      const later = () => { if (!access?.offline) again = setTimeout(() => refresh(n => n + 1), RETRY); };
      // The server may be gone, which the whole vault has to know.
      if (update && passing(reason)) { hold(reason); return later(); }
      if (reason.kind === 'session') {
        if (!opening) sessionExpired();
      } else {
        // The shared recheck already holds this pin and handles access failures.
        if (!opening || passing(reason)) hold(reason);
        // Only a refusal closes a saved copy.
        if (refusing(reason)) { refuse(reason); return; }
        if (shown || await keep() || signal.aborted) {
          if (!signal.aborted && !unusable(reason)) later();
          return;
        }
        setError(reason.message);
      }
    }).catch(e => {
      // An intervening access decision supersedes this result. Do not issue
      // another hold against a newer, successful retry.
      if (signal.aborted || access?.lease?.aborted) return;
      setNote(undefined);
      setKept(undefined);
      setError(problem(e).message);
    }).finally(() => {
      clearTimeout(slow);
      if (!signal.aborted) setLoading(false);
    });
    return () => {
      unwatch();
      clearTimeout(slow);
      clearTimeout(again);
      controller.abort();
    };
  }, [client, current, retry, lease, offline]);

  function prepare() {
    setFit(true);
    setLoading(true);
    setKept(undefined);
    setError(undefined);
    setLinkError(undefined);
  }

  function open(target: Target, file?: { handle?: string; blob?: string; kept?: boolean; own?: boolean }, caption?: string) {
    setLinkError(undefined);
    const entry = documentAt(data.entries, target, current);
    if (mediaKind(target.path)) {
      if (!file?.handle || file.own) restart(entry);
      setMedia({ target, owner: current, handle: file?.handle, blob: file?.blob, kept: file?.kept, own: file?.own, caption });
      return;
    }
    if (entry?.kind !== 'note') { setLinkError('This link is unavailable in this vault.'); return; }
    // A link to a heading of this note. It is open already.
    if (keyOf(entry) === keyOf(current)) return;
    prepare();
    expand(false);
    setNote(undefined);
    restart(entry);
    setStack(prev => [...prev, entry]);
  }

  function returnTo(count: number) {
    prepare();
    expand(false);
    setNote(undefined);
    setStack(prev => prev.slice(0, count));
  }

  function back() {
    if (stack.length === 1) close();
    else returnTo(stack.length - 1);
  }

  useAndroidBack(!media && current.kind === 'note' && (full || !atHome), () => {
    if (full) expand(false);
    else back();
  });
  const mediaProps = { client, data, expired, onThumbnail };
  if (current.kind === 'file') return <View style={s.page}>
    <FullScreen {...mediaProps} target={targetOf(current)} name={current.name} close={close}
      start={places[keyOf(current)]} moved={moved(current)}
      onRead={onRead} />
  </View>;

  const again = () => { prepare(); refresh(n => n + 1); reload(n => n + 1); };
  const title = titleOf(current);
  // A copy stays what it was when it was saved, also when its document has another type now.
  const html = isPage(note?.path ?? current.path);
  const scope = atHome ? data.vault.name : leaf(parent(current.path)) || 'Vault root';
  const info: DocumentInfo = {
    path: current.path, facts: facts(html ? 'HTML' : 'Note', offline, save?.saved), offline, saved: !!save?.saved,
    checked: note && dayOrTime(note.checkedAt),
  };
  // The menu closes on a tap, so the line under the title reports the download.
  const older = kept === current.id || (!!note && !loading && overdue === current && read !== current);
  const heading = offline ? 'Offline' : older ? 'Saved copy' : save?.status ? scope + ' · ' + save.status : scope;
  const bottomInset = full ? 0 : atHome ? atHome.bottomInset : insets.edge;
  const choices: Choice[] = [];
  if (html && note && !error && !loading) choices.push({
    label: fit ? 'Original size' : 'Fit to screen',
    icon: fit ? '1.magnifyingglass' : 'arrow.down.right.and.arrow.up.left', action: () => setFit(!fit),
  });
  const raw = source === current.id;
  if (!html && note?.content && !error && !loading) choices.push({
    label: raw ? 'View formatted' : 'View source', icon: raw ? 'doc.richtext' : 'chevron.left.forwardslash.chevron.right',
    action: () => showSource(raw ? undefined : current.id),
  });
  if (!html && note?.content && !error && !loading) choices.push({ label: 'Copy note', icon: 'doc.on.doc', copy: note.content });
  if (!html) choices.push({ label: 'Text size', icon: 'textformat.size', action: () => show('size') });
  if (!loading && !offline) choices.push({ label: 'Refresh', icon: 'arrow.clockwise', action: again });
  if (save) choices.push(save);
  if (noteAccess) choices.push({ label: 'Turn off note access', icon: 'shield.slash', action: noteAccess.turnOff });
  if (!atHome && setHome && canSetHome) choices.push({ label: 'Set as Home', icon: 'house', action: () => setHome(current) });
  // Leaves every linked document at once. The Back button covers a single step.
  if (stack.length > 1) choices.push(home ? { label: 'Back to Home', icon: 'arrow.uturn.backward', action: () => returnTo(1) } :
    { label: 'Back to list', icon: 'list.bullet', action: close });

  return <View style={[s.page, full && { paddingBottom: insets.edge }]}>
    {/* Keep the native hierarchy stable when an overlay changes accessibility.
        Reparenting a live WKWebView would discard its isolated document. */}
    <View collapsable={false} style={s.flex} accessibilityElementsHidden={!!media}
      onAccessibilityEscape={full ? () => expand(false) : back}>
      {!html ? <AttachmentOwner.Provider value={current}>
        <NativeNote key={current.id} client={client} data={data} expired={expired} path={note?.path ?? current.path}
          title={title} detail={heading} info={info} home={!!atHome} full={full} loading={loading} fontSize={size}
          text={note} raw={raw} error={error} linkError={linkError} topInset={insets.statusInset} open={open}
          // In full screen the page ends above the system buttons, but the exit button covers it. Home stands above them too.
          bottomInset={full ? 50 : home ? 0 : insets.edge} retry={again} reloads={reloads}
          unsaved={() => setLinkError('This item isn’t saved offline. Reconnect to try again.')}
          // An enlarged image borrows the file of its note, and closes when the note has none for it.
          changed={(target, file) => setMedia(item => !item?.handle || targetKey(item.target) !== targetKey(target) ? item :
            file?.handle ? { ...item, handle: file.handle, blob: file.blob, kept: file.kept, own: file.own } : undefined)}
          closeLinkError={() => setLinkError(undefined)} back={back}
          start={places[keyOf(current)]} moved={block => { if (!raw) moved(current)(block); }}
          expand={() => expand(true)} options={() => show('options')} />
      </AttachmentOwner.Provider> : <ReaderViewport {...insets} header={!full &&
        <ReaderHeader mode={atHome ? 'home' : 'document'} title={title} detail={heading}
        info={info} noteAccess={!!noteAccess} statusInset={insets.statusInset}
        back={atHome ? undefined : back}
        full={() => expand(true)} options={() => show('options')} />}>
      {loading ? <ActivityIndicator style={s.middle} color={c.blue} /> :
        !error && note?.content ?
          <Viewer {...mediaProps} entry={current} note={note} offline={offline || kept === current.id} approvals={approvals} loadAsset={loadAsset} open={path => open({ path })} reopen={again}
            start={places[keyOf(current)]} moved={moved(current)}
            full={full} fit={fit} topInset={insets.inset} bottomInset={bottomInset}
            onNoteAccessChange={setNoteAccess} onAccessError={(reason, entries) => {
              if (!entries) return copies?.failed(current, reason);
              for (const entry of entries) onUnavailable?.(entry);
              copies?.holdNotes(entries);
            }} /> :
          <ScrollView key={current.id} contentContainerStyle={[s.pad, { paddingTop: insets.inset, paddingBottom: bottomInset + 18 }]}>
            <Notice text={error} retry={again} />
            {!error && note && <Text style={[s.muted, { marginTop: 30 }]}>This page is empty.</Text>}
          </ScrollView>}
      </ReaderViewport>}
      {full && <ExitBar leave={() => expand(false)} />}
    </View>
    {sheet === 'size' && <Options title="Text size" close={() => show(undefined)}
      choices={Object.entries(sizes).map(([label, fontSize]) => ({
        label, fontSize, selected: size === fontSize, action: () => setSize(fontSize),
      }))} />}
    {sheet === 'options' && <Options title={title} info={info} choices={choices} close={() => show(undefined)} />}
    {media && <AttachmentOwner.Provider value={media.owner}>
      <FullScreen {...mediaProps} target={media.target} handle={media.handle} blob={media.blob} foreign={!!media.handle && !media.own} saved={media.kept} caption={media.caption} name={leaf(media.target.path)} close={() => setMedia(undefined)}
        start={mediaEntry && places[keyOf(mediaEntry)]} moved={moved(mediaEntry)}
        onRead={onRead} />
    </AttachmentOwner.Provider>}
  </View>;
}
