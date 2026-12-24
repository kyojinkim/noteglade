import * as Network from 'expo-network';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Alert, AppState, Platform, StatusBar, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { clearMedia, transfer } from './src/platform/io';
import { active, check, Client, passing, problem, ReaderError, refusing, type Server } from './src/server/client';
import type { Catalog, Vault } from './src/server/catalog';
import { listVaults, loadCatalog, scopeFor } from './src/storage/downloads';
import { suspendAccount, watchVault } from './src/storage/access';
import { clearAccount, knownVaultIds, savedVaults } from './src/storage/library';
import { answers, PATIENCE, restore, RETRY, Scope, signIn, within, type Job, type Opening, type Session } from './src/server/session';
import { clearPreferences, forget, lastVault, rememberLastVault, savedSession, type Credentials } from './src/storage/secrets';
import { Connect, SignIn, VaultChooser } from './src/screens/Connect';
import { Documents } from './src/screens/Documents';
import { NativeScreen } from './src/screens/Native';
import { useUI } from './src/screens/ui';

// The splash screen covers session restoration and fades into the first screen.
void SplashScreen.preventAutoHideAsync().catch(() => {});
SplashScreen.setOptions({ fade: true, duration: 300 });

type Route =
  | { page: 'boot'; credentials?: Credentials; restoringOffline?: boolean }
  | { page: 'connect'; initial?: string }
  | { page: 'login'; server: Server; email?: string }
  | { page: 'vaults'; session: Session; items: Vault[]; restoring?: boolean }
  | { page: 'documents'; session: Session; data: Catalog; resume?: boolean };

function disconnected(state: Network.NetworkState) {
  return state.type === Network.NetworkStateType.NONE || state.isConnected === false;
}

function offlineSession(credentials: Credentials): Session {
  return {
    credentials, offline: true, server: { base: credentials.base, features: [] },
    client: new Client(credentials.base, async () => { throw new ReaderError('offline'); }, credentials.token),
  };
}

