import { serializeArtifact, sortKeys } from './serialize.js';
import { redactArtifact, stripValues, withBoundary } from './redact.js';
import type { Env } from './types.js';

/**
 * Sink/output registry and transport-agnostic delivery.
 *
 * Egress policy (who may receive data, and which data):
 *  - dev and sit: same-origin sinks (the dev middleware, or a sink served from the same host) are allowed by default.
 *  - uat, and any sink on another origin ("external"), need `optIn: true` and a named `approvedBy`
 *    (the platform tech lead who approved the egress). Without both the sink is registered as `blocked-egress`,
 *    never called, and the health report says so.
 *  - `dataClass` limits what leaves the browser: 'full' (redacted previews) or 'metadata' (ids, attribution,
 *    cards and counts; every value preview stripped).
 *  - `headers` and `credentials` let a sink behind an auth gateway receive the platform's token. Header values never
 *    appear in the registry, the health report or any artifact.
 * Production builds don't contain the runtime at all, so there is no production egress to approve.
 */
export type SinkErrorClass = 'network' | 'timeout' | 'schema-rejection' | 'payload-too-large' | 'http' | 'auth' | 'egress-blocked';
export interface SinkConfig {
  name: string;
  /** Base URL; payloads go to `${url}/flush` and `${url}/incident`. */
  url: string;
  optIn?: boolean;
  approvedBy?: string;
  dataClass?: 'full' | 'metadata';
  timeoutMs?: number;
  /**
   * Extra request headers, such as `Authorization` for an auth gateway. A function is called when the sink registers
   * and before each send, so it can return a fresh token. It has `timeoutMs` to answer. `content-type` is always
   * `application/json` and can't be overridden. Values must be Latin-1 text on one line.
   */
  headers?: SinkHeaders | (() => SinkHeaders | Promise<SinkHeaders>);
  /** Fetch credentials mode. Use 'include' when the gateway authenticates with the session cookie. Default 'same-origin'. */
  credentials?: 'omit' | 'same-origin' | 'include';
}
export type SinkHeaders = Record<string, string>;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Header values fetch accepts: Latin-1 text with no control characters other than tab. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
/** Keeps valid header names and single-line Latin-1 string values, and drops content-type. Never throws. */
export function cleanSinkHeaders(h: unknown): SinkHeaders {
  const out: SinkHeaders = {};
  if (!h || typeof h !== 'object') return out;
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    if (typeof v !== 'string' || !HEADER_NAME.test(k) || !HEADER_VALUE.test(v) || /\x7f/.test(v) || k.toLowerCase() === 'content-type') continue;
    out[k] = v;
  }
  return out;
}
export interface SinkState {
  name: string;
  url: string;
  kind: 'same-origin' | 'external';
  state: 'enabled' | 'blocked-egress' | 'disabled';
  dataClass: 'full' | 'metadata';
  approvedBy: string | null;
  reason?: string;
  sent: number;
  failures: number;
  /** Payloads given up on (non-retryable error, or retries exhausted). */
  undelivered: number;
  lastErrorClass: SinkErrorClass | null;
}
interface QueueItem { id: string; kind: 'flush' | 'incident'; body: unknown; attempts: number; seq: number; eventCount: number; only?: string[]; refusedHeaders?: Record<string, string> }

export const QUEUE_CAPACITY = 8;
const MAX_ATTEMPTS = 3;
/** Browsers cap the bodies of all pending keepalive requests and beacons on a page at about 64 KB. Stay under it. */
export const KEEPALIVE_BUDGET = 60_000;
const byteLength = (t: string): number => {
  try { return new TextEncoder().encode(t).length; } catch { let n = 0; for (const c of t) { const p = c.codePointAt(0)!; n += p < 0x80 ? 1 : p < 0x800 ? 2 : p < 0x10000 ? 3 : 4; } return n; }
};

export interface TransportDeps {
  fetch?: typeof fetch;
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  sendBeacon?: (url: string, data: Blob | string) => boolean;
  origin: string | null;
  env: Env;
}

