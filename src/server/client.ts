import { expo } from '../../app.json';
import { accessMessages, vaultRestriction } from './vaultKeys';

const messages = {
  ...accessMessages,
  address: 'Enter a full HTTPS server address without credentials, a query or a fragment.',
  network: 'Could not reach the server. Check the address, certificate and VPN, then try again.',
  redirect: 'The server redirected this request. Use the final HTTPS address for Baalda.',
  timeout: 'The server took too long to respond. Please try again.',
  incompatible: 'This server does not support downloading a single note. Update the server to use this reader.',
  invalid: 'Unexpected response. Check the server address and Baalda version.',
  credentials: 'Sign-in failed. Check your email and password.',
  session: 'Your session has expired. Please sign in again.',
  denied: 'You no longer have access to this item.',
  missing: 'This item is unavailable. Refresh the list and try again.',
  unlisted: 'This item is unavailable. Refresh the list and try again.',
  vault: 'This vault is unavailable. Refresh the list and try again.',
  expired: 'The snapshot expired. Please try again.',
  busy: 'The server is busy. Please try again later.',
  limit: 'This item is too large for this reader.',
  integrity: 'The file did not match its size or checksum. Please try again.',
  media: 'This file is damaged, locked or unsupported.',
  offline: 'This item isn’t downloaded. Reconnect and save it for offline use.',
  pending: 'Access needs to be checked. Reconnect to your vault and try again.',
  storage: 'Could not access protected storage. Unlock your device and check free space.',
  full: 'Not enough storage. Free up some space, then try again.',
  cancelled: 'Request cancelled.',
};

export class ReaderError extends Error {
  // Foreign: the answer came from a proxy or a file host, not from Baalda. An
  // older server also answers this way to a request that it does not know.
  constructor(readonly kind: keyof typeof messages, readonly retryMs = 1000, readonly confirmed = false,
    readonly revokedBlob?: string, readonly foreign = false,
    // The version of a file that came whole and that this phone cannot show.
    readonly unshownVersion?: string) {
    super(messages[foreign ? 'network' : kind]);
  }
}

export function problem(error: unknown) {
  return error instanceof ReaderError ? error : new ReaderError('invalid');
}

// Baalda did not give an answer that says something about access. The same request may work later.
export function passing(error: ReaderError) {
  return !error.confirmed && (error.foreign ||
    ['network', 'timeout', 'busy', 'redirect', 'invalid', 'incompatible'].includes(error.kind));
}

// The server counts too many requests, whatever they ask for. Each further one gets the same answer.
export const limited = ({ kind, retryMs }: ReaderError) => kind === 'busy' && retryMs === Infinity;

// This app cannot use what it got. Asking again brings the same.
export function unusable({ kind }: ReaderError) {
  return kind === 'limit' || kind === 'integrity' || kind === 'media';
}

// This phone could not store or read something. That says nothing about the document or the server.
export function unstored({ kind }: ReaderError) {
  return kind === 'storage' || kind === 'full';
}

// Baalda answered, but not with permission to read. Nothing else may block a saved copy.
export function refusing(error: ReaderError) {
  return error.confirmed || (!error.foreign && ['denied', 'missing', 'vault', 'deviceKey', 'version'].includes(error.kind));
}

// The refusal concerns the whole vault, not only the document that was asked for. Baalda asks for a key, or for
// an app that knows such keys, per vault.
export function closing(error: ReaderError) {
  return error.confirmed || (!error.foreign && ['vault', 'deviceKey', 'version'].includes(error.kind));
}

export function check(condition: unknown, kind: ReaderError['kind'] = 'invalid'): asserts condition {
  if (!condition) throw new ReaderError(kind);
}

export function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

export function field(value: unknown) {
  check(typeof value === 'string' && value.trim() && !/[\x00-\x1f\x7f]/.test(value));
  return value;
}

export function id(value: unknown) {
  const text = field(value);
  check(/^[A-Za-z0-9_.-]{1,255}$/.test(text) && text !== '.' && text !== '..');
  return text;
}

export function active(signal: AbortSignal) {
  check(!signal.aborted, 'cancelled');
}

