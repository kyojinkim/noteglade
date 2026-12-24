import { useEffect, useState } from 'react';
import type { Catalog, Vault } from '../server/catalog';
import { listVaults, loadCatalog } from '../storage/downloads';
import { passing, problem } from '../server/client';
import { PATIENCE, Scope, type Session } from '../server/session';
import { VaultChooser } from './Connect';

interface Props {
  currentId: string;
  session: Session;
  open: (data: Catalog, session: Session) => void;
  close: () => void;
  signOut: () => void;
  expired: () => void;
  retryConnection?: () => void;
  // A request is slow or got no answer. The vaults on this phone may be all there is.
  stranded?: (session: Session, signal: AbortSignal, vault?: Vault) => Promise<Vault[]>;
}

export function VaultSwitch({ currentId, session, open, close, signOut, expired, retryConnection, stranded }: Props) {
  const [options, setOptions] = useState<Vault[]>([]);
  const [scope] = useState(() => new Scope());
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();

  function request(vault?: Vault) {
    setBusy(true);
    setError(undefined);
    void load(vault);
  }

  async function load(vault?: Vault) {
    const job = scope.begin();
    const slow = setTimeout(() => void stranded?.(session, job.signal, vault), PATIENCE);
    try {
      if (vault && vault.id !== currentId) {
        const next = await loadCatalog(session, vault, job.signal);
        if (job.current()) open(next, session);
        return;
      }
      const items = await listVaults(session, job.signal);
      if (!job.current()) return;
      setOptions(items);
    } catch (err) {
      if (!job.current()) return;
      if (problem(err).kind === 'session') expired();
      else {
        setError(problem(err).message);
        if (passing(problem(err))) void stranded?.(session, job.signal, vault).then(kept => {
          if (job.current()) setOptions(items => items.length ? items : kept);
        });
      }
    } finally {
      clearTimeout(slow);
      if (job.current()) setBusy(false);
    }
  }

  useEffect(() => {
    void load();
    return () => scope.cancel();
    // The switcher is mounted once per vault and session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  return <VaultChooser credentials={session.credentials} currentId={currentId} offline={session.offline}
    options={options} open={item => item.id === currentId ? close() : request(item)}
    busy={busy} error={error} back={close} signOut={signOut}
    reload={session.offline && retryConnection ? retryConnection : () => request()} />;
}
