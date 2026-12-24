import { ModalBack, useAndroidBack } from './androidBack';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Modal, Platform, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DashboardApprovals } from '../dashboard/approvals';
import { NativeScreen } from './Native';
import { HomeChooser, VaultTabs, type Destination } from './VaultTabs';
import type { Note } from '../reader/documents';
import { mergeCatalog, type Catalog, type Entry, type Vault } from '../server/catalog';
import { passing, problem } from '../server/client';
import { answers, type Job, type Opening, type Scope, type Session } from '../server/session';
import {
  allowDownloads, chooseHome, downloadsAllowed, lastVaultHome, rememberPlace, rememberVaultHome, selectedHome, takePlace,
} from '../storage/secrets';
import { CopyContext, useCopies } from '../storage/Copies';
import { beginEntryCheck, shownBy, versionKeys, watchHolds, watchVault } from '../storage/access';
import { behind, loadCatalog, localCatalog, recheckSaved, refreshQueue, scopeFor } from '../storage/downloads';
import { rememberVault, savedItems, type SavedItem, type StoredAsset } from '../storage/library';
import { useRecent } from '../storage/useRecent';
import { preview as summary } from '../viewers/blocks';
import { assetOf, targetOf } from '../viewers/links';
import { Reader, type Trail } from '../viewers/Reader';
import { LibraryStatus } from './LibraryStatus';
import { Saved, usage } from './Saved';
import { keyOf } from './library/model';
import { Settings } from './Settings';
import { VaultSwitch } from './VaultSwitch';
import { useUI } from './ui';

interface Props {
  initial: Catalog;
  session: Session;
  expired: () => void;
  retryConnection?: () => Promise<void>;
  // Look for the server again without a message when it does not answer.
  reconnect?: () => Promise<void>;
  // The server gives no answer. Continue with the copies on this phone.
  unreachable?: () => void;
  stranded?: (session: Session, job: Job, vault?: Vault, opening?: Opening) => Promise<Vault[]>;
  // Return to the place where the app was closed.
  resume?: boolean;
  // Lists the vaults of the server while this one has only its saved copies.
  vaults?: Session;
  // Ends the requests of the switcher as soon as the reader goes back or another route comes.
  switching: Scope;
  switchVault: (next: Catalog, session: Session) => void;
  signOut: () => void;
}

type Overlay = 'switch' | 'chooseHome';
type Collection = 'browse' | 'gallery';
// Home and Settings keep their content clear of the floating tab bar.
const TAB_BAR = Platform.OS === 'android' ? 0 : 82;
const tabs: Destination[] = ['home', 'browse', 'gallery', 'saved', 'settings'];

function homeEntry(data: Catalog, personal?: string) {
  return personal ? data.entries.find(item => item.kind === 'note' && item.id === personal) : data.home;
}

