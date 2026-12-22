import { requireNativeModule } from 'expo';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import type { Entry } from '../server/catalog';
import { active, check } from '../server/client';
import {
  approveDashboard, approvedDashboards, dashboardApproval, revokeDashboard,
  type DashboardApproval, type Scope,
} from '../storage/library';

const digest = (parts: string[]) => digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify(parts));
const validHash = (value: string) => /^[0-9a-f]{64}$/.test(value);

// One instance per open vault. Its settings and viewer share revocations even
// while the settings sheet covers a live dashboard.
export class DashboardApprovals {
  private listeners = new Set<(id: string) => void>();
  private revoked = new Set<string>();

  constructor(private scope: Scope, private lease: AbortSignal) {}

  list() { return approvedDashboards(this.scope); }

  watch(listener: (id: string) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async forget(id: string, closePage = true) {
    active(this.lease);
    this.revoked.add(id);
    const deleting = revokeDashboard(this.scope, id);
    if (closePage) for (const notify of this.listeners) notify(id);
    await deleting;
  }

  async save(approval: DashboardApproval) {
    active(this.lease);
    this.revoked.delete(approval.id);
    await approveDashboard(this.scope, approval);
  }

  async load(entry: Entry, html: string, signal: AbortSignal) {
    active(this.lease);
    const { runtimeDigest } = requireNativeModule<{ runtimeDigest: string }>('DashboardView');
    check(validHash(runtimeDigest), 'storage');
    // Hash the entire source, including inline scripts and event handlers.
    // Paths matter because they change relative script and note resolution.
    const [fingerprint, saved] = await Promise.all([
      digest([runtimeDigest, entry.path, html]), dashboardApproval(this.scope, entry.id),
    ]);
    active(signal);
    active(this.lease);
    const same = saved && saved.id === entry.id && saved.path === entry.path && saved.digest === fingerprint
      && Array.isArray(saved.scripts) && saved.scripts.every(validHash) && !this.revoked.has(entry.id);
    if (saved && !same) await this.forget(entry.id, false);
    return new PageApproval(this, entry, fingerprint, same ? saved.scripts : undefined);
  }
}

export class PageApproval {
  private seen = new Map<string, string>();
  private approved?: Set<string>;

  constructor(private store: DashboardApprovals, private entry: Entry, private fingerprint: string, scripts?: string[]) {
    if (scripts) this.approved = new Set(scripts);
  }

  get remembered() { return !!this.approved; }

  // Hash precisely the bytes going to WebKit. This covers deferred scripts
  // and module imports without an extra fetch or a second HTML parser.
  async script(path: string, base64: string, signal: AbortSignal) {
    const hash = await digest([path, base64]);
    active(signal);
    this.seen.set(path, hash);
    if (this.approved?.has(hash)) return false;
    if (this.approved) {
      this.approved = undefined;
      await this.store.forget(this.entry.id, false);
    }
    return true;
  }

  remember() {
    const scripts = [...this.seen.values()];
    this.approved = new Set(scripts);
    return this.store.save({ id: this.entry.id, path: this.entry.path, digest: this.fingerprint, scripts });
  }
}
