import { layout } from '../screens/ui';
import { Alert, Linking, Platform } from 'react-native';
import { requireNativeView } from 'expo';
import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { ViewProps } from 'react-native';
import type { Note as Text } from '../reader/documents';
import type { Catalog } from '../server/catalog';
import type { Client } from '../server/client';
import type { DocumentInfo } from '../screens/ReaderHeader';
import { keyOf } from '../screens/library/model';
import { AttachmentOwner, CopyContext } from '../storage/Copies';
import { colored } from './code';
import { bookmark, compile, resume, source } from './blocks';
import { assetOf, documentAt, targetKey, type Kept, type Target } from './links';
import { useFile } from './Media';

const Note = requireNativeView<ViewProps & {
  page: string; blocks: string;
  onNoteAction: (event: { nativeEvent: { action: string; value: string } }) => void;
}>('ReaderIO', 'ReaderNoteView');

const AndroidNote = requireNativeView<ViewProps & {
  page: string; blocks: string;
  onScreenAction: (event: { nativeEvent: { action: string; value: string } }) => void;
}>('ReaderIO', 'ReaderScreenView');

// What a link can say about the copy of its document on this phone. Empty when there is nothing to say.
type LinkState = 'saved' | 'partial' | 'unsaved' | '';

interface File { handle?: string; blob?: string; error?: string; kept?: boolean; own?: boolean }
interface Access { client: Client; data: Catalog; expired: () => void }
interface Props extends Access {
  title: string; detail: string; info: DocumentInfo; home: boolean; full: boolean; loading: boolean; fontSize: number;
  path: string; text?: Text; raw: boolean; error?: string; linkError?: string; topInset: number;
  // On Android, what covers the end of the text. SwiftUI knows its own insets.
  bottomInset?: number;
  open: (target: Target, file?: File, caption?: string) => void;
  // An image of this note has another file, or none.
  changed?: (target: Target, file?: File) => void;
  // A link to a document that is not on this phone was tapped without a connection.
  unsaved?: () => void;
  // Grows when the reader asks for this note again. Its images load again too, behind the ones on screen.
  reloads: number;
  retry: () => void; closeLinkError: () => void;
  back: () => void; expand: () => void; options: () => void;
  // The block at the top of the screen.
  start?: number; moved: (block: number) => void;
}

// The reader sees where a link leads before another app opens it.
function leave(address: string) {
  Alert.alert('Open external link?', address, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Open link', onPress: () => void Linking.openURL(address)
      .catch(() => Alert.alert('Couldn’t open link', 'No app on this device can open it.')) },
  ]);
}

// Own the verified file for one inline image while the note stays open.
function InlineFile({ report, reloads, ...props }: Access & { target: Target; reloads: number; report: (target: Target, file?: File) => void }) {
  const { handle, blob, error, kept, own } = useFile(props, undefined, { reloads });
  const changed = useEffectEvent((file?: File) => report(props.target, file));
  useEffect(() => { changed({ handle, blob, error, kept, own }); }, [handle, blob, error, kept, own]);
  useEffect(() => () => changed(undefined), []);
  return null;
}