export function Documents({ initial, session, expired, switching, switchVault, signOut, retryConnection, reconnect, unreachable, resume, vaults, stranded }: Props) {
  const { c, s } = useUI();
  const { client, credentials } = session;
  const offline = !!session.offline;
  const scope = useMemo(() => scopeFor(credentials, initial.vault), [credentials, initial.vault]);
  // A new session ends the requests of the vault switcher. A connection that is lost and back
  // before React draws looks the same as before, so only the count tells that a new switcher is needed.
  const [sessions, setSessions] = useState({ last: session, count: 0 });
  if (sessions.last !== session) setSessions({ last: session, count: sessions.count + 1 });
  const [items, setItems] = useState<SavedItem[]>([]);
  const [allowed, setAllowed] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [lease, setLease] = useState(() => ({ client, offline, controller: new AbortController() }));
  const approvals = useMemo(() => new DashboardApprovals(scope, lease.controller.signal), [scope, lease.controller]);
  const changedConnection = client !== lease.client || offline !== lease.offline;
  const [data, setData] = useState(initial);
  const opening = useRef<{ entry: Entry; body: Promise<Note>; signal: AbortSignal } | null>(null);
  const access = useMemo(() => ({
    scope, data, client, offline, lease: lease.controller.signal,
    takeOpening(entry: Entry) {
      const first = opening.current;
      if (!first || first.signal !== lease.controller.signal || first.signal.aborted) return;
      opening.current = null;
      return first.entry === entry ? first.body : undefined;
    },
  }), [scope, data, client, offline, lease.controller]);
  const [tab, setTab] = useState<Destination>('home');
  const [visited, setVisited] = useState<Partial<Record<Collection, number>>>({});
  const [overlay, setOverlay] = useState<Overlay>();
  const [selection, setSelection] = useState<Entry>();
  const [full, setFull] = useState(false);
  const [personal, setPersonal] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [previews, setPreviews] = useState(new Map<string, string>());
  const [start, setStart] = useState<Trail>();
  const [startFolder, setStartFolder] = useState<{ folder: string }>();
  const trail = useRef<Trail>([]);
  const folder = useRef('');
  const resuming = useRef(!!resume);
  // takePlace consumes the saved position. A reconnect can restart the access
  // check before its first result is applied to this vault.
  const pendingPlace = useRef<ReturnType<typeof takePlace> | undefined>(undefined);
  const [returns, countReturn] = useState(0);
  const handled = useRef(0);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string>();
  const [generation, refresh] = useState(0);
  const loaded = useRef(0);

  const home = useMemo(() => homeEntry(data, personal), [data, personal]);
  const { recent, add: addRecent, drop: dropRecent, clear: clearRecent } =
    useRecent(credentials, data.vault.id, data.entries, home);
  const priority = useEffectEvent((catalog: Catalog, id?: string) => {
    const selected = selection && catalog.entries.find(item => keyOf(item) === keyOf(selection));
    if (selected) return selected;
    if (tab === 'home' && !overlay) return homeEntry(catalog, id);
  });
  const needsReconnect = useEffectEvent(() => changedConnection);
  const expire = useEffectEvent(expired);

  function denied() {
    lease.controller.abort();
    opening.current = null;
    setSyncing(false);
    setOverlay(undefined);
    setFull(false);
    setChecking(true);
    setItems([]);
    setPreviews(new Map());
    setSelection(undefined);
    setError('Access could not be confirmed. Reconnect to your vault to try again.');
  }

  // Another request can bring the refusal of the whole vault, such as the list in the switcher.
  const vaultClosed = useEffectEvent((message?: string) => {
    denied();
    if (overlay === 'switch') setOverlay(overlay);
    if (message) setError(message);
  });

  // A saved note or page can show a file that the list of documents lacks.
  const documents = useEffectEvent(() => [...data.entries, ...shownBy(items)]);

  // A change of connection closes the reader. Its documents open again after
  // the check, where the vault or the saved copies still hold them.
  const reopen = useRef<[string, number][]>([]);
  const keepTrail = useEffectEvent(() => {
    // A check that was cut short leaves no reader, so the first trail still counts.
    if (changedConnection && trail.current.length) reopen.current = trail.current.map(item => [keyOf(item.entry), item.position]);
  });
  // The closing reader clears its trail right after this.
  useLayoutEffect(() => keepTrail(), [client, offline]);

  // What can be read without the server. Asked also later, when the list of copies can be another one.
  const copied = useRef(items);
  useLayoutEffect(() => { copied.current = items; }, [items]);
  const kept = () => new Set(copied.current.filter(item => !item.pending).map(item => keyOf(item.entry)));
  // Every open document has a copy, and there is one at all.
  const covered = () => kept().size > 0 && trail.current.every(item => kept().has(keyOf(item.entry)));
  const reading = () => {
    const open = trail.current.at(-1);
    return !open || kept().has(keyOf(open.entry));
  };
  // One failed request does not mean that the server is gone. Ask it before
  // leaving the vault.
  const asking = useRef(false);
  // `still`: asked once more after the answer, because the user can open another document while it comes. The
  // one that is read then needs a copy, or it would close.
  async function doubt(still = reading) {
    if (asking.current || !unreachable) return;
    asking.current = true;
    const { signal } = lease.controller;
    try {
      if (!await answers(client, signal) && still()) unreachable();
    } catch {
      // Baalda is there, but the session is over.
      if (!signal.aborted) expired();
    } finally { asking.current = false; }
  }

  // Names for the next start without a server. A full phone must not close the vault.
  const rememberNames = useCallback((remote: Catalog) => Promise.all([
    rememberVault(scope, remote.vault.name), rememberVaultHome(credentials, initial.vault.id, remote.home?.id),
  ]).catch(() => {}), [scope, credentials, initial.vault.id]);

  const copies = useCopies({
    access, items, allowed, controller: lease.controller, expired, denied, doubt: () => void doubt(), checking: syncing,
    changed: next => {
      setItems(next);
      if (!offline) return;
      const local = localCatalog(data.vault, next, data.home?.id);
      setSelection(undefined);
      setData(local);
      setPreviews(new Map());
    },
  });

  const reload = useCallback(() => {
    setChecking(true);
    setError(undefined);
    setPreviews(new Map());
    refresh(n => n + 1);
  }, []);

  const ready = !checking && !changedConnection;
  const comeBack = useEffectEvent(() => {
    if (ready) countReturn(n => n + 1);
    else reload();
  });
  // iOS can end the app at any time after it leaves the screen.
  const leave = useEffectEvent(() => {
    if (!ready) return;
    const path = tab === 'browse' && folder.current;
    const entry = path && data.entries.find(item => item.kind === 'folder' && item.path === path);
    void rememberPlace(credentials, data.vault.id, {
      tab, folder: entry ? entry.id : undefined, docs: trail.current.map(item => [keyOf(item.entry), item.position]),
    }).catch(() => {});
  });
  useEffect(() => {
    let away = false;
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') { away = true; leave(); }
      if (state === 'active' && away) {
        away = false;
        comeBack();
      }
    });
    return () => sub.remove();
  }, []);

  // Coming back from another app keeps the open page while the vault is checked
  // again. Only a definite answer from the server may close it.
  async function recheck(manual = false) {
    const { signal } = lease.controller;
    setSyncing(true);
    try {
      const remote = await loadCatalog(session, initial.vault, signal);
      const saved = await savedItems(scope);
      await rememberNames(remote);
      if (signal.aborted) return;
      const next = mergeCatalog(data, remote);
      const live = new Map(next.entries.map(item => [keyOf(item), item]));
      setItems(saved);
      setSelection(item => item && live.get(keyOf(item)));
      setPreviews(items => new Map([...items].filter(([key]) => live.has(key))));
      setData(next);
      const vault = initial.vault.id, { checked } = session;
      const every = checked && !checked.has(vault), queue = every ? saved : refreshQueue(saved, allowed, next);
      const rest = saved.filter(item => !queue.includes(item));
      const late = every ? [] : await behind({ data: next, client, scope, offline }, rest, signal);
      if (signal.aborted) return;
      const pending = saved.filter(item => queue.includes(item) || late.includes(item));
      if (pending.length) await recheckSaved({ data: next, client, scope, offline }, pending, signal, undefined, async () => {
        const updated = await savedItems(scope);
        if (!signal.aborted) setItems(updated);
      });
      checked?.add(vault);
    } catch (err) {
      if (signal.aborted) return;
      const reason = problem(err);
      if (reason.kind === 'session') expired();
      else if (passing(reason)) {
        if (manual) Alert.alert('Couldn’t refresh', reason.message);
        // Without the server the saved copies are what is left to read. An open
        // document without a copy stays, because the change would close it.
        if (covered()) void doubt(covered);
      } else {
        denied();
        setError(reason.message);
      }
    } finally {
      if (!signal.aborted) setSyncing(false);
    }
  }
  const checkOnReturn = useEffectEvent(() => recheck());
  const tryAgain = useEffectEvent(async () => reconnect?.());
  const fallBack = useEffectEvent(async (signal: AbortSignal) => {
    if (!unreachable) return false;
    const kept = await savedItems(scope).catch(() => []);
    if (signal.aborted) return true;
    if (!kept.some(item => !item.pending)) return false;
    unreachable();
    return true;
  });
  // Let a running download or check finish first. Both end on their own.
  const free = !syncing && !copies.working;
  useEffect(() => {
    if (returns === handled.current || !ready || !free) return;
    // Draw the open page first.
    const timer = setTimeout(() => {
      handled.current = returns;
      if (!offline) void checkOnReturn();
      else void tryAgain();
    }, 0);
    return () => clearTimeout(timer);
  }, [returns, ready, free, offline]);

  // Ephemeral previews come only from successful reads in this vault. File and note IDs may coincide.
  // The version that the picture of a file was made from. The server can refuse it without the file.
  const versions = useRef(new Map<string, string>());
  const preview = useCallback((entry: Entry, value: string, blob?: string) => {
    // A picture can be ready only after the refusal of what it shows.
    if (value && !beginEntryCheck(lease.controller.signal, entry).available(blob ? { blob } : undefined)) return;
    if (blob) versions.current.set(keyOf(entry), blob);
    setPreviews(items => {
      const next = new Map(items);
      const key = keyOf(entry);
      next.delete(key);
      if (value) next.set(key, value);
      if (next.size > 40) next.delete(next.keys().next().value!);
      return next;
    });
  }, [lease.controller]);

  const remember = useCallback((entry: Entry, text?: string) => {
    addRecent(entry);
    if (text === undefined || entry.kind !== 'note' || /\.html?$/i.test(entry.path)) return;
    preview(entry, summary(text));
  }, [preview, addRecent]);

  const unavailable = useCallback((entry: Entry) => {
    dropRecent(entry);
    preview(entry, '');
  }, [preview, dropRecent]);

  const refused = useEffectEvent((ids: ReadonlySet<string>) => {
    // A file can be saved as a document of its own, or with a note or page that shows it.
    const refusedAsset = (asset: StoredAsset) => versionKeys(asset).some(id => ids.has(id));
    const assets = items.flatMap(item => item.assets).filter(refusedAsset);
    for (const entry of data.entries) {
      // A saved version can be another one than the version in the picture.
      const shown = versions.current.get(keyOf(entry));
      if (ids.has(keyOf(entry)) || (shown ? ids.has('blob:' + shown) : entry.kind === 'file' && assetOf(assets, targetOf(entry)))) unavailable(entry);
    }
    const held = (entry?: Entry) => !!entry && ids.has(keyOf(entry));
    // The request that brought the refusal can fail before the copies are read again.
    setItems(items => items.map(item => {
      if (held(item.entry)) return { ...item, pending: true };
      if (!item.assets.some(refusedAsset)) return item;
      const assets = item.assets.map(asset => refusedAsset(asset) ? { ...asset, pending: true } : asset);
      return item.entry.kind === 'file' ? { ...item, assets, pending: true } : { ...item, assets, partial: true };
    }));
    // Without a connection, the saved copies are the whole list. No check of this vault brings a new one.
    if (!offline || !data.entries.some(held)) return;
    setData(data => ({ ...data, entries: data.entries.filter(entry => !held(entry)), home: held(data.home) ? undefined : data.home }));
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const unwatch = watchVault(scope, signal, message => {
      controller.abort();
      vaultClosed(message);
    }, () => documents());
    // A check in the background can refuse documents that were read before, also while this screen loads.
    let late: Set<string> | undefined = new Set();
    const unhold = watchHolds(signal, ids => {
      if (late) for (const id of ids) late.add(id);
      else refused(ids);
    });
    async function checkAccess() {
      let opened = false;
      try {
        const transition = needsReconnect();
        // A new connection brings its own list of documents. Only a reload asks again.
        const again = generation !== loaded.current;
        if (transition) {
          setPreviews(new Map());
          // The list of vaults loads again for the new connection.
          setOverlay(item => item === 'switch' ? item : undefined);
          setFull(false);
        }
        setSyncing(false);
        if (resuming.current && !pendingPlace.current) {
          pendingPlace.current = takePlace(credentials, initial.vault.id).catch(() => undefined);
        }
        const list = !offline && again ? loadCatalog(session, initial.vault, signal) : Promise.resolve(initial);
        const [remote, id, saved, permission, defaultHome, place] = await Promise.all([
          list,
          selectedHome(credentials, initial.vault.id),
          // The list can suspend copies.
          list.then(() => { late?.clear(); return savedItems(scope); }), downloadsAllowed(credentials, initial.vault.id),
          offline ? lastVaultHome(credentials, initial.vault.id) : undefined,
          // Without it, the app just opens Home.
          pendingPlace.current,
        ]);
        if (signal.aborted) return;
        const next = offline ? localCatalog(initial.vault, saved, defaultHome) : remote;
        if (!offline) await rememberNames(remote);
        if (signal.aborted) return;
        // Every copy is checked once, and again after a reconnect. Until the
        // server refuses one, it stays readable even if this check is cut short.
        const { checked } = session, vault = initial.vault.id;
        const every = again || transition || (checked && !checked.has(vault));
        const pending = offline ? [] : every ? saved : refreshQueue(saved, permission, next);
        setAllowed(permission);
        setItems(saved);
        setSyncing(pending.length > 0);
        const current = new Map(next.entries.map(item => [keyOf(item), item]));
        setSelection(item => item && current.get(keyOf(item)));
        const open: Trail = [];
        const kept = reopen.current.filter(([key]) => current.has(key));
        reopen.current = [];
        for (const [key, position] of place?.docs ?? kept) {
          const entry = current.get(key);
          if (!entry) break;
          open.push({ entry, position });
        }
        const last = open.at(-1)?.entry;
        if (place) {
          // A search starts over. Its results open from Browse again.
          const tab = tabs.find(item => item === place.tab) ?? (place.tab === 'search' ? 'browse' : 'home');
          const within = next.entries.find(item => item.kind === 'folder' && item.id === place.folder);
          setTab(tab);
          if (tab === 'browse' || tab === 'gallery') setVisited({ [tab]: 0 });
          if (within) setStartFolder({ folder: within.path });
          if (open[0]) {
            setStart(open);
            if (tab !== 'home' || open[0].entry !== homeEntry(next, id)) setSelection(open[0].entry);
          }
        }
        else if (open[0]) {
          const [{ entry }] = open;
          setStart(open);
          // Home shows its own document. Anything else opens over the tabs.
          setSelection(item => item || entry !== homeEntry(next, id) ? entry : undefined);
        }
        resuming.current = false;
        pendingPlace.current = undefined;
        setData(next);
        setPersonal(id);
        setLease({ client, offline, controller });
        const missed = late;
        late = undefined;
        if (missed?.size) refused(missed);
        loaded.current = generation;
        setChecking(false);
        opened = true;
        if (pending.length) {
          await recheckSaved({ data: next, client, scope, offline }, pending, signal, last ?? priority(next, id), async () => {
            const updated = await savedItems(scope);
            if (!signal.aborted) setItems(updated);
          }, (entry, body) => {
            opening.current = { entry, body, signal };
          });
          if (!signal.aborted) setSyncing(false);
        }
        if (!offline) checked?.add(vault);
      } catch (err) {
        if (signal.aborted) return;
        setSyncing(false);
        if (problem(err).kind === 'session') { expire(); return; }
        if (passing(problem(err)) && (opened || await fallBack(signal))) return;
        controller.abort();
        opening.current = null;
        setItems([]);
        setPreviews(new Map());
        setChecking(true);
        setSelection(undefined);
        setError(problem(err).message);
      }
    }
    void checkAccess();
    return () => {
      unwatch();
      unhold();
      controller.abort();
      opening.current = null;
    };
  }, [generation, client, credentials, initial, session, scope, offline, rememberNames]);

  useEffect(() => {
    // Only the reader mounted with this access check may claim the read.
    // A deferred or skipped mount must fetch fresh content on a later visit.
    if (opening.current?.signal === lease.controller.signal) opening.current = null;
  }, [lease.controller]);

  function go(next: Destination, reselect = false) {
    setSelection(undefined);
    setOverlay(undefined);
    setFull(false);
    if (next === 'browse' || next === 'gallery') {
      setVisited(state => ({ ...state, [next]: (state[next] ?? 0) + (reselect && tab === next ? 1 : 0) }));
    }
    setTab(next);
  }

  async function setHome(item?: Entry) {
    if (choosing || (item && (item.kind !== 'note' || !data.entries.includes(item)))) return;
    setChoosing(true);
    try {
      await chooseHome(credentials, data.vault.id, item?.id);
      setPersonal(item?.id);
      go('home');
    } catch {
      Alert.alert('Could not save Home', 'Unlock your device and try again.');
    } finally { setChoosing(false); }
  }

  const choose = () => setOverlay('chooseHome');
  const close = () => { switching.cancel(); setOverlay(undefined); };
  const browse = () => go('browse');
  const retry = offline && retryConnection ? () => {
    setRetrying(true);
    void retryConnection().finally(() => setRetrying(false));
  } : reload;
  const setDownloads = (value: boolean) => {
    void allowDownloads(credentials, data.vault.id, value).then(() => setAllowed(value))
      .catch(() => Alert.alert('Could not save settings', 'Unlock your device and try again.'));
  };
  const showFolder = useCallback((path: string) => { folder.current = path; }, []);
  const showTrail = useCallback((next: Trail) => { trail.current = next; }, []);
  const library = { start: startFolder, onFolder: showFolder, client, data, recent, expired, reload: retry, previews,
    pullRefresh: async () => {
      if (!ready || !free || lease.controller.signal.aborted) return;
      if (offline) await retryConnection?.();
      else await recheck(true);
    },
    local: offline ? scope : undefined, refused: (error: unknown, entry?: Entry) => {
      if (entry) unavailable(entry);
      copies.failed(entry, error);
    } };
  const reader = {
    client, data, expired, approvals, onRead: remember, onThumbnail: preview, onUnavailable: unavailable,
    start, onStarted: () => setStart(undefined), onTrail: showTrail,
    canSetHome: !choosing, setHome: (item: Entry) => void setHome(item),
  };

  const modalBack = useRef<(() => void) | undefined>(undefined);
  useAndroidBack(!!overlay || tab === 'saved', () => {
    if (overlay) close();
    else go('settings');
  });
  const normal = ready && !overlay;
  const offlineBanner = ready && offline && !full && !selection &&
    <Text style={[s.small, { paddingVertical: 5, textAlign: 'center', backgroundColor: c.wash }]}>
      Offline · Saved items only
    </Text>;
  const homePane = normal && !selection && (home ?
    <Reader key={home.id} {...reader} initial={home} close={browse} home={{ fullScreen: setFull, bottomInset: TAB_BAR }} /> :
    <LibraryStatus vault={data.vault.name} offline={offline} browse={browse} choose={choose} />);
  const savedPane = normal && <Saved vault={data.vault.name} items={items} offline={offline} allowed={allowed}
    busy={syncing || retrying || !!copies.working} browse={browse} back={() => go('settings')} settings={() => go('settings')}
    retry={retry} manage={copies.manage} open={item => {
      const live = data.entries.find(entry => keyOf(entry) === keyOf(item));
      if (live) setSelection(live);
      else reload();
    }} />;
  const settingsPane = normal && <Settings credentials={credentials} data={data} home={home} approvals={approvals} personal={!!personal}
    recentCount={recent.length} refresh={retry} signOut={signOut} chooseHome={choose} resetHome={() => void setHome()}
    downloads={{ allowed, usage: usage(items), view: () => go('saved'), change: setDownloads }}
    switchVault={() => setOverlay('switch')} clearHistory={() => { setPreviews(new Map()); clearRecent(); }} />;
  return <CopyContext.Provider value={copies}><View style={s.page}>
    {!ready && overlay !== 'switch' && <NativeScreen act={action => {
      if (action === 'retry') retry();
      else if (action === 'switch') setOverlay('switch');
    }} page={{ kind: 'status', busy: !error, title: error ? 'Couldn’t check access' : 'Checking access…', error, actions: [
      { id: 'retry', label: 'Try again', role: 'primary' }, { id: 'switch', label: 'Switch vault' },
    ] }} />}
    <VaultTabs selected={tab} select={go} visited={visited} visible={normal} active={normal && !selection} fullScreen={full}
      downloads={{ scope, items }} library={{ ...library, open: setSelection }}
      home={tab === 'home' && <>{offlineBanner}{homePane}</>}
      settings={tab === 'saved' ? <>{offlineBanner}{savedPane}</> : tab === 'settings' && settingsPane} />
    {overlay === 'chooseHome' && ready && <HomeChooser active={!selection} close={close} items={items}
      library={{ ...library, mode: 'chooseHome', reset: 0, active: true, open: item => void setHome(item) }} />}
    {overlay === 'switch' && <View style={s.flex}><VaultSwitch
      key={`${sessions.count} ${vaults ? 'other' : 'own'}`} scope={switching} currentId={data.vault.id} session={vaults ?? session}
      open={switchVault} close={close} signOut={signOut} expired={expired} retryConnection={retryConnection}
      stranded={stranded} /></View>}
    {ready && selection && <Modal animationType="slide" presentationStyle="fullScreen" onRequestClose={() => {
      if (modalBack.current) modalBack.current();
      else setSelection(undefined);
    }}>
      <ModalBack.Provider value={modalBack}>
        <SafeAreaView style={s.page} edges={['top', 'left', 'right']}>
          <Reader {...reader} initial={selection} close={() => setSelection(undefined)} />
        </SafeAreaView>
      </ModalBack.Provider>
    </Modal>}
  </View></CopyContext.Provider>;
}
