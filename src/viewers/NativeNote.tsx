import { layout } from '../screens/ui';
import { Platform } from 'react-native';
import { requireNativeView } from 'expo';
import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { ViewProps } from 'react-native';
import type { Catalog } from '../server/catalog';
import type { Client } from '../server/client';
import type { DocumentInfo } from '../screens/ReaderHeader';
import { keyOf } from '../screens/library/model';
import { AttachmentOwner, CopyContext } from '../storage/Copies';
import { bookmark, compile, resume, source } from './blocks';
import { useFile } from './Media';

const Note = requireNativeView<ViewProps & {
  page: string; blocks: string;
  onNoteAction: (event: { nativeEvent: { action: string; value: string } }) => void;
}>('ReaderIO', 'ReaderNoteView');

const AndroidNote = requireNativeView<ViewProps & {
  page: string; blocks: string;
  onScreenAction: (event: { nativeEvent: { action: string; value: string } }) => void;
}>('ReaderIO', 'ReaderScreenView');

interface Access { client: Client; data: Catalog; expired: () => void }
interface Props extends Access {
  title: string; detail: string; info: DocumentInfo; home: boolean; full: boolean; loading: boolean; fontSize: number;
  path: string; content?: string; raw: boolean; error?: string; linkError?: string; topInset: number;
  open: (path: string, handle?: string, caption?: string) => void;
  retry: () => void; closeLinkError: () => void;
  back: () => void; expand: () => void; options: () => void;
  // The block at the top of the screen.
  start?: number; moved: (block: number) => void;
}
interface File { handle?: string; error?: string }

// Own the verified file for one inline image while the note stays open.
function InlineFile({ report, ...props }: Access & { path: string; report: (path: string, file?: File) => void }) {
  const { handle, error } = useFile(props);
  const changed = useEffectEvent((file?: File) => report(props.path, file));
  useEffect(() => { changed({ handle, error }); }, [handle, error]);
  useEffect(() => () => changed(undefined), []);
  return null;
}

export function NativeNote({ client, data, expired, path, content, raw, open, ...props }: Props) {
  const owner = useContext(AttachmentOwner);
  const copies = useContext(CopyContext);
  // Without a connection the images saved with this note are not in the list of files. One string, so the note
  // is not compiled again when another item changes.
  const saved = copies?.access.offline && owner ?
    copies.items.find(item => keyOf(item.entry) === keyOf(owner))?.assets.map(asset => asset.path).join('\n') : undefined;
  const note = useMemo(() => content ? raw ? source(content) : compile(content, path, data.entries, saved?.split('\n')) : undefined,
    [content, path, raw, data.entries, saved]);
  const blocks = useMemo(() => JSON.stringify(note?.blocks ?? []), [note]);
  const [wanted, setWanted] = useState<Record<string, number>>({});
  const [files, setFiles] = useState<Record<string, File | undefined>>({});

  function act({ nativeEvent: { action, value } }: { nativeEvent: { action: string; value: string } }) {
    const index = Number(value);
    const image = note?.images[index];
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
        if (target) open(target);
        break;
      }
      // Request a file only when its block comes near the screen.
      case 'load': if (image) setWanted(items => image in items ? items : { ...items, [image]: 0 }); break;
      case 'reload': if (image) setWanted(items => ({ ...items, [image]: (items[image] ?? 0) + 1 })); break;
      case 'image': {
        // The index of the image, then the caption of the one that was tapped.
        const [at, ...caption] = value.split('\n');
        const tapped = note?.images[Number(at)];
        const handle = tapped && files[tapped]?.handle;
        if (handle) open(tapped, handle, caption.join('\n') || undefined);
        break;
      }
    }
  }

  const { title, detail, info, home, full, loading, error, linkError, fontSize, topInset, start } = props;
  const place = note && content && !raw ? resume(note, content, start) : {};
  const page = JSON.stringify({
    kind: 'reader', title, detail, info, home, full, loading, error, linkError, fontSize, raw, ...place, empty: content === '',
    images: note?.images.map(path => ({
      path: Platform.OS === 'android' ? path : undefined, handle: files[path]?.handle, error: files[path]?.error,
    })) ?? [],
  });
  return <>
    {Object.entries(wanted).map(([path, attempt]) => note?.images.includes(path) &&
      <InlineFile key={path + '\n' + attempt} client={client} data={data} expired={expired} path={path}
        report={(path, file) => setFiles(items => ({ ...items, [path]: file }))} />)}
    {Platform.OS === 'android' ? <AndroidNote style={layout.flex} page={page} blocks={blocks} onScreenAction={act} /> : <Note style={[layout.flex, { marginTop: -topInset }]} page={page} blocks={blocks} onNoteAction={act} />}
  </>;
}