function ReaderApp() {
  const { s } = useUI();
  const [scope] = useState(() => new Scope());
  // Looks for the server while saved copies stay in use.
  const [attempt] = useState(() => new Scope());
  // The requests of the vault switcher. It stays until React draws the next route, and must not act on that one.
  const [switching] = useState(() => new Scope());
  const attempts = useRef(0);
  // The server answers, but not with the documents of the open vault. Its other vaults stay in reach.
  const [listed, setListed] = useState<{ from: Session; session: Session }>();
  const [route, renderRoute] = useState<Route>({ page: 'boot' });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const network = useRef<{ revision: number; offline?: boolean }>({ revision: 0 });
  // A second network notification can arrive before React renders the first.
  const destination = useRef(route);
  function setRoute(next: Route) {
    switching.cancel();
    destination.current = next;
    renderRoute(next);
  }

  function navigate(next: Route, message?: string) {
    scope.cancel();
    if (next.page === 'documents' && (route.page !== 'documents' || route.data.vault.id !== next.data.vault.id)) {
      // A failed preference write must not block an already authorized vault.
      void rememberLastVault(next.session.credentials, next.data.vault.id).catch(() => {});
    }
    setBusy(false);
    setError(message);
    setRoute(next);
  }

  function run(action: (signal: AbortSignal) => Promise<Route>, session?: Session, vault?: Vault) {
    setError(undefined);
    setBusy(true);
    return perform(action, session, vault);
  }

  async function perform(action: (signal: AbortSignal) => Promise<Route>, session?: Session, vault?: Vault) {
    const job = scope.begin();
    const work = action(job.signal);
    const { current: from } = destination;
    const request = () => work.then(next => {
      check(next.page === 'documents');
      return next.data;
    });
    const slow = session && setTimeout(() => void stranded(session, job, vault,
      vault && from.page === 'vaults' ? { request: request(), vaults: from.items } : undefined), PATIENCE);
    try {
      const next = await work;
      if (job.current()) navigate(next);
    } catch (failure) {
      if (!job.current()) return;
      const reason = problem(failure);
      if (session && reason.kind === 'session') {
        expire(session);
      } else {
        const kept = session && passing(reason) ? await stranded(session, job, vault) : [];
        if (!job.current()) return;
        const { current } = destination;
        if (kept.length && current.page === 'vaults' && !current.items.length) setRoute({ ...current, items: kept });
        setError(reason.message);
        setBusy(false);
      }
    } finally { clearTimeout(slow); }
  }

  // A request for the vaults, or for the documents of one, is slow or got no
  // answer. What is on this phone stays readable. Gives the saved vaults to choose from when the server is
  // there and only this answer is missing.
  async function stranded(session: Session, job: Job, vault?: Vault, opening?: Opening): Promise<Vault[]> {
    // Its first owner shows a failure. Here it only counts when the saved copies are open.
    opening?.request.catch(() => {});
    if (session.offline) return [];
    const { signal } = job;
    let refused = false;
    const unwatch = vault && watchVault(scopeFor(session.credentials, vault), signal, () => { refused = true; });
    try {
      const kept = await savedVaults(session.credentials).catch(() => []);
      if (!job.current()) return [];
      if (vault && kept.some(item => item.id === vault.id)) {
        // The answer to the request, or the reader who goes back, comes first.
        // The server stays known, because the running request can end the session. Then the reader signs in again.
        const local = { ...offlineSession(session.credentials), server: session.server };
        const data = await loadCatalog(local, vault, signal).catch(() => undefined);
        if (!data || refused || !job.current()) return [];
        const end = opening && job.release();
        navigate({ page: 'documents', session: local, data });
        // Only the list is slow, and it can be here any moment. A new attempt would ask again, and has a limit.
        if (opening) void reconnect(false, { ...opening, session, end });
        else void reconnectIfOnline();
      } else if (kept.length) {
        try {
          if (await answers(session.client, signal)) return kept;
          if (job.current()) unreachable();
        } catch { if (job.current()) expire(session); }
      }
      return [];
    } finally { unwatch?.(); }
  }

  function unreachable() {
    setListed(undefined);
    connectionChanged(true);
  }

  function expire(session: Session) {
    attempt.cancel();
    navigate(session.server.features.includes('bootstrap-only')
      ? { page: 'login', server: session.server, email: session.credentials.email }
      : { page: 'connect', initial: session.credentials.base });
    void Promise.all([suspendAccount(session.credentials), forget(session.credentials)])
      .catch(() => setError('Could not secure the old session. Please sign in again.'));
  }

  async function choose(session: Session, signal: AbortSignal): Promise<Route> {
    return { page: 'vaults', session, items: await listVaults(session, signal) };
  }

  async function enter(session: Session, signal: AbortSignal, restoring = false): Promise<Route> {
    const [items, last] = await Promise.all([listVaults(session, signal), lastVault(session.credentials)]);
    active(signal);
    // Without the server, another vault must not take the place of the last one.
    const only = items.length === 1 && !(session.offline && last) ? items[0] : undefined;
    const vault = items.find(item => item.id === last) ?? only;
    const chooser = { page: 'vaults' as const, session, items, restoring };
    if (!vault) return chooser;
    try {
      return { page: 'documents', session, data: await loadCatalog(session, vault, signal) };
    } catch (error) {
      // A failed automatic open must still allow a manual retry or a different vault.
      if (!signal.aborted && problem(error).kind !== 'session') setRoute(chooser);
      throw error;
    }
  }

  function showVaults(session: Session) {
    setRoute({ page: 'vaults', session, items: [] });
    void run(signal => choose(session, signal), session);
  }

  // Only an app start returns to the last position. Signing in or switching vaults opens Home.
  async function returnTo(session: Session, signal: AbortSignal): Promise<Route> {
    const next = await enter(session, signal, session.offline || Platform.OS === 'android');
    return next.page === 'documents' ? { ...next, resume: true } : next;
  }

  async function resume(credentials: Credentials, offline: boolean, signal: AbortSignal): Promise<Route> {
    active(signal);
    setRoute({ page: 'boot', credentials, restoringOffline: offline });
    try {
      if (offline) return await returnTo(offlineSession(credentials), signal);
      const kept = (await savedVaults(credentials)).length > 0;
      active(signal);
      const connect = (limit: AbortSignal) => restore(credentials, transfer, limit);
      try {
        const session = await (kept ? within(PATIENCE, signal, connect) : connect(signal));
        const open = (limit: AbortSignal) => returnTo(session, limit);
        // The server is there now, so give it more time for the list of documents.
        return await (kept ? within(2 * PATIENCE, signal, open) : open(signal));
      } catch (failure) {
        // No answer says nothing about access. Open what is on this phone.
        if (!kept || signal.aborted || !passing(problem(failure))) throw failure;
        return await returnTo(offlineSession(credentials), signal);
      }
    } catch (failure) {
      if (problem(failure).kind !== 'session' || signal.aborted) throw failure;
      await Promise.all([suspendAccount(credentials), forget(credentials)]);
      return { page: 'connect', initial: credentials.base };
    }
  }

  function start() {
    void perform(async signal => {
      await clearMedia();
      const credentials = await savedSession();
      if (!credentials || signal.aborted) return { page: 'connect' };
      setRoute({ page: 'boot', credentials });
      const { revision } = network.current;
      const state = await Network.getNetworkStateAsync();
      // Prefer a notification that arrived while the system lookup was pending.
      const offline = network.current.revision === revision ? disconnected(state) : network.current.offline;
      return resume(credentials, offline ?? disconnected(state), signal);
    }).then(reconnectIfOnline);
  }

  // Keep the saved copies on screen until the server answers. `running` is a request for the list of the open vault.
  async function reconnect(manual = false, running?: Opening & { session: Session; end?: () => void }) {
    const from = destination.current;
    if ((from.page !== 'documents' && from.page !== 'vaults') || !from.session.offline) return;
    const job = attempt.begin();
    const current = () => {
      const { current } = destination;
      return job.current() && 'session' in current && current.session === from.session ? current : undefined;
    };
    if (running?.end) job.signal.addEventListener('abort', running.end);
    if (manual && from.page === 'vaults') setBusy(true);
    attempts.current++;
    try {
      const connect = (limit: AbortSignal) => restore(from.session.credentials, transfer, limit);
      // A server too slow for an open vault must not end the use of the saved copies.
      const session = running?.session ?? await (manual ? connect(job.signal) : within(PATIENCE, job.signal, connect));
      const items = running?.vaults ?? await listVaults(session, job.signal);
      const route = current();
      if (route?.page === 'documents') {
        // The saved copy stays on screen until the list of documents is here.
        const { id } = route.data.vault;
        const vault = items.find(item => item.id === id);
        if (!vault) { navigate({ page: 'vaults', session, items }); return; }
        let data: Catalog;
        try { data = await (running?.request ?? loadCatalog(session, vault, job.signal)); }
        catch (failure) {
          const next = current();
          // The end of the session concerns every vault.
          if (!next || problem(failure).kind === 'session') throw failure;
          // The answer concerns a vault that is no longer open.
          if (next.page === 'documents' && next.data.vault.id !== id) { await reconnect(manual); return; }
          if (!refusing(problem(failure))) {
            setListed({ from: from.session, session });
            throw failure;
          }
          navigate({ page: 'vaults', session, items }, problem(failure).message);
          return;
        }
        const next = current();
        if (next?.page !== 'documents') return;
        // Another saved vault was opened in the meantime.
        if (next.data.vault.id !== id) { await reconnect(manual); return; }
        // Keep only the navigation position.
        navigate({ ...next, session, data });
      } else if (route?.page === 'vaults') {
        // The offline list can be empty after process death. Resolve the saved
        // ID against the new catalog.
        if (route.restoring) await run(signal => returnTo(session, signal), session);
        else navigate({ page: 'vaults', session, items });
      }
    } catch (failure) {
      if (manual && from.page === 'vaults' && destination.current === from) setBusy(false);
      const reason = problem(failure);
      if (reason.kind === 'session') {
        // It is over for every vault of this account, also for one that was opened from the server in the meantime.
        const owner = destination.current;
        if (job.current() && 'session' in owner && owner.session.credentials === from.session.credentials) expire(owner.session);
        return;
      }
      if (!current()) return;
      if (refusing(reason)) navigate({ page: 'boot', credentials: from.session.credentials }, reason.message);
      else if (manual) Alert.alert('Couldn’t reconnect', reason.message);
    } finally {
      attempts.current--;
      // What is left of the request after its answer must not act on a later one.
      running?.end?.();
    }
  }

  async function reconnectIfOnline() {
    const owner = destination.current;
    if (!('session' in owner) || !owner.session.offline) return;
    const state = await Network.getNetworkStateAsync().catch(() => undefined);
    // The reader can have opened another vault since, and its list is on the way.
    if (attempts.current && destination.current !== owner) return;
    if (state && !disconnected(state)) await reconnect();
  }

  function connectionChanged(offline: boolean) {
    if (offline) attempt.cancel();
    const route = destination.current;
    if (route.page === 'boot') {
      const { credentials, restoringOffline } = route;
      // Only restoration can be interrupted. Login and logout share this screen.
      if (credentials && restoringOffline !== undefined && restoringOffline !== offline) {
        void run(signal => resume(credentials, offline, signal)).then(reconnectIfOnline);
      }
      return;
    }
    if (route.page !== 'documents' && route.page !== 'vaults') return;
    if (!!route.session.offline === offline) return;
    if (!offline) { void reconnect(); return; }
    const { credentials } = route.session;
    const session = offlineSession(credentials);
    scope.cancel();
    if (route.page === 'documents') navigate({ ...route, session });
    else if (route.restoring) void run(signal => resume(credentials, offline, signal));
    else showVaults(session);
  }

  async function retryConnection() {
    const owner = destination.current;
    const revision = ++network.current.revision;
    try {
      const state = await Network.getNetworkStateAsync();
      if (network.current.revision !== revision || destination.current !== owner) return;
      if (disconnected(state)) Alert.alert('Still offline', 'Connect to a network and try again.');
      else await reconnect(true);
    } catch {
      if (network.current.revision === revision && destination.current === owner) {
        Alert.alert('Couldn’t check the connection', 'Please try again.');
      }
    }
  }

  const observe = useEffectEvent((state: Network.NetworkState) => {
    if (typeof state.isConnected !== 'boolean' && state.type === Network.NetworkStateType.UNKNOWN) return;
    network.current.revision++;
    network.current.offline = disconnected(state);
    connectionChanged(network.current.offline);
  });
  const boot = useEffectEvent(start);
  useEffect(() => {
    const current = network.current;
    // Android can temporarily block the background app's network. Keep the
    // current vault until the foreground network is known. Documents still
    // rechecks access on every return.
    let background = Platform.OS === 'android' && AppState.currentState === 'background';
    let pending: Network.NetworkState | undefined;
    const subscription = Network.addNetworkStateListener(state => {
      if (background && destination.current.page === 'documents') {
        pending = state;
        return;
      }
      observe(state);
    });
    const lifecycle = Platform.OS === 'android' ? AppState.addEventListener('change', state => {
      if (state === 'background') background = true;
      if (state !== 'active' || !background) return;
      background = false;
      const fallback = pending;
      pending = undefined;
      const owner = destination.current;
      const awaitingNetwork = owner.page === 'vaults' && owner.restoring && owner.session.offline;
      if (!awaitingNetwork && !(fallback && owner.page === 'documents')) return;
      const revision = ++current.revision;
      void Network.getNetworkStateAsync().catch(() => fallback).then(latest => {
        if (!latest || current.revision !== revision || destination.current !== owner) return;
        if (background) pending ??= latest;
        else observe(latest);
      });
    }) : undefined;
    boot();
    return () => { current.revision++; lifecycle?.remove(); subscription.remove(); scope.cancel(); attempt.cancel(); };
  }, [scope, attempt]);

  // No notification tells the app that the server itself is back.
  const waiting = 'session' in route && !!route.session.offline;
  const lookAgain = useEffectEvent(() => {
    if (AppState.currentState === 'active' && !attempts.current) void reconnectIfOnline();
  });
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => lookAgain(), RETRY);
    return () => clearInterval(timer);
  }, [waiting]);

  const ready = route.page !== 'boot' || !busy;
  useEffect(() => {
    // A slow connection shows its progress instead of a logo that looks stuck.
    const timer = setTimeout(() => SplashScreen.hide(), ready ? 50 : 2500);
    return () => clearTimeout(timer);
  }, [ready]);

  function signOut(credentials: Credentials) {
    const device = Platform.OS === 'android' ? 'device' : 'iPhone';
    Alert.alert('Sign out?', credentials.email + '\n' + credentials.base +
      `\n\nThis removes downloads for this account from this ${device}. Your vault stays unchanged.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign out', style: 'destructive',
        onPress: () => {
          // A late refusal of this session must not reach the next one.
          attempt.cancel();
          setRoute({ page: 'boot', credentials });
          void run(async () => {
            await clearPreferences(credentials, await knownVaultIds(credentials));
            await clearAccount(credentials);
            await clearMedia();
            await forget(credentials);
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            const client = new Client(credentials.base, transfer, credentials.token);
            void client.logout(controller.signal).catch(() => {}).finally(() => clearTimeout(timer));
            return { page: 'connect', initial: credentials.base };
          });
        },
      },
    ]);
  }

  const feedback = { busy, error };
  // SwiftUI screens manage their own safe area.
  return <View style={s.page}>{screen(route)}</View>;

  function screen(route: Route) {
    switch (route.page) {
      case 'boot':
        return <NativeScreen act={action => {
          if (action === 'signOut' && route.credentials) signOut(route.credentials);
          else if (action === 'retry') { setBusy(true); start(); }
        }} page={{ kind: 'status', busy, title: busy ? '' : 'Connection needed', icon: 'wifi.exclamationmark',
          detail: route.credentials?.base, error, actions: [{ id: 'retry', label: 'Try again', role: 'primary' },
            ...(route.credentials ? [{ id: 'signOut', label: 'Sign out', role: 'destructive' }] : [])] }} />;
      case 'connect':
        return <Connect {...feedback} initial={route.initial} probe={base => void run(async signal =>
          ({ page: 'login', server: await new Client(base, transfer).probe(signal) }))} />;
      case 'login':
        return <SignIn {...feedback} server={route.server} email={route.email} expired={!!route.email}
          back={() => navigate({ page: 'connect', initial: route.server.base })}
          login={(email, password) => void run(async signal => {
            const session = await signIn(route.server, email, password, transfer, signal);
            setRoute({ page: 'boot', credentials: session.credentials });
            try { return await enter(session, signal); }
            catch (error) {
              if (signal.aborted || problem(error).kind !== 'session') throw error;
              await forget(session.credentials);
              return { page: 'login', server: route.server, email };
            }
          })} />;
      case 'vaults':
        return <VaultChooser {...feedback} options={route.items} credentials={route.session.credentials} offline={route.session.offline}
          signOut={() => signOut(route.session.credentials)}
          reload={route.session.offline ? retryConnection : () => {
            if (route.restoring) void run(signal => resume(route.session.credentials, false, signal));
            else showVaults(route.session);
          }}
          open={vault => void run(async signal => ({
            page: 'documents', session: route.session, data: await loadCatalog(route.session, vault, signal),
          }), route.session, vault)} />;
      case 'documents':
        return <Documents key={route.data.vault.id} initial={route.data} session={route.session} resume={route.resume}
          retryConnection={retryConnection} reconnect={reconnectIfOnline}
          vaults={listed?.from === route.session ? listed.session : undefined}
          unreachable={unreachable} stranded={stranded}
          expired={() => expire(route.session)} signOut={() => signOut(route.session.credentials)}
          switching={switching} switchVault={(data, session) => navigate({ page: 'documents', data, session })} />;
    }
  }
}

export default function App() {
  const dark = useColorScheme() === 'dark';
  return <SafeAreaProvider>
    <StatusBar barStyle={Platform.OS === 'android' ? (dark ? 'light-content' : 'dark-content') : 'default'} />
    <ReaderApp />
  </SafeAreaProvider>;
}
