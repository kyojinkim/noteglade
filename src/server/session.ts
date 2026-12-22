import { active, check, Client, type Server, type Transport } from './client';
import { forget, remember, type Credentials } from '../storage/secrets';

export interface Session { client: Client; server: Server; credentials: Credentials; offline?: boolean }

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
  return { client, server, credentials };
}

export class Scope {
  private current = new AbortController();
  private epoch = 0;

  begin() {
    this.current.abort();
    this.current = new AbortController();
    const epoch = ++this.epoch;
    return { signal: this.current.signal, current: () => this.epoch === epoch && !this.current.signal.aborted };
  }

  cancel() { this.current.abort(); }
}