export function NativeNote({ client, data, expired, path, text, raw, open, ...props }: Props) {
  const content = text?.content;
  const owner = useContext(AttachmentOwner);
  const copies = useContext(CopyContext);
  const items = copies?.items, offline = !!copies?.access.offline;
  // A link of a saved text follows the document that it led to when the text was saved. An image stays at its path.
  const kept = useMemo((): Kept | undefined => text?.assets && {
    assets: text.assets, wiki: text.wiki && new Map(Object.entries(text.wiki)), offline,
  }, [text, offline]);
  const note = useMemo(() => content ? raw ? source(content) : compile(content, path, data.entries, kept) : undefined,
    [content, path, raw, data.entries, kept]);
  const ownerKey = owner && keyOf(owner);
  // Sent beside the blocks, so a finished download changes the marks without another compile.
  const states = useMemo(() => {
    if (!items || !note) return [];
    const kept = new Map(items.filter(item => !item.pending).map(item => [keyOf(item.entry), item]));
    const own = ownerKey === undefined ? undefined : kept.get(ownerKey);
    return note.links.map((target): LinkState => {
      const entry = documentAt(data.entries, target, owner);
      // Another document can have the path that this note had when its text was read.
      if (entry && ownerKey !== undefined ? keyOf(entry) === ownerKey : target.path === path) return '';
      const copy = entry && kept.get(keyOf(entry));
      if (copy) return copy.partial ? 'partial' : 'saved';
      // A file shown in this note is saved with it.
      if (own && assetOf(own.assets.filter(asset => !asset.pending), target)) return 'saved';
      // In a note that is not saved, almost no link is. Offline, a missing document looks the same as an unsaved one.
      return offline || (own && entry) ? 'unsaved' : '';
    });
  }, [items, note, owner, ownerKey, data.entries, path, offline]);
  // An error takes the place of the text.
  const failed = !!props.error;
  const blocks = useMemo(() => JSON.stringify(failed ? [] : colored(note?.blocks ?? [])), [note, failed]);
  const [wanted, setWanted] = useState<Record<string, number>>({});
  const [files, setFiles] = useState<Record<string, File | undefined>>({});

  function act({ nativeEvent: { action, value } }: { nativeEvent: { action: string; value: string } }) {
    const index = Number(value);
    const image = note?.images[index] && targetKey(note.images[index]);
    switch (action) {
      case 'back': props.back(); break;
      case 'full': props.expand(); break;
      case 'options': props.options(); break;
      case 'retry': props.retry(); break;
      case 'linkError': props.closeLinkError(); break;
      case 'position': {
        const [block, row] = value.split(':').map(Number);
        if (note && block !== undefined && Number.isSafeInteger(block)) props.moved(bookmark(note, block, row));
        break;
      }
      case 'link': {
        const target = note?.links[index];
        if (offline && (!target || states[index] === 'unsaved')) props.unsaved?.();
        else if (target) open(target);
        break;
      }
      case 'web': {
        const address = value ? note?.web?.[index] : undefined;
        if (address) leave(address);
        break;
      }
      // Request a file only when its block comes near the screen.
      case 'load': if (image) setWanted(items => image in items ? items : { ...items, [image]: 0 }); break;
      case 'reload': if (image) setWanted(items => ({ ...items, [image]: (items[image] ?? 0) + 1 })); break;
      case 'image': {
        // The index of the image, then the caption of the one that was tapped.
        const [at, ...caption] = value.split('\n');
        const tapped = note?.images[Number(at)];
        const file = tapped && files[targetKey(tapped)];
        if (tapped && file?.handle) open(tapped, file, caption.join('\n') || undefined);
        break;
      }
    }
  }

  const { title, info, home, full, loading, error, linkError, fontSize, topInset, bottomInset, start } = props;
  // An image from its saved copy can be an older one than the text is. The enlarged image says the same.
  const detail = !offline && note?.images.some(target => files[targetKey(target)]?.kept) ? 'Saved copy' : props.detail;
  const place = note && content && !raw ? resume(note, content, start) : {};
  const page = JSON.stringify({
    kind: 'reader', title, detail, info, home, full, loading, error, linkError, fontSize, raw, bottom: Platform.OS === 'android' ? bottomInset : undefined, ...place, empty: content === '',
    links: states,
    images: note?.images.map(target => ({
      // A new text can show another image in the same place, before either file has loaded.
      key: targetKey(target), handle: files[targetKey(target)]?.handle, error: files[targetKey(target)]?.error,
    })) ?? [],
  });
  return <>
    {note?.images.map(target => [target, wanted[targetKey(target)]] as const).map(([target, attempt]) => attempt !== undefined &&
      <InlineFile key={targetKey(target) + '\n' + attempt} client={client} data={data} expired={expired} target={target} reloads={props.reloads}
        report={(target, file) => {
          setFiles(items => ({ ...items, [targetKey(target)]: file }));
          props.changed?.(target, file);
        }} />)}
    {Platform.OS === 'android' ? <AndroidNote style={layout.flex} page={page} blocks={blocks} onScreenAction={act} /> : <Note style={[layout.flex, { marginTop: -topInset }]} page={page} blocks={blocks} onNoteAction={act} />}
  </>;
}
