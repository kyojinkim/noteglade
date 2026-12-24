import type { Entry, Vault } from '../server/catalog';
import { ReaderError } from '../server/client';
import type { SavedItem, StoredAsset } from './library';

export interface Command {
  op: string; base: string; account: string;
  vault?: string; kind?: string; ids?: string[]; blob?: string; entry?: Entry;
}

// The commands that store what the server refused, and those that only read.
export const refusals: ReadonlySet<string> = new Set(['pendingAccount', 'pending', 'clearVault', 'revokeAsset']);
export const reads: ReadonlySet<string> = new Set(['items', 'vaults', 'vaultIds', 'read', 'auditRead', 'open', 'search',
  'dashboards', 'dashboardApproval', 'hasAsset', 'openVerified']);

// Refusals that this phone could not store, for example because its disk is full. They count all the same, also
// offline, until a later command stores them. No other place outlives the app then.
const owed = new Map<string, Command>();
let settling: Promise<void> | undefined;

export const owing = () => owed.size > 0;
export const owe = (command: Command) => { owed.set(JSON.stringify(command), command); };
export function forgive({ base, account }: Command) {
  for (const [key, command] of owed) if (command.base === base && command.account === account) owed.delete(key);
}

// In one go for all callers. A second try after the document was stored again would suspend it once more.
export function settle(send: (command: Command) => Promise<unknown>) {
  return settling ??= (async () => {
    for (const [key, command] of [...owed]) {
      try { await send(command); }
      catch (error) { if (!(error instanceof ReaderError) || error.kind === 'storage') throw error; }
      owed.delete(key);
    }
  })().finally(() => { settling = undefined; });
}

// A refusal of single documents or files of this vault is still owed. The storage then counts them as readable.
export const owedWithin = (base: string, account: string, vault: string) => [...owed.values()].some(item =>
  item.base === base && item.account === account && item.vault === vault &&
  (item.op === 'revokeAsset' || (item.op === 'pending' && !!item.ids)));

// Gives an answer of the storage as if it held what is still owed.
export function conceal<T>({ op, base, account, vault, entry }: Command, answer: T): T {
  if (!owed.size) return answer;
  const due = [...owed.values()].filter(item => item.base === base && item.account === account);
  const whole = (id?: string) => due.some(item => item.op === 'pendingAccount' ||
    (item.vault === id && (item.op === 'clearVault' || (item.op === 'pending' && !item.ids))));
  const named = (kind: Entry['kind'], id?: string) => !!id && due.some(item =>
    item.op === 'pending' && item.vault === vault && item.kind === kind && !!item.ids?.includes(id));
  const document = ({ kind, id }: Pick<Entry, 'kind' | 'id'>) => whole(vault) || named(kind, id);
  const version = ({ blob, file }: Pick<StoredAsset, 'blob' | 'file'>) => whole(vault) || named('file', file) ||
    due.some(item => item.op === 'revokeAsset' && item.vault === vault && item.blob === blob);
  const cleared = due.some(item => item.op === 'clearVault' && item.vault === vault);
  switch (op) {
    case 'vaults': return (answer as Vault[]).filter(item => !whole(item.id)) as T;
    case 'search': return (answer as Entry[]).filter(item => !document(item)) as T;
    case 'items': return (answer as SavedItem[]).map(item => {
      const hidden = document(item.entry);
      const assets = item.assets.map(asset => hidden || version(asset) ? { ...asset, pending: true } : asset);
      const blocked = assets.some(asset => asset.pending);
      return { ...item, assets, partial: item.partial || blocked, pending: item.pending || hidden || (item.entry.kind === 'file' && blocked) };
    }) as T;
    case 'read':
    case 'open':
      if (!entry || document(entry) || (op === 'open' && version(answer as StoredAsset))) throw new ReaderError('missing');
      return answer;
    // The approval of a page goes with the vault that is to be deleted. A vault that only waits for its check keeps it.
    case 'dashboards': return (cleared ? [] : answer) as T;
    case 'dashboardApproval': return (cleared ? null : answer) as T;
    default: return answer;
  }
}
