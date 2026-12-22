import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { expo } from '../../app.json';
import type { DashboardApprovals } from '../dashboard/approvals';
import type { ApprovedDashboard } from '../storage/library';
import { isReturnLimit, returnLimits, type ReturnLimit } from '../storage/returnLimit';
import { chooseReturnLimit, returnLimit, type Credentials } from '../storage/secrets';
import type { Catalog, Entry } from '../server/catalog';
import { CLOUD } from '../server/client';
import { leaf, titleOf } from './library/model';
import { NativeScreen } from './Native';

interface Props {
  credentials: Credentials;
  data: Catalog;
  home?: Entry;
  personal: boolean;
  recentCount: number;
  approvals: DashboardApprovals;
  downloads: { allowed: boolean; usage: string; change: (allow: boolean) => void; view: () => void };
  chooseHome: () => void;
  resetHome: () => void;
  switchVault: () => void;
  refresh: () => void;
  signOut: () => void;
  clearHistory: () => void;
}

function useApproved(store: DashboardApprovals) {
  const [pages, setPages] = useState<ApprovedDashboard[] | null>();
  const [retry, reload] = useState(0);
  useEffect(() => {
    let stale = false;
    store.list().then(items => { if (!stale) setPages(items); }, () => { if (!stale) setPages(null); });
    return () => { stale = true; };
  }, [store, retry]);
  function revoke(page: ApprovedDashboard) {
    void store.forget(page.id).then(() => setPages(items => items?.filter(item => item.id !== page.id)),
      () => Alert.alert('Couldn’t remove saved access', 'Unlock your device and try again.'));
  }
  return { pages, revoke, reload: () => reload(n => n + 1) };
}

const limitChoices = Object.entries(returnLimits).map(([id, { label }]) => ({ id: id as ReturnLimit, label }));

function returnNote(limit?: ReturnLimit) {
  if (limit === 'never') return 'The app always starts at Home.';
  if (limit === 'always') return 'The app opens the page you were reading.';
  return 'Within this time, the app opens the page you were reading. After that, it opens Home.';
}

function useReturnLimit(credentials: Credentials) {
  // Undefined until the stored choice is known, so that a wrong one never shows.
  const [limit, setLimit] = useState<ReturnLimit>();
  useEffect(() => {
    let stale = false;
    returnLimit(credentials).then(value => { if (!stale) setLimit(value); }, () => {});
    return () => { stale = true; };
  }, [credentials]);
  function choose(next: ReturnLimit) {
    setLimit(next);
    void chooseReturnLimit(credentials, next).catch(() => {
      setLimit(limit);
      Alert.alert('Couldn’t save this setting', 'Unlock your device and try again.');
    });
  }
  return { limit, choose };
}

function titleIn(data: Catalog, page: ApprovedDashboard) {
  const live = data.entries.find(item => item.kind === 'note' && item.id === page.id && item.path === page.path);
  return live ? titleOf(live) : leaf(page.path);
}

export function Settings({ approvals, credentials, data, downloads, home, personal, recentCount, ...options }: Props) {
  const { base, email } = credentials;
  const { limit, choose } = useReturnLimit(credentials);
  const { pages, revoke, reload } = useApproved(approvals);
  const page = {
    kind: 'settings', vault: data.vault.name, host: base.slice(8), cloud: base === CLOUD, email,
    home: home ? titleOf(home) : 'Choose a page', personal,
    recent: recentCount, version: expo.name + ' · ' + expo.version,
    downloads: { allowed: downloads.allowed, usage: downloads.usage },
    returning: { limit, choices: limitChoices, note: returnNote(limit) },
    access: pages ? 'ready' : pages === null ? 'failed' : 'loading',
    dashboards: pages?.map(page => ({ id: page.id, path: page.path, title: titleIn(data, page) })) ?? [],
  };
  const actions: Record<string, (() => void) | undefined> = {
    switch: options.switchVault, home: options.chooseHome, resetHome: options.resetHome,
    refresh: options.refresh, saved: downloads.view, signOut: options.signOut,
  };
  function act(action: string, value: string) {
    switch (action) {
      case 'downloads': downloads.change(value === 'on'); break;
      case 'return': if (isReturnLimit(value)) choose(value); break;
      case 'clear': options.clearHistory(); break;
      case 'reload': reload(); break;
      case 'revoke': {
        const found = pages?.find(page => page.id === value);
        if (found) revoke(found);
        break;
      }
      default:
        actions[action]?.();
    }
  }
  return <NativeScreen page={page} act={act} />;
}
