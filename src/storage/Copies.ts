import { createContext, useContext, useState } from 'react';
import { Alert, Platform } from 'react-native';
import type { Note } from '../reader/documents';
import { keyOf, titleOf } from '../screens/library/model';
import type { Entry } from '../server/catalog';
import { active, closing, passing, problem, unstored } from '../server/client';
import { denyVault, holdAccess, holdNotes, reconcileSaved, suspendVault } from './access';
import { needsNoSpace, saveCopy, type Access } from './downloads';
import { removeItem, savedItems, unpin, type SavedItem, type StoredAsset } from './library';

type Source = Note | StoredAsset;
interface Copies {
  access: Access;
  items: SavedItem[];
  working?: string;
  allowed: boolean;
  manage: (item: SavedItem) => void;
  save: (entry: Entry, current?: Source) => void;
  failed: (entry: Entry | undefined, reason: unknown) => void;
  // An open document is still waiting for the server.
  waiting: (entry: Entry) => void;
  holdNotes: (entries: readonly Entry[]) => void;
  // A dashboard got the whole list of notes. It counts like the one that the app loads.
  listed: (notes: string[]) => void;
}
export const CopyContext = createContext<Copies | undefined>(undefined);
export const AttachmentOwner = createContext<Entry | undefined>(undefined);

// A copy keeps the path that it was saved with until the next check, also when its document has moved.
export function copyOf(items: readonly SavedItem[] | undefined, entry: Entry): Entry {
  const path = items?.find(item => keyOf(item.entry) === keyOf(entry))?.entry.path;
  return path === undefined || path === entry.path ? entry : { ...entry, path };
}

export function useCopy(entry?: Entry, current?: Source) {
  const copies = useContext(CopyContext);
  if (!entry || !copies) return;
  const key = keyOf(entry);
  const saved = copies.items.find(item => keyOf(item.entry) === key && !item.pending);
  if (copies.working === key) return { label: 'Saving…', status: 'Saving…', saved: false, icon: 'arrow.down.circle.dotted' as const, action: () => {} };
  if (saved) return {
    label: saved.partial ? 'Partially saved' : 'Saved offline', status: saved.partial ? 'Partially saved' : undefined, saved: !saved.partial, icon: 'checkmark.circle.fill' as const,
    action: () => copies.manage(saved),
  };
  if (!current || copies.access.offline || !copies.allowed) return;
  return { label: 'Save offline', status: undefined, saved: false, icon: 'arrow.down.circle' as const, action: () => copies.save(entry, current) };
}

const device = () => Platform.OS === 'android' ? 'phone' : 'iPhone';

interface Actions {
  access: Access;
  items: SavedItem[];
  allowed: boolean;
  controller: AbortController;
  changed: (items: SavedItem[]) => void;
  expired: () => void;
  denied: () => void;
  // A document with a saved copy got no answer from the server.
  doubt: () => void;
  checking: boolean;
}

export function useCopies({ access, items, allowed, controller, changed, expired, denied, doubt, checking }: Actions): Copies {
  const [working, setWorking] = useState<{ key: string; signal: AbortSignal }>();
  const { scope, offline, data } = access;
  const { signal } = controller;
  const running = working?.signal === signal ? working.key : undefined;
  const find = (entry: Entry) => items.find(item => keyOf(item.entry) === keyOf(entry));
  async function update() {
    const next = await savedItems(scope);
    if (!signal.aborted) changed(next);
  }
  async function holdDashboardNotes(entries: readonly Entry[]) {
    if (signal.aborted || offline) return;
    const ids = new Set(entries.map(entry => entry.id));
    changed(items.map(item => item.entry.kind === 'note' && ids.has(item.entry.id) ? { ...item, pending: true } : item));
    try {
      await holdNotes(scope, [...ids], signal);
      if (!signal.aborted) await update();
    } catch { if (!signal.aborted) denied(); }
  }
  function listed(notes: string[]) {
    // The open documents and the marks follow the holds.
    reconcileSaved(scope, 'note', notes.map(id => ({ kind: 'note', id })), signal)
      .catch(() => { if (!signal.aborted) denied(); });
  }
  async function failed(entry: Entry | undefined, error: unknown) {
    if (signal.aborted || offline) return;
    const reason = problem(error);
    if (passing(reason)) return entry && waiting(entry);
    try {
      if (reason.confirmed) {
        const cleanup = denyVault(scope, signal);
        denied();
        await cleanup;
      } else if (closing(reason)) {
        await suspendVault(scope, reason.message);
      } else if (entry) {
        needsNoSpace(scope, entry, reason);
        // Also without a copy, because its preview and its words for the search are on this phone.
        await holdAccess(scope, entry, reason, signal);
        if (!signal.aborted) await update();
      }
    } catch { if (!signal.aborted) denied(); }
  }
  function waiting(entry: Entry) {
    const copy = find(entry);
    if (!signal.aborted && !offline && copy && !copy.pending) doubt();
  }
  async function perform(entry: Entry, task: () => Promise<void>) {
    if (signal.aborted) return;
    if (running || checking) {
      Alert.alert('Downloads in progress', 'Please try again when the current check finishes.');
      return;
    }
    setWorking({ key: keyOf(entry), signal });
    try {
      await task();
      await update();
    } catch (error) {
      if (signal.aborted) return;
      const reason = problem(error);
      if (reason.kind === 'session') { expired(); return; }
      if (!unstored(reason)) await failed(entry, reason);
      if (signal.aborted) return;
      if (reason.kind === 'full') Alert.alert('Not enough storage', `Free up some space on this ${device()}, then try again.`);
      else Alert.alert('Couldn’t update download', reason.message);
    } finally {
      if (!signal.aborted) setWorking(undefined);
    }
  }
  function save(entry: Entry, current?: Source) {
    const live = data.entries.find(item => keyOf(entry) === keyOf(item));
    if (!live || !allowed || offline) return;
    void perform(live, async () => {
      const previous = find(live);
      const partial = await saveCopy(access, live, signal, previous, current);
      active(signal);
      if (partial) Alert.alert('Text saved', 'Some embedded files are unavailable. Retry from Saved when connected.');
    });
  }
  function manage(item: SavedItem) {
    const { entry } = item;
    const remove = (erase: boolean) => {
      void perform(entry, () => (erase ? removeItem : unpin)(scope, entry));
    };
    const message = `Changes only affect this ${device()}. The original stays in your vault.`;
    if (Platform.OS === 'android' && !offline && allowed) {
      // Android dialogs expose at most three buttons.
      Alert.alert(titleOf(entry), message, [
        { text: item.partial ? 'Retry download' : 'Refresh download', onPress: () => save(entry) },
        { text: 'Remove…', onPress: () => Alert.alert(titleOf(entry), message, [
          { text: 'Stop keeping offline', onPress: () => remove(false) },
          { text: 'Remove download', onPress: () => remove(true) },
          { text: 'Cancel', style: 'cancel' },
        ]) },
        { text: 'Cancel', style: 'cancel' },
      ]);
      return;
    }
    Alert.alert(titleOf(entry), message, [
      ...(!offline && allowed ? [{ text: item.partial ? 'Retry download' : 'Refresh download', onPress: () => save(entry) }] : []),
      { text: 'Stop keeping offline', onPress: () => remove(false) },
      { text: 'Remove download', style: 'destructive', onPress: () => remove(true) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }
  return { access, items, allowed, working: running, manage, save, failed, waiting, holdNotes: holdDashboardNotes, listed };
}