export class Transport {
  readonly sinks: SinkState[] = [];
  private configs = new Map<string, SinkConfig>();
  /** The last headers each sink resolved, for the synchronous final drain. */
  private lastHeaders = new Map<string, SinkHeaders>();
  private queue: QueueItem[] = [];
  private inFlight = 0;
  queueOverflow = 0;
  queueOverflowEvents = 0;
  lastDrain: { method: 'fetch' | 'beacon' | 'fetch-keepalive' | 'none'; emptied: boolean; confirmed: boolean; at: string } | null = null;
  constructor(private d: TransportDeps) {}

  register(cfg: SinkConfig): SinkState {
    const name = String(cfg.name ?? 'sink').slice(0, 40);
    const existing = this.sinks.find((s) => s.name === name);
    if (existing) return existing;
    let kind: SinkState['kind'] = 'same-origin';
    let url = String(cfg.url ?? '');
    try {
      const u = new URL(url, this.d.origin ?? 'http://localhost');
      if (!/^https?:$/.test(u.protocol)) throw new Error('bad protocol');
      // Classify by where the URL actually resolves. A path-only URL starts with one '/' followed by something other
      // than '/' or '\\': '//host/x' and '/\\host/x' are protocol-relative and resolve to another host.
      const pathOnly = /^\/(?![\/\\])/.test(url);
      kind = this.d.origin ? (u.origin === this.d.origin ? 'same-origin' : 'external') : pathOnly ? 'same-origin' : 'external';
      url = pathOnly ? url.replace(/\/$/, '') : u.href.replace(/\/$/, '');
    } catch {
      const s: SinkState = { name, url: url.slice(0, 120), kind: 'external', state: 'disabled', dataClass: 'full', approvedBy: null, reason: 'invalid URL', sent: 0, failures: 0, undelivered: 0, lastErrorClass: null };
      this.sinks.push(s); return s;
    }
    const approved = cfg.optIn === true && typeof cfg.approvedBy === 'string' && cfg.approvedBy.trim().length > 0;
    const needsApproval = kind === 'external' || this.d.env === 'uat';
    const state: SinkState['state'] = needsApproval && !approved ? 'blocked-egress' : 'enabled';
    const s: SinkState = {
      name, url, kind, state, dataClass: cfg.dataClass === 'metadata' ? 'metadata' : 'full',
      approvedBy: approved ? cfg.approvedBy!.trim().slice(0, 60) : null,
      ...(state === 'blocked-egress' ? { reason: `${kind === 'external' ? 'external sink' : 'uat profile'} needs optIn and approvedBy` } : {}),
      sent: 0, failures: 0, undelivered: 0, lastErrorClass: null,
    };
    this.sinks.push(s);
    this.configs.set(name, { ...cfg, name, url });
    // Resolve the headers once now, so the final drain at pagehide has a token even if nothing was sent before it.
    if (state === 'enabled' && cfg.headers) void this.headersFor(this.configs.get(name)!).then(undefined, () => undefined);
    return s;
  }

  enabled(): SinkState[] { return this.sinks.filter((s) => s.state === 'enabled'); }
  get queueDepth(): number { return this.queue.length + this.inFlight; }
  disableAll(reason: string): void { for (const s of this.sinks) if (s.state === 'enabled') { s.state = 'disabled'; s.reason = reason; } this.queue = []; }

  /** Queues a payload for every enabled sink. Bounded: the oldest queued payload is dropped on overflow. */
  enqueue(kind: 'flush' | 'incident', body: unknown, meta: { id: string; seq: number; eventCount: number }): boolean {
    if (!this.enabled().length || !this.d.fetch) return false;
    // Payloads are never superseded: an older snapshot may hold events a newer one has already evicted.
    this.queue.push({ id: meta.id, kind, body, attempts: 0, seq: meta.seq, eventCount: meta.eventCount });
    while (this.queue.length > QUEUE_CAPACITY) {
      const dropped = this.queue.shift()!;
      this.queueOverflow++; this.queueOverflowEvents += dropped.eventCount;
    }
    this.pump();
    return true;
  }

  private pump(): void {
    while (this.queue.length && this.inFlight < 2) {
      const item = this.queue.shift()!;
      this.inFlight++;
      // Delivery is fail-open: a throw anywhere in delivery or cleanup never becomes an unhandled rejection.
      let p: Promise<void>;
      try { p = this.deliver(item); } catch { p = Promise.resolve(); }
      void p.then(undefined, () => undefined).then(() => {
        this.inFlight--;
        try { this.pump(); } catch { /* fail-open */ }
      });
    }
  }

