import { Platform } from 'react-native';
import { NativeScreen } from '../screens/Native';
import { requireNativeView } from 'expo';
import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Appearance, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View, type ViewProps } from 'react-native';
import type { Note } from '../reader/documents';
import { Action, Icon, useUI } from '../screens/ui';
import type { Catalog, Entry } from '../server/catalog';
import { active as checkActive, closing, problem, ReaderError, refusing, type Client } from '../server/client';
import { watchHolds } from '../storage/access';
import { CopyContext } from '../storage/Copies';
import type { PageAsset, PageFiles } from '../storage/downloads';
import type { DashboardApprovals, PageApproval } from './approvals';
import { Bridge, type Host, type Permission } from './bridge';
import { Surface } from './Surface';

type NoteDecision = 'allow' | 'deny' | 'dismiss';
export type NoteAccess = { turnOff: () => void };

const ConsentSheet = requireNativeView<ViewProps & {
  document: string; vault: string;
  onDecision: (event: { nativeEvent: { decision: NoteDecision } }) => void;
}>('ReaderIO', 'ReaderConsentView');

interface ViewerProps {
  approvals?: DashboardApprovals;
  client: Client;
  data: Catalog;
  entry: Entry;
  note: Note;
  offline: boolean;
  open: (path: string) => void;
  reopen: () => void;
  expired: () => void;
  onAccessError?: Host['onAccessError'];
  onNoteAccessChange?: (access: NoteAccess | undefined) => void;
  loadAsset: (path: string, signal: AbortSignal, page?: PageFiles) => Promise<PageAsset>;
  full: boolean;
  fit: boolean;
  topInset?: number;
  bottomInset?: number;
  start?: number;
  moved?: (position: number) => void;
}

// The full-screen bar and scale setting can change without remounting the page.
// A new client or page version always discards its DOM and widget state. So does
// an added, moved or removed item, because the page resolves notes in a fixed catalog.
// Listings have no fixed order.
function samePlaces(a: Entry[], b: Entry[]) {
  if (a === b) return true;
  const place = ({ kind, id, path }: Entry) => kind + ':' + id + ':' + path;
  const places = new Set(a.map(place));
  return a.length === b.length && b.every(item => places.has(place(item)));
}

export function Viewer(props: ViewerProps) {
  const { client, data, entry, note, offline, approvals } = props;
  // The list can name a newer version before its body is here. The page on screen
  // is the version of the body, so it stays until that body comes.
  const [scope, setScope] = useState({ client, approvals, entries: data.entries, note, entry, revision: 0 });
  const read = note.content !== scope.note.content || note.checkedAt !== scope.note.checkedAt;
  if (read || client !== scope.client || !samePlaces(data.entries, scope.entries) || approvals !== scope.approvals) {
    // Only a body that was read says which version it is.
    const version = read || entry.id !== scope.entry.id || entry.path !== scope.entry.path ? entry : scope.entry;
    setScope({ client, approvals, entries: data.entries, note, entry: version, revision: scope.revision + 1 });
  }
  const shown = entry.id === scope.entry.id && entry.path === scope.entry.path ? scope.entry : entry;
  const key = JSON.stringify([scope.revision, data.vault.id, entry.id, entry.path, offline]);
  return <Page key={key} {...props} entry={shown} />;
}

