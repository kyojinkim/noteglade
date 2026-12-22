import { ReaderHeader, ReaderViewport, useReaderInsets } from './ReaderHeader';
import { NativeScreen } from './Native';

interface Props { vault: string; browse: () => void; choose: () => void; offline?: boolean }

export function LibraryStatus({ vault, browse, choose, offline }: Props) {
  const insets = useReaderInsets(false, offline);
  return <ReaderViewport {...insets} header={
    <ReaderHeader title="Home" detail={vault} mode="empty" statusInset={insets.statusInset} />}>
    <NativeScreen act={action => { if (action === 'choose') choose(); else browse(); }}
      page={{ kind: 'status', busy: false, icon: 'house', title: 'Home unavailable',
        detail: 'Choose an existing note or HTML page.', actions: [
          { id: 'choose', label: 'Choose Home', role: 'primary' }, { id: 'browse', label: 'Browse files' },
        ] }} />
  </ReaderViewport>;
}
