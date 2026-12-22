import { useAndroidBack } from './androidBack';
import { useState } from 'react';
import { compile, source } from '../viewers/blocks';
import type { Credentials } from '../storage/secrets';
import type { Vault } from '../server/catalog';
import { CLOUD, type Server } from '../server/client';
import { NativeScreen } from './Native';

interface Feedback { busy: boolean; error?: string }

export function Connect({ initial = '', busy, error, probe }: Feedback & { probe: (address: string) => void; initial?: string }) {
  const [submitted, setSubmitted] = useState<string>();
  const [draft, setDraft] = useState<{ initial: string; cloud: boolean }>();
  const [preview, show] = useState(false);
  const [raw, toggle] = useState(false);
  useAndroidBack(preview, () => { show(false); toggle(false); });
  if (preview) {
    const text = `# Welcome to NoteGlade

This sample lives on your phone. You can explore it without connecting to a server.

## Read your own notes

1. Sign in with your Baalda email and password.
2. Choose a vault.
3. Search for a title or folder path, then open a note.

> For a self-hosted account, enter your own HTTPS address before signing in.

## A reading list

- [x] Try a sample note
- [ ] Open a vault
- [ ] Follow a link to another note

Tap **View source** to see the Markdown behind this page.`;
    const note = raw ? source(text) : compile(text, 'Welcome.md', []);
    return <NativeScreen page={{ kind: 'reader', preview, raw, blocks: note.blocks }}
      act={action => { if (action === 'source') toggle(!raw); else if (action === 'back') { show(false); toggle(false); } }} />;
  }
  return <NativeScreen page={{ kind: 'connect', initial: initial === CLOUD ? '' : initial, cloud: initial === CLOUD, ...draft, submitted, busy, error }}
    act={(action, address, mode) => {
      if (busy) return;
      if (action === 'preview') {
        if (mode === 'server' || mode === 'cloud') setDraft({ initial: address, cloud: mode === 'cloud' });
        show(true);
      } else if (action === 'cloud' || action === 'server') {
        setSubmitted(action === 'cloud' ? 'cloud' : 'server:' + address);
        probe(action === 'cloud' ? CLOUD : address);
      }
    }} />;
}

export function SignIn({ server: { base }, email = '', expired = false, busy, error, login, back }: Feedback & {
  server: Server; login: (email: string, password: string) => void; back: () => void;
  email?: string; expired?: boolean;
}) {
  useAndroidBack(true, () => { if (!busy) back(); });
  return <NativeScreen page={{ kind: 'signIn', host: base.slice(8), cloud: base === CLOUD, email, expired, busy, error }}
    act={(action, address, password) => {
      if (busy) return;
      if (action === 'back') back();
      else if (action === 'signIn') login(address, password);
    }} />;
}

export function VaultChooser({ credentials: { email, base }, options, busy, error, currentId, back, offline = false, ...actions }: Feedback & {
  credentials: Credentials; options: Vault[]; open: (item: Vault) => void; signOut: () => void; reload: () => void;
  currentId?: string; back?: () => void; offline?: boolean;
}) {
  return <NativeScreen page={{ kind: 'vaults', email, host: base.slice(8), switching: !!back, offline, busy, error,
    current: currentId, vaults: options.map(({ id, name, org }) => ({ id, name, work: !!org })) }}
    act={(action, value) => {
      if (action === 'back') back?.();
      else if (action === 'signOut') actions.signOut();
      else if (busy) return;
      else if (action === 'reload') actions.reload();
      else if (action === 'open') {
        const vault = options.find(item => item.id === value);
        if (vault && vault.id === currentId && back) back();
        else if (vault) actions.open(vault);
      }
    }} />;
}