function Page(props: ViewerProps) {
  const { s, c } = useUI();
  const { note, topInset = 0, bottomInset = 0 } = props;
  const [status, setStatus] = useState<'active' | 'denied' | 'source' | 'network' | 'access'>('active');
  return <View collapsable={false} style={s.page}>
    {status === 'source' ?
      <ScrollView contentContainerStyle={[s.pad, { paddingTop: topInset + 14, paddingBottom: bottomInset + 18, gap: 10 }]}>
        <Text style={s.text}>HTML source preview</Text>
        <Text style={s.muted}>The interactive preview couldn’t open safely. Scripts are off.</Text>
        <Text selectable style={[styles.source, { color: c.text }]}>{note.content}</Text>
      </ScrollView> :
      status === 'access' || status === 'network' ?
        <View style={[s.middle, { paddingTop: topInset, paddingBottom: bottomInset, gap: 10 }]}>
          <Icon name={status === 'access' ? 'lock' : 'wifi.slash'} size={28} />
          <Text accessibilityRole="alert" style={s.text}>Dashboard paused</Text>
          <Text style={s.muted}>{status === 'access' ? 'Access or the page has changed. Refresh to check again.' :
            'The server couldn’t be reached. Refresh when you’re connected.'}</Text>
        </View> :
        <Interactive key={status} {...props} denied={status === 'denied'} stop={setStatus} />}
  </View>;
}