function httpsUrl(input: string) {
  check(/^https:\/\/[^/]/i.test(input) && !/[\s\\#]/.test(input), 'address');
  try {
    const url = new URL(input);
    check(url.protocol === 'https:' && url.hostname && !url.username && !url.password &&
      !input.split('/')[2]?.includes('@'), 'address');
    return url;
  } catch { throw new ReaderError('address'); }
}

export function normalizeServer(input: string) {
  const raw = input.trim();
  const url = httpsUrl(raw);
  check(!raw.includes('?'), 'address');
  try {
    for (const part of raw.split('/').slice(3)) {
      const decoded = decodeURIComponent(part);
      check(!/[/\\%?#\x00-\x1f\x7f]/.test(decoded) && decoded !== '.' && decoded !== '..', 'address');
    }
  } catch { throw new ReaderError('address'); }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// Baalda refuses a whole vault in these words.
const ofVault = new Set<unknown>(['Not a member of this vault', 'not_member', 'Unknown vault', 'vault_not_found']);
// Every refusal that Baalda gives to the requests of this app. A gateway can answer in the same form, also for
// some addresses only, so other words say nothing about access. A document or a vault that Baalda no longer
// lists is blocked without them.
const refusals = new Set<unknown>([
  ...ofVault, 'Authentication required', 'token_rejected', 'You do not have access to this attachment', 'Blob not found',
]);

export type MediaKind = 'image' | 'pdf' | 'asset';
export interface Verification { kind: MediaKind; digest: string; limit: number }
export interface RequestOptions {
  url: string;
  compressListing?: boolean;
  token?: string;
  body?: string;
  limit: number;
  kind?: MediaKind;
  digest?: string;
}
export interface Reply {
  status: number;
  headers: Record<string, string | undefined>;
  bytes: Uint8Array;
  handle?: string;
}
export type Transport = (options: RequestOptions, signal: AbortSignal) => Promise<Reply>;

function json(reply: Reply): unknown {
  try { return JSON.parse(new TextDecoder().decode(reply.bytes)); }
  catch { throw new ReaderError('invalid'); }
}

function retryDelay(value?: string) {
  if (!value) return 1000;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(delay) ? 1000 : Math.max(0, delay);
}

export const PAGE_LIMIT = 16 * 1024 * 1024;
export const SELECTION_LIMIT = 100;
export const CLOUD = 'https://api.baalda.com';

export interface Server { base: string; version?: string; features: string[] }
export type Listing = 'vaults' | 'folders' | 'notes' | 'files' | 'blobs';

// This is the complete network surface. Callers supply identifiers, never authenticated URLs.
export class Client {
  readonly base: string;
  // When Baalda last gave something to this account.
  heard = 0;

  // The features are what the server named at the last probe. At a sign-in another client asked for them.
  constructor(base: string, private send: Transport, private token?: string, public features: readonly string[] = []) {
    this.base = normalizeServer(base);
  }

  private async request(route: string, signal: AbortSignal, opts: {
    query?: Record<string, string>;
    compressListing?: boolean;
    body?: object;
    verify?: Verification;
    signedUrl?: string;
    limit?: number;
  } = {}) {
    active(signal);
    const url = new URL(this.base + route);
    const publicRoute = route === '/health' || route === '/api/auth/sign-in/email';
    if (!publicRoute) check(this.token, 'session');
    if (route.startsWith('/api/') && !route.startsWith('/api/auth/')) {
      url.searchParams.set('clientVersion', expo.version);
    }
    for (const [key, value] of Object.entries(opts.query ?? {})) url.searchParams.set(key, value);
    check(url.origin + url.pathname === this.base + route, 'address');

    const request: RequestOptions = {
      url: url.href, limit: opts.limit ?? PAGE_LIMIT, ...opts.verify,
    };
    if (opts.signedUrl !== undefined) {
      httpsUrl(opts.signedUrl);
      request.url = opts.signedUrl;
    } else {
      if (!publicRoute) request.token = this.token;
      if (opts.compressListing) request.compressListing = true;
      if (opts.body) request.body = JSON.stringify(opts.body);
    }
    const reply = await this.send(request, signal);
    active(signal);
    const { status, headers } = reply;
    if (status === 200) {
      check(reply.bytes.length <= request.limit, 'limit');
      if (request.token) this.heard = Date.now();
      return reply;
    }
    if (status >= 300 && status < 400) throw new ReaderError('redirect');
    // A file host knows nothing about access.
    if (opts.signedUrl !== undefined) throw new ReaderError('missing', 1000, false, undefined, true);
    let code: unknown, detail: unknown;
    try {
      const body = record(json(reply));
      code = body.code;
      detail = body.error;
    } catch { /* A proxy can return HTML. */ }
    // Every refusal of Baalda names its reason, or its code at sign-in. The answer of a proxy must
    // neither end the session nor take a document away.
    const foreign = publicRoute ? typeof detail !== 'string' && typeof code !== 'string' :
      typeof detail !== 'string' || ([401, 403, 404].includes(status) && !refusals.has(detail));
    const restriction = !foreign && vaultRestriction(status, code);
    if (restriction) throw new ReaderError(restriction);
    if (status === 401) throw new ReaderError(publicRoute ? 'credentials' : foreign ? 'network' : 'session');
    const asset = /^\/api\/blobs\/([^/]+)(?:\/url)?$/.exec(route)?.[1];
    if (asset && ((status === 403 && detail === 'You do not have access to this attachment') ||
        (status === 404 && detail === 'Blob not found'))) {
      throw new ReaderError('denied', 1000, false, asset);
    }
    // Neither an unscoped answer nor a proxy login page can revoke a vault.
    const scoped = !!asset || /^\/api\/vaults\/[^/]+\/(search|graph|blobs|bootstrap(\/[^/]+)?)$/.test(route)
      || (!!opts.query?.vaultId && /^\/api\/(folders|notes|files)$/.test(route));
    // Search, graph and registry routes omit the code used by bootstrap.
    if (status === 403 && scoped && detail === 'Not a member of this vault' && (code === undefined || code === 'not_a_member')) {
      throw new ReaderError('denied', 1000, true);
    }
    // The vault and its organization have the same members.
    const shared = /^\/api\/orgs\/[^/]+\/appearance$/.test(route);
    if ((scoped || shared) && [403, 404].includes(status) && ofVault.has(detail)) throw new ReaderError('vault');
    if (status === 403) throw new ReaderError('denied', 1000, false, undefined, foreign);
    if (status === 404) throw new ReaderError('missing', 1000, false, undefined, foreign);
    if (status === 410 && code === 'session_expired') throw new ReaderError('expired');
    if (status === 503 || status === 429) {
      throw new ReaderError('busy', status === 503 ? retryDelay(headers['retry-after']) : Infinity);
    }
    throw new ReaderError(status >= 500 ? 'network' : 'invalid');
  }

  async probe(signal: AbortSignal): Promise<Server> {
    let reply: Reply;
    try {
      reply = await this.request('/health', signal, { limit: 65536 });
    } catch (error) {
      if (['missing', 'credentials', 'denied', 'limit'].includes(problem(error).kind)) throw new ReaderError('network');
      throw error;
    }
    const body = record(json(reply));
    check(body.ok === true);
    const features = Array.isArray(body.features) ? body.features.filter((v): v is string => typeof v === 'string') : [];
    check(features.includes('bootstrap-only'), 'incompatible');
    this.features = features;
    return { base: this.base, features, version: typeof body.version === 'string' ? body.version : undefined };
  }

  async login(email: string, password: string, signal: AbortSignal) {
    const reply = await this.request('/api/auth/sign-in/email', signal, {
      body: { email: email.trim(), password }, limit: 256 * 1024,
    });
    const data = record(json(reply));
    const user = record(data.user);
    return { account: id(user.id), email: field(user.email), token: field(reply.headers['set-auth-token'] || data.token) };
  }

  async account(signal: AbortSignal) {
    const data = json(await this.request('/api/auth/get-session', signal));
    check(data !== null, 'session');
    return id(record(record(data).user).id);
  }

  async logout(signal: AbortSignal) {
    await this.request('/api/auth/sign-out', signal, { body: {} });
  }

  async list(name: Listing, vault: string | undefined, after: string | undefined, signal: AbortSignal) {
    const registry = name === 'folders' || name === 'files' || name === 'notes';
    const route = name === 'blobs' ? '/api/vaults/' + id(vault) + '/blobs' : '/api/' + name;
    const query: Record<string, string> = {};
    if (registry) {
      query.vaultId = id(vault);
      query.limit = '1000';
    }
    if (after) query.after = after;
    return record(json(await this.request(route, signal, { query, compressListing: true })));
  }

  async graph(vault: string, signal: AbortSignal) {
    const { links } = record(json(await this.request('/api/vaults/' + id(vault) + '/graph', signal)));
    check(Array.isArray(links));
    return links.map(record);
  }

  async search(vault: string, q: string, signal: AbortSignal) {
    const reply = await this.request('/api/vaults/' + id(vault) + '/search', signal,
      { query: { q: field(q.trim()), k: '100' } });
    const { results } = record(json(reply));
    check(Array.isArray(results));
    return results.map(record);
  }

  async home(org: string, signal: AbortSignal) {
    const result = await this.request('/api/orgs/' + id(org) + '/appearance', signal);
    const { homeDocId } = record(record(json(result)).settings);
    return homeDocId == null ? undefined : id(homeDocId);
  }

  async snapshot(vault: string, doc: string | readonly string[], signal: AbortSignal) {
    const only = typeof doc === 'string' ? [id(doc)] : doc.map(id);
    check(only.length > 0 && only.length <= SELECTION_LIMIT && new Set(only).size === only.length);
    const result = await this.request('/api/vaults/' + id(vault) + '/bootstrap', signal, {
      body: { only }, limit: 65536,
    });
    return record(json(result));
  }

  page(vault: string, session: string, cursor: number, signal: AbortSignal) {
    return this.request('/api/vaults/' + id(vault) + '/bootstrap/' + id(session), signal,
      { query: { cursor: String(cursor), maxBytes: String(PAGE_LIMIT) } });
  }

  async canReuse(blob: string, signal: AbortSignal) {
    try {
      const target = record(json(await this.request('/api/blobs/' + id(blob) + '/url', signal, { limit: 65536 })));
      if (target.direct === true) httpsUrl(field(target.url));
      return typeof target.direct === 'boolean';
    } catch (error) {
      if (problem(error).kind === 'missing') return false;
      throw error;
    }
  }

  async download(blob: string, verify: Verification, signal: AbortSignal) {
    const route = '/api/blobs/' + id(blob);
    let signedUrl: string | undefined;
    try {
      const target = record(json(await this.request(route + '/url', signal, { limit: 65536 })));
      check(typeof target.direct === 'boolean');
      if (target.direct) signedUrl = field(target.url);
      // For a proxied blob the server may omit its deployment prefix.
      // Always construct the canonical authenticated route ourselves.
    } catch (error) {
      if (problem(error).kind !== 'missing') throw error;
    }
    const reply = await this.request(route, signal, { verify, signedUrl });
    return field(reply.handle);
  }
}
