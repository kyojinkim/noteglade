import { active, check, closing, field, problem, ReaderError, record, type Client } from '../server/client';
import type { Catalog, Entry } from '../server/catalog';
import { AccessChanged, Queries, query, Unsupported } from './queries';
import { schedule } from './scheduler';

export type Permission = 'initial' | 'requested' | 'allowed' | 'denied';
export interface Host {
  platform?: 'ios' | 'android';
  client: Client;
  data: Catalog;
  entry: Entry;
  offline: boolean;
  theme: () => 'light' | 'dark';
  open: (path: string) => void;
  openExternal: (url: string) => Promise<unknown>;
  prompt: (url?: string) => void;
  permission: (value: Permission) => void;
  remembered?: () => boolean;
  notice: (message: string) => void;
  invalidate: (reason: 'access' | 'network') => void;
  // Every note that the server lists now.
  listed?: (notes: string[]) => void;
  onAccessError?: (error: ReaderError, entries?: readonly Entry[]) => void;
  expired: () => void;
}

const tokens = {
  light: {
    '--bg': '#ffffff', '--fg': '#151a23', '--surface': '#f1f3f6', '--muted': '#606875',
    '--accent': '#155ecc', '--accent-soft': '#e6f0ff', '--border': '#e5e8ec',
  },
  dark: {
    '--bg': '#151619', '--fg': '#f3f5f9', '--surface': '#27292e', '--muted': '#b0b7c2',
    '--accent': '#8bbdff', '--accent-soft': '#223552', '--border': '#303238',
  },
};

const quota = 64 * 1024;
const consentWindow = 5 * 60 * 1000;
const localMethods = new Set(['vault.info', 'state.get', 'state.set', 'app.openExternal']);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const offline = 'This dashboard needs a connection to read other notes, including ones saved on this phone.';