  private payloadFor(s: SinkState, body: unknown): string {
    return withBoundary('sink', () => serializeArtifact(redactArtifact(s.dataClass === 'metadata' ? stripValues(body) : body)));
  }

  private async deliver(item: QueueItem): Promise<void> {
    const failed: SinkState[] = [];
    let retry = false;
    const targets = item.only ? this.enabled().filter((s) => item.only!.includes(s.name)) : this.enabled();
    for (const s of targets) {
      const cfg = this.configs.get(s.name)!;
      let text: string;
      try { text = this.payloadFor(s, item.body); } catch { s.undelivered++; continue; }
      const headers = await this.headersFor(cfg);
      let r: 'ok' | SinkErrorClass;
      const sig = headers ? JSON.stringify(headers) : null;
      if (!headers) r = 'auth'; // the header function had no answer and there are no earlier headers to fall back on
      else if (item.refusedHeaders?.[s.name] === sig) { s.undelivered++; continue; } // same token the gateway refused
      else r = await this.post(`${s.url}/${item.kind}`, text, cfg.timeoutMs ?? 4000, false, headers, cfg.credentials);
      if (r === 'ok') { s.sent++; continue; }
      s.failures++; s.lastErrorClass = r;
      if (r === 'auth' && sig) (item.refusedHeaders ??= {})[s.name] = sig;
      // An auth refusal is retried only when the header function may return a different token.
      const retryable = r === 'network' || r === 'timeout' || r === 'http' || (r === 'auth' && typeof cfg.headers === 'function');
      if (retryable) { retry = true; failed.push(s); } else s.undelivered++;
    }
    if (!retry) return;
    item.only = failed.map((s) => s.name);
    if (++item.attempts >= MAX_ATTEMPTS) { for (const s of failed) s.undelivered++; return; }
    try {
      await new Promise<void>((res) => this.d.setTimeout(res, 300 * 2 ** item.attempts));
      this.queue.unshift(item);
    } catch { for (const s of failed) s.undelivered++; }
  }

  /**
   * Resolves a sink's headers. The header function has the sink's `timeoutMs` to answer, so a stuck token call can't
   * hold a delivery slot. A function that throws, rejects or times out falls back to the last good headers, or
   * returns null when there are none.
   */
  private async headersFor(cfg: SinkConfig): Promise<SinkHeaders | null> {
    if (!cfg.headers) return {};
    if (typeof cfg.headers !== 'function') return cleanSinkHeaders(cfg.headers);
    const fn = cfg.headers;
    let timer: unknown;
    try {
      const raw = await Promise.race([
        Promise.resolve().then(() => fn()),
        new Promise<never>((_, rej) => { timer = this.d.setTimeout(() => rej(new Error('timeout')), cfg.timeoutMs ?? 4000); }),
      ]);
      const h = cleanSinkHeaders(raw);
      this.lastHeaders.set(cfg.name, h);
      return h;
    } catch { return this.lastHeaders.get(cfg.name) ?? null; }
    finally { try { this.d.clearTimeout(timer); } catch { /* ignore */ } }
  }

  /**
   * Synchronous variant for the final drain: a promise from the header function can't be awaited at pagehide, so an
   * async function uses the headers cached at registration or the last send. Null when there are none.
   */
  private headersNow(cfg: SinkConfig): SinkHeaders | null {
    if (!cfg.headers) return {};
    if (typeof cfg.headers !== 'function') return cleanSinkHeaders(cfg.headers);
    try {
      const h = cfg.headers();
      if (h && typeof (h as Promise<SinkHeaders>).then === 'function') { void (h as Promise<SinkHeaders>).then(undefined, () => undefined); return this.lastHeaders.get(cfg.name) ?? null; }
      return cleanSinkHeaders(h);
    } catch { return this.lastHeaders.get(cfg.name) ?? null; }
  }

