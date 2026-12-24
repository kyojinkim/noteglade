import { useEffect, useState } from 'react';
import type { Catalog, Vault } from '../server/catalog';
import { listVaults, loadCatalog } from '../storage/downloads';
import { passing, problem } from '../server/client';
import { PATIENCE, type Job, type Opening, type Scope, type Session } from '../server/session';
import { VaultChooser } from './Connect';

interface Props {
  scope: Scope;
  currentId: string;
  session: Session;
  open: (data: Catalog, session: Session) => void;
  close: () => void;
  signOut: () => void;
  expired: () => void;
  retryConnection?: () => void;
  // A request is slow or got no answer. The vaults on this phone may be all there is.
  stranded?: (session: Session, job: Job, vault?: Vault, opening?: Opening) => Promise<Vault[]>;
}

export function VaultSwitch({ scope, currentId, session, open, close, signOut, expired, retryConnection, stranded }: Props) {
  const [options, setOptions] = useState<Vault[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();

  function request(vault?: Vault) {
    setBusy(true);
    setError(undefined);
    void load(vault);
  }

  async function load(vault?: Vault) {
    const job = scope.begin();
    const request = vault && loadCatalog(session, vault, job.signal);
    const slow = setTimeout(() => void stranded?.(session, job, vault, request && { request, vaults: options }), PATIENCE);
    try {
      if (request) {
        const next = await request;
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
        if (passing(problem(err))) void stranded?.(session, job, vault).then(kept => {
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