function external(params: unknown) {
  const input = record(params);
  const url = field(input.url);
  check(Object.keys(input).length === 1 && url.length <= 4096 && !/[\s\\\u202a-\u202e\u2066-\u2069]|%0[ad]/i.test(url));
  if (/^mailto:[^/?#]+@[^/?#]+(?:\?[^#]*)?$/i.test(url)) return url;
  const parsed = new URL(url);
  check(/^https:\/\/[^/]/i.test(url) && parsed.protocol === 'https:' && parsed.hostname &&
    !parsed.username && !parsed.password && !url.split('/')[2]?.includes('@'));
  return parsed.href;
}

export class Bridge {
  private readonly lease = new AbortController();
  private readonly queries: Queries;
  private state = new Map<string, unknown>();
  private access: Permission;
  private hasReadAccess = false;
  private pending?: {
    answer: Promise<boolean>;
    resolve: (allowed: boolean) => void;
    count: number;
  };
  private link?: { url: string; finish: (allowed: boolean) => void };

  constructor(private host: Host, denied = false) {
    this.queries = new Queries(host.client, host.data, host.entry, this.lease.signal, host.open, host.listed);
    this.access = denied ? 'denied' : 'initial';
  }

  close() {
    this.lease.abort();
    this.state.clear();
  }

  uses(ids: ReadonlySet<string>) {
    return this.queries.uses(ids);
  }

  decide(allowed: boolean) {
    if (!this.pending || this.lease.signal.aborted) return false;
    this.access = allowed ? 'allowed' : 'denied';
    this.hasReadAccess = allowed;
    if (!allowed) this.state.clear();
    this.pending.resolve(allowed);
    this.host.permission(this.access);
    return true;
  }

  confirm(url: string, allowed: boolean) {
    if (!this.lease.signal.aborted && this.link?.url === url) this.link.finish(allowed);
  }

  // A new executable must not see data already in this document until
  // approved. Concurrent imports share the same decision as note queries.
  async reviewScript() {
    active(this.lease.signal);
    if (!this.hasReadAccess) return true;
    if (this.access === 'allowed') this.access = 'initial';
    return this.consent();
  }

  // All validated reads from this page share one decision. Do not occupy
  // a network slot or spend its queue budget while a person reads the prompt.
  private consent() {
    if (this.access === 'allowed' || this.access === 'denied') return this.access === 'allowed';
    check(!this.link, 'busy');
    if (this.pending) {
      check(this.pending.count < 36, 'busy');
      this.pending.count++;
      return this.pending.answer;
    }
    if (this.host.remembered?.()) {
      this.hasReadAccess = true;
      this.access = 'allowed';
      this.host.permission('allowed');
      return true;
    }

    const { signal } = this.lease;
    let settle!: (allowed: boolean) => void;
    const answer = new Promise<boolean>((resolve, reject) => {
      const clear = () => {
        this.pending = undefined;
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      };
      const cancel = () => { clear(); reject(new ReaderError('cancelled')); };
      const timer = setTimeout(() => {
        clear();
        this.access = 'initial';
        this.host.permission('initial');
        reject(new ReaderError('timeout'));
      }, consentWindow);
      signal.addEventListener('abort', cancel);
      settle = allowed => { clear(); resolve(allowed); };
    });
    this.pending = { answer, resolve: settle, count: 1 };
    this.access = 'requested';
    this.host.permission('requested');
    return answer;
  }

  private async launch(url: string, signal: AbortSignal) {
    check(!this.link && !this.pending, 'busy');
    const approved = await new Promise<boolean>(resolve => {
      const cancel = () => finish(false);
      const finish = (answer: boolean) => {
        signal.removeEventListener('abort', cancel);
        this.link = undefined;
        if (!this.lease.signal.aborted) this.host.prompt();
        resolve(answer);
      };
      signal.addEventListener('abort', cancel);
      this.link = { url, finish };
      this.host.prompt(url);
    });
    active(signal);
    check(approved, 'cancelled');
    try { await this.host.openExternal(url); }
    catch {
      active(signal);
      throw new Unsupported('This link couldn’t open on this phone.');
    }
    return null;
  }

  private widget(method: string, params: unknown) {
    const payload = record(params);
    const key = field(payload.key);
    check(key.length <= 100 && !['__proto__', 'constructor', 'prototype'].includes(key));
    if (method === 'state.get') {
      check(Object.keys(payload).length === 1);
      return this.state.get(key) ?? null;
    }
    check(Object.keys(payload).every(k => k === 'key' || k === 'value'));
    // Synchronous validation and commit serialize writes without a second queue.
    const next = new Map(this.state);
    next.set(key, payload.value ?? null);
    check(bytes(Object.fromEntries(next)) <= quota, 'limit');
    this.state = next;
    return null;
  }

  private async local(method: string, params: unknown, signal: AbortSignal) {
    active(signal);
    if (method === 'vault.info') {
      check(params == null || !Object.keys(record(params)).length);
      const theme = this.host.theme();
      return { name: this.host.data.vault.name, user: null, platform: this.host.platform ?? 'ios', theme, tokens: tokens[theme] };
    }
    if (method === 'state.set' || method === 'state.get') return this.widget(method, params);
    if (this.host.offline) throw new Unsupported(method === 'app.openExternal' ? 'Links are unavailable offline.' : offline);
    if (method === 'app.openExternal') return this.launch(external(params), signal);
    throw new ReaderError('invalid');
  }

  request = async (method: string, params?: unknown) => {
    const scope = this.lease.signal;
    let selection: ReturnType<typeof query> | undefined;
    try {
      active(scope);
      check(typeof method === 'string' && method.length <= 100 && bytes({ method, params }) <= quota, 'limit');
      if (!this.host.offline && !localMethods.has(method)) {
        selection = query(method, params, this.host.entry.path);
        const allowed = await this.consent();
        active(scope);
        check(allowed, 'cancelled');
      }
    } catch (error) {
      return this.fail(error, scope);
    }

    return schedule(scope, async signal => {
      try {
        const result = selection ? await this.queries.run(selection, signal) : await this.local(method, params, signal);
        active(signal);
        check(bytes(result) <= 10 * 1024 * 1024, 'limit');
        return result;
      } catch (error) {
        return this.fail(error, signal);
      }
    }, () => this.host.notice('The dashboard request timed out. Try again.'));
  };

  private fail(error: unknown, signal: AbortSignal): never {
    if (signal.aborted) throw new Error('Dashboard closed');
    if (error instanceof Unsupported) {
      this.host.notice(error.message);
      throw new Error('Unsupported: ' + error.message);
    }
    const reason = problem(error);
    const kind = reason.foreign ? 'network' : reason.kind;
    if (kind === 'session' || kind === 'denied' || kind === 'network' || closing(reason)) {
      this.close();
      if (reason instanceof AccessChanged) this.host.onAccessError?.(reason, reason.entries);
      else if (closing(reason)) this.host.onAccessError?.(reason);
      if (kind === 'session') this.host.expired();
      else this.host.invalidate(kind === 'network' ? 'network' : 'access');
    }
    if (kind === 'missing') this.host.notice('This note is unavailable in this vault.');
    if (kind === 'busy' || kind === 'timeout') this.host.notice('This dashboard request couldn’t finish. Try again.');
    throw new Error(kind === 'limit' ? 'Dashboard size limit exceeded' :
      kind === 'cancelled' ? 'Permission denied' : 'Dashboard request unavailable');
  }
}