  private async post(url: string, text: string, timeoutMs: number, keepalive = false, headers: SinkHeaders = {}, credentials?: SinkConfig['credentials']): Promise<'ok' | SinkErrorClass> {
    const f = this.d.fetch!;
    let timer: unknown; let timedOut = false;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    try {
      const res = await Promise.race([
        f(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: text, keepalive, redirect: 'manual', ...(credentials ? { credentials } : {}), ...(ctrl ? { signal: ctrl.signal } : {}) }),
        new Promise<never>((_, rej) => { timer = this.d.setTimeout(() => { timedOut = true; try { ctrl?.abort(); } catch { /* ignore */ } rej(new Error('timeout')); }, timeoutMs); }),
      ]);
      // A gateway that sends an expired session to its sign-in page answers with a redirect. Following it would turn
      // the sign-in page's 200 into a false "sent", and could carry the headers to another host.
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return 'auth';
      if (res.ok) return 'ok';
      if (res.status === 422 || res.status === 400) return 'schema-rejection';
      if (res.status === 413) return 'payload-too-large';
      if (res.status === 401 || res.status === 403) return 'auth';
      return 'http';
    } catch {
      return timedOut ? 'timeout' : 'network';
    } finally { try { this.d.clearTimeout(timer); } catch { /* ignore */ } }
  }

  /** Waits (bounded) until the queue is empty. Never rejects. */
  async settle(maxMs = 2000): Promise<boolean> {
    const start = Date.now();
    while (this.queueDepth > 0 && Date.now() - start < maxMs) await new Promise<void>((r) => this.d.setTimeout(r, 25));
    return this.queueDepth === 0;
  }

  /**
   * Final drain on pagehide / visibilitychange=hidden. Best effort and honest: a beacon only reports that the
   * browser queued it (mobile browsers may still drop it), so `confirmed` stays false for beacons.
   */
  finalDrain(kind: 'flush', body: unknown): void {
    const enabled = this.enabled();
    if (!enabled.length) { this.lastDrain = { method: 'none', emptied: this.queueDepth === 0, confirmed: false, at: new Date().toISOString() }; return; }
    let method: 'beacon' | 'fetch-keepalive' | 'none' = 'none';
    // Beacons and keepalive fetches share one per-page byte budget, so count every body against it.
    let budget = KEEPALIVE_BUDGET;
    for (const s of enabled) {
      const text = this.payloadFor(s, body);
      const url = `${s.url}/${kind}`;
      const cfg = this.configs.get(s.name);
      const headers = cfg ? this.headersNow(cfg) : {};
      if (!headers) { s.failures++; s.undelivered++; s.lastErrorClass = 'auth'; continue; } // no token: don't send without it
      const bytes = byteLength(text) + Object.entries(headers).reduce((n, [k, v]) => n + k.length + v.length + 4, 0);
      if (bytes > budget) { s.failures++; s.undelivered++; s.lastErrorClass = 'payload-too-large'; continue; }
      // A beacon can't carry headers, and it always sends cookies, so a sink with headers or credentials 'omit' uses fetch keepalive.
      const canBeacon = !cfg?.headers && cfg?.credentials !== 'omit';
      let queued = false;
      if (canBeacon && this.d.sendBeacon) {
        try { queued = this.d.sendBeacon(url, new Blob([text], { type: 'application/json' })); } catch { queued = false; }
        if (queued) method = 'beacon';
      }
      if (!queued && this.d.fetch) {
        try {
          const p = this.d.fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: text, keepalive: true, redirect: 'manual', ...(cfg?.credentials ? { credentials: cfg.credentials } : {}) });
          // The browser rejects a keepalive request over its budget. Count that as undelivered, not sent.
          void Promise.resolve(p).then((res) => {
            if (res && (res.ok === false || res.type === 'opaqueredirect')) { s.sent--; s.failures++; s.undelivered++; s.lastErrorClass = res.status === 401 || res.status === 403 ? 'auth' : 'http'; }
          }, () => { s.sent--; s.failures++; s.undelivered++; s.lastErrorClass = 'network'; });
          queued = true; method = 'fetch-keepalive';
        } catch { /* ignore */ }
      }
      if (queued) { s.sent++; budget -= bytes; } else { s.failures++; s.undelivered++; s.lastErrorClass = 'network'; }
    }
    this.lastDrain = { method, emptied: this.queue.length === 0, confirmed: false, at: new Date().toISOString() };
  }

  summary() {
    return {
      version: 1,
      queueCapacity: QUEUE_CAPACITY,
      queueDepth: this.queueDepth,
      sinks: this.sinks.map((s) => ({ ...s })),
    };
  }
}

export { sortKeys };
