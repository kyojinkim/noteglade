import type { Entry, Vault } from '../server/catalog';
import { ReaderError, unstored } from '../server/client';
import type { SavedItem, StoredAsset } from './library';

export interface Command {
  op: string; base: string; account: string;
  vault?: string; kind?: string; ids?: string[]; blob?: string; entry?: Entry;
}

// The commands that store what the server refused, and those that make something readable or usable.
export const refusals: ReadonlySet<string> = new Set(['pendingAll', 'pendingAccount', 'pending', 'clearVault', 'revokeAsset']);
// Those that show and allow nothing, so they may go on while it is not known what is owed.
export const harmless: ReadonlySet<string> = new Set([...refusals, 'clearAccount', 'remove', 'unpin', 'revokeDashboard', 'vaultIds']);
export const grants: ReadonlySet<string> = new Set(['put', 'remember', 'auditResult', 'approveDashboard']);

// Refusals that this phone could not store, for example because its disk is full. They count all the same, also
// offline, until a later command stores them. A file that needs no new space keeps them for the next start.
interface Notes { readOwed(): Promise<string>; writeOwed(text: string): Promise<void> }
const owed = new Map<string, Command>();
let recalled = false;
// The file does not hold what is owed now.
let stale = false;

export const owing = () => !recalled || stale || owed.size > 0;
const add = (command: Command) => owed.set(JSON.stringify(command), command);

// Once for each start, before any other command. While the file cannot be read, nothing says what may be shown.
export async function recall(notes: Notes, { base, account }: Command) {
  if (recalled) return;
  const text = await notes.readOwed();
  if (recalled) return;
  const early = owed.size > 0;
  try { for (const command of text ? JSON.parse(text) as Command[] : []) add(command); }
  // The phone went off while it was written. Something was refused, so every copy of every account waits for the server.
  catch { add({ op: 'pendingAll', base, account }); }
  recalled = true;
  // A refusal that came while the file could not be read is not in it yet.
  if (early) stale = true;
}

// Without the file, for example because the disk was full from the start, the refusals still count until the app ends.
async function write(notes: Notes) {
  stale = true;
  // The file can hold more than is known now.
  if (!recalled) return;
  const all = [...owed.values()], text = (commands: Command[]) => `[${[...new Set(commands.map(item => JSON.stringify(item)))].join()}]`;
  // Too many documents for the file. Then their whole vault waits, or in the end the whole account.
  const [short] = [
    () => all, () => all.map(({ op, base, account, vault, blob }) => ({ op, base, account, vault, blob })),
    () => all.map(({ op, base, account }) => ({ op: op === 'pendingAll' ? op : 'pendingAccount', base, account })),
  ].map(commands => text(commands())).filter((value, i) => value.length <= 250_000 || i === 2);
  stale = false;
  await notes.writeOwed(short!).catch(error => { stale = true; throw error; });
}

export async function owe(notes: Notes, command: Command) {
  add(command);
  await write(notes).catch(() => {});
}
export async function forgive(notes: Notes, { base, account }: Command) {
  const own = [...owed].filter(([, command]) => command.op !== 'pendingAll' && command.base === base && command.account === account);
  for (const [key] of own) owed.delete(key);
  if (own.length) await write(notes).catch(() => {});
}

// One caller at a time. A second try after the document was stored again would suspend it once more. For the same
// reason this fails while the file still names a refusal that is done.
export async function settle(notes: Notes, send: (command: Command) => Promise<unknown>) {
  try {
    for (const [key, command] of [...owed]) {
      try { await send(command); }
      catch (error) { if (!(error instanceof ReaderError) || unstored(error)) throw error; }
      owed.delete(key);
      stale = true;
    }
  } finally { if (stale) await write(notes); }
}

// A refusal of single documents or files of this vault is still owed. The storage then counts them as readable.
export const owedWithin = (base: string, account: string, vault: string) => [...owed.values()].some(item =>
  item.base === base && item.account === account && item.vault === vault &&
  (item.op === 'revokeAsset' || (item.op === 'pending' && !!item.ids)));

// Gives an answer of the storage as if it held what is still owed.
export function conceal<T>({ op, base, account, vault, entry }: Command, answer: T): T {
  if (!owed.size) return answer;
  const due = [...owed.values()].filter(item => item.op === 'pendingAll' || (item.base === base && item.account === account));
  const whole = (id?: string) => due.some(item => item.op === 'pendingAll' || item.op === 'pendingAccount' ||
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