function Interactive({ client, data, entry, note, offline, full, fit, open, reopen, expired, onAccessError,
  onNoteAccessChange, loadAsset, denied, stop, approvals, topInset = 0, bottomInset = 0, start, moved }: ViewerProps & {
  denied: boolean;
  stop: (reason: 'source' | 'network' | 'access' | 'denied') => void;
}) {
  const { s, c } = useUI();
  const [access, setAccess] = useState<Permission>(denied ? 'denied' : 'initial');
  const [confirmed, setConfirmed] = useState(false);
  const [link, setLink] = useState<string>();
  const [message, setNotice] = useState(denied ? 'Note access turned off.' : '');
  // Files of this page that came from its saved copy.
  const [old, setOld] = useState<string[]>([]);
  const [seen, setSeen] = useState<string[]>([]);
  // What the server can refuse about its files.
  const given = useRef(new Set<string>());
  const stale = !offline && old.some(path => !seen.includes(path));
  const notice = [message, stale && 'Some page files are saved copies and may be old.'].filter(Boolean).join(' ');
  const bridge = useRef<Bridge | null>(null);
  const store = !offline && !denied ? approvals : undefined;
  const [approval, prepare] = useState<PageApproval | null | undefined>(store ? undefined : null);
  const copies = useContext(CopyContext);
  const callbacks = useRef({ open, expired, onAccessError, listed: copies?.listed });
  useLayoutEffect(() => {
    callbacks.current = { open, expired, onAccessError, listed: copies?.listed };
  }, [open, expired, onAccessError, copies?.listed]);
  // The page key pins this catalog. The bridge checks current permissions against
  // live server listings, independently of any later library renders.
  const [scope] = useState({ client, data, entry, offline });
  useLayoutEffect(() => {
    if (!store) return;
    const controller = new AbortController();
    const unwatch = store.watch(id => {
      if (id !== scope.entry.id) return;
      controller.abort();
      bridge.current?.close();
      bridge.current = null;
      stop('denied');
    });
    store.load(scope.entry, note.content, controller.signal).then(page => {
      if (!controller.signal.aborted) prepare(page);
    }, () => {
      // Without a verifiable fingerprint, ask for this page only.
      if (!controller.signal.aborted) prepare(null);
    });
    return () => { controller.abort(); unwatch(); };
  }, [store, scope, note.content, stop]);
  useLayoutEffect(() => {
    if (approval === undefined) return;
    const host = new Bridge({
      ...scope,
      open: path => callbacks.current.open(path),
      expired: () => callbacks.current.expired(),
      listed: notes => callbacks.current.listed?.(notes),
      onAccessError: (error, entries) => callbacks.current.onAccessError?.(error, entries),
      platform: Platform.OS === 'android' ? 'android' : 'ios',
      theme: () => Appearance.getColorScheme() === 'dark' ? 'dark' : 'light',
      openExternal: url => Linking.openURL(url),
      prompt: setLink,
      permission: setAccess,
      remembered: () => !!approval?.remembered,
      notice: setNotice,
      invalidate: reason => { bridge.current = null; stop(reason); },
    }, denied);
    bridge.current = host;
    return () => {
      bridge.current = null;
      host.close();
    };
  }, [scope, denied, stop, approval]);

  const close = useCallback((reason: 'source' | 'denied') => {
    if (!bridge.current) return;
    bridge.current.close();
    bridge.current = null;
    stop(reason);
  }, [stop]);

  // Restoring a remembered decision activates the shield silently.
  useEffect(() => {
    if (!confirmed || access !== 'allowed') return;
    const timer = setTimeout(() => setConfirmed(false), 2000);
    return () => clearTimeout(timer);
  }, [confirmed, access]);

  function choose(decision: NoteDecision) {
    if (!bridge.current?.decide(decision === 'allow')) return;
    switch (decision) {
      case 'allow': {
        setConfirmed(true);
        const temporary = 'Couldn’t remember access. You’ll be asked again next time.';
        setNotice(store && !approval ? temporary : '');
        void approval?.remember().catch(() => setNotice(temporary));
        break;
      }
      case 'deny': setNotice('Note access declined.'); break;
      case 'dismiss': setNotice('Closed without allowing access.'); break;
      default: setNotice('Couldn’t confirm your choice.');
    }
  }

  useLayoutEffect(() => {
    if (access !== 'allowed' || !onNoteAccessChange) return;
    const turnOff = () => Alert.alert('Turn off note access?', 'This clears the dashboard and asks again the next time you open it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Turn off', style: 'destructive', onPress: () => {
        if (!store) return close('denied');
        void store.forget(entry.id).catch(() =>
          Alert.alert('Couldn’t remove saved access', 'This page is closed. Try again in Settings.'));
      } },
    ]);
    onNoteAccessChange({ turnOff });
    return () => onNoteAccessChange(undefined);
  }, [access, onNoteAccessChange, close, store, entry.id]);

  // One answer can come here twice, but it is carried out once.
  const told = useRef(new WeakSet<ReaderError>());
  // Tells whether this answer ends the page.
  function refused(reason: ReaderError) {
    if (reason.kind === 'session') expired();
    else if (closing(reason)) {
      bridge.current?.close();
      stop('access');
      onAccessError?.(reason);
    } else {
      if (reason.revokedBlob && !told.current.has(reason)) onAccessError?.(reason);
      told.current.add(reason);
      return false;
    }
    return true;
  }

  // The check of the vault can bring the refusal of a file that this page shows, or of a note that it read.
  const lease = copies?.access.lease;
  const held = useEffectEvent((ids: ReadonlySet<string>) => {
    if (![...given.current].some(key => ids.has(key)) && !bridge.current?.uses(ids)) return;
    bridge.current?.close();
    stop('access');
  });
  useEffect(() => watchHolds(lease, ids => held(ids)), [lease]);

  if (approval === undefined) return <ActivityIndicator style={s.middle} color={c.blue} />;
  return <>
    <Surface html={note.content} path={note.path} fit={fit} startAt={start} onMove={moved} topInset={topInset} bottomInset={notice ? 0 : bottomInset} onAsset={async (path, signal) => {
      try {
        const asset = await loadAsset(path, signal, {
          failed: error => {
            const reason = problem(error);
            if (refused(reason) || !refusing(reason)) return;
            // The page already shows the file that the server refuses. A refusal can also concern only a newer version.
            if (!reason.revokedBlob || given.current.has('blob:' + reason.revokedBlob)) {
              bridge.current?.close();
              stop('access');
            }
          },
          given: keys => { for (const key of keys) given.current.add(key); },
          saved: path => setOld(paths => paths.includes(path) ? paths : [...paths, path]),
          confirmed: path => setOld(paths => paths.filter(item => item !== path)),
        });
        if (approval && asset.mime === 'text/javascript' && await approval.script(path, asset.base64, signal)) {
          checkActive(signal);
          const host = bridge.current;
          if (!host || !await host.reviewScript() || bridge.current !== host) {
            close('denied');
            throw new ReaderError('cancelled');
          }
        }
        return asset;
      }
      catch (error) {
        if (!signal.aborted) {
          if (!refused(problem(error))) {
            const device = Platform.OS === 'android' ? 'phone' : 'iPhone';
            setNotice(offline ? `Some files aren’t saved on this ${device}.` : 'Some page files are unavailable.');
          }
        }
        throw error;
      }
    }}
      onRequest={(method, params) => bridge.current?.request(method, params) ?? Promise.reject(new Error('Dashboard closed'))}
      onError={() => close('source')} />
    {access === 'requested' ?
      Platform.OS === 'android' ? <Modal onRequestClose={() => choose('dismiss')}>
        <NativeScreen page={{ kind: 'consent', document: entry.title ?? entry.name, vault: data.vault.name }}
          act={decision => choose(decision === 'allow' ? 'allow' : 'deny')} />
      </Modal> : <ConsentSheet style={styles.anchor} document={entry.title ?? entry.name} vault={data.vault.name}
        onDecision={({ nativeEvent }) => choose(nativeEvent.decision)} /> :
      link ? <Modal presentationStyle="pageSheet" animationType="slide" allowSwipeDismissal
        onRequestClose={() => bridge.current?.confirm(link, false)}>
        <ScrollView style={s.page} contentContainerStyle={styles.panel}>
          <View style={s.row}>
            <Icon name="arrow.up.right.square" />
            <Text accessibilityRole="header" style={[s.text, s.flex]}>Open external link?</Text>
          </View>
          <Text style={s.muted} selectable>{link}</Text>
          <View style={styles.decisions}>
            <Pressable accessibilityRole="button" style={[styles.choice, { backgroundColor: c.wash }]}
              onPress={() => bridge.current?.confirm(link, false)}>
              <Text style={[styles.decisionText, { color: c.text }]}>Cancel</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[styles.choice, { backgroundColor: c.blue }]} onPress={() => bridge.current?.confirm(link, true)}>
              <Text style={[styles.decisionText, { color: c.base }]}>Open link</Text>
            </Pressable>
          </View>
        </ScrollView>
      </Modal> :
      notice ? <View style={[styles.bar, s.row, { borderTopColor: c.line, marginBottom: bottomInset }]}>
        <Text accessibilityRole="alert" style={[s.small, s.flex]}>{notice}</Text>
        {access === 'denied' ? <Action label="Reopen" onPress={reopen} /> :
          stale && <Action label="Refresh" onPress={reopen} />}
        <Action iconOnly label="Dismiss notice" icon="xmark" onPress={() => { setNotice(''); setSeen(old); }} />
      </View> : null}
    {confirmed && access === 'allowed' && !notice && !link && <View pointerEvents="none"
      style={[s.row, styles.grant, { backgroundColor: c.grant, bottom: full ? 64 : bottomInset + 10 }]}>
      <Icon name="checkmark.shield.fill" color={c.active} size={16} />
      <Text accessibilityLiveRegion="polite" style={[s.small, styles.grantText, { color: c.active }]}>Note access on</Text>
    </View>}
  </>;
}

const styles = StyleSheet.create({
  source: { fontFamily: 'Menlo', fontSize: 14 },
  anchor: { position: 'absolute', width: 1, height: 1 },
  panel: { padding: 24, paddingTop: 40, gap: 18 },
  decisions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', gap: 12, flexWrap: 'wrap' },
  choice: { minHeight: 46, paddingVertical: 13, paddingHorizontal: 6, flexBasis: 124, flexGrow: 1, borderRadius: 13 },
  decisionText: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
  grant: { position: 'absolute', alignSelf: 'center', maxWidth: '92%', paddingHorizontal: 14, paddingVertical: 9, gap: 7,
    borderRadius: 24, shadowColor: '#000', shadowOpacity: 0.13,
    shadowOffset: { width: 0, height: 2 }, shadowRadius: 6 },
  grantText: { fontWeight: '600', flexShrink: 1 },
  bar: { paddingHorizontal: 18, borderTopWidth: StyleSheet.hairlineWidth },
});
