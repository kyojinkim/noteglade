import type { Catalog, Vault } from './catalog';
import { active, check, Client, passing, problem, ReaderError, type Server, type Transport } from './client';
import { forget, remember, type Credentials } from '../storage/secrets';

export interface Session {
  client: Client; server: Server; credentials: Credentials; offline?: boolean;
  // Vaults whose saved copies were all checked since this session was restored.
  checked?: Set<string>;
}

// A network without a way to the server can leave a request open for much longer.
export const PATIENCE = 5000;
// While the server is away, or a document gets no answer from it, ask again this often.
export const RETRY = 30_000;

export async function signIn(server: Server, email: string, password: string, send: Transport, signal: AbortSignal): Promise<Session> {
  check(server.features.includes('bootstrap-only'), 'incompatible');
  const login = await new Client(server.base, send).login(email, password, signal);
  const credentials = { base: server.base, ...login };
  active(signal);
  await remember(credentials);
  if (signal.aborted) await forget(credentials);
  active(signal);
  return { server, credentials, client: new Client(server.base, send, login.token) };
}

export async function restore(credentials: Credentials, send: Transport, signal: AbortSignal): Promise<Session> {
  const client = new Client(credentials.base, send, credentials.token);
  const server = await client.probe(signal);
  check(await client.account(signal) === credentials.account, 'session');
  return { client, server, credentials, checked: new Set() };
}

export async function within<T>(ms: number, signal: AbortSignal, task: (signal: AbortSignal) => Promise<T>) {
  active(signal);
  const limit = new AbortController();
  const stop = () => limit.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, ms);
  try { return await task(limit.signal); }
  catch (error) {
    if (limit.signal.aborted && !signal.aborted) throw new ReaderError('timeout');
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

// Whether Baalda is there to say who may read what. Its probe alone also
// succeeds when the server cannot read its data. An abort settles nothing.
// Throws when Baalda says that the session is over.
export async function answers(client: Client, signal: AbortSignal) {
  try {
    await within(PATIENCE, signal, async limit => {
      await client.probe(limit);
      await client.account(limit);
    });
  } catch (error) {
    if (signal.aborted) return true;
    const reason = problem(error);
    if (reason.kind === 'session') throw reason;
    return !passing(reason);
  }
  return true;
}

export type Job = ReturnType<Scope['begin']>;
// A request for the documents of a vault, and the vaults that it was chosen from.
export interface Opening { request: Promise<Catalog>; vaults: Vault[] }
export class Scope {
  private current = new AbortController();
  private epoch = 0;

  begin() {
    this.current.abort();
    const own = this.current = new AbortController();
    const epoch = ++this.epoch;
    return {
      signal: own.signal, current: () => this.epoch === epoch && !own.signal.aborted,
      // Another owner takes over the request. It goes on, and this scope neither ends it nor acts on its answer.
      release: () => {
        if (this.epoch === epoch) {
          this.epoch++;
          this.current = new AbortController();
        }
        return () => own.abort();
      },
    };
  }

  cancel() { this.current.abort(); }
}
