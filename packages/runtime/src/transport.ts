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
export type SinkErrorClass = 'network' | 'timeout' | 'schema-rejection' | 'payload-too-large' | 'http' | 'egress-blocked';
export interface SinkConfig {
  name: string;
  /** Base URL; payloads go to `${url}/flush` and `${url}/incident`. */
  url: string;
  optIn?: boolean;
  approvedBy?: string;
  dataClass?: 'full' | 'metadata';
  timeoutMs?: number;
  /**
   * Extra request headers, such as `Authorization` for an auth gateway. A function is called before each send, so it
   * can return a fresh token. `content-type` is always `application/json` and can't be overridden.
   */
  headers?: SinkHeaders | (() => SinkHeaders | Promise<SinkHeaders>);
  /** Fetch credentials mode. Use 'include' when the gateway authenticates with the session cookie. Default 'same-origin'. */
  credentials?: 'omit' | 'same-origin' | 'include';
}
export type SinkHeaders = Record<string, string>;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Keeps valid header names and single-line string values, and drops content-type. Never throws. */
export function cleanSinkHeaders(h: unknown): SinkHeaders {
  const out: SinkHeaders = {};
  if (!h || typeof h !== 'object') return out;
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    if (typeof v !== 'string' || !HEADER_NAME.test(k) || /[\r\n\0]/.test(v) || k.toLowerCase() === 'content-type') continue;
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
interface QueueItem { id: string; kind: 'flush' | 'incident'; body: unknown; attempts: number; seq: number; eventCount: number; only?: string[] }

export const QUEUE_CAPACITY = 8;
const MAX_ATTEMPTS = 3;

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
      const r = await this.post(`${s.url}/${item.kind}`, text, cfg.timeoutMs ?? 4000, false, headers, cfg.credentials);
      if (r === 'ok') { s.sent++; continue; }
      s.failures++; s.lastErrorClass = r;
      if (r === 'network' || r === 'timeout' || r === 'http') { retry = true; failed.push(s); } else s.undelivered++;
    }
    if (!retry) return;
    item.only = failed.map((s) => s.name);
    if (++item.attempts >= MAX_ATTEMPTS) { for (const s of failed) s.undelivered++; return; }
    try {
      await new Promise<void>((res) => this.d.setTimeout(res, 300 * 2 ** item.attempts));
      this.queue.unshift(item);
    } catch { for (const s of failed) s.undelivered++; }
  }

  /** Resolves a sink's headers. A throwing or rejecting header function falls back to the last good headers. */
  private async headersFor(cfg: SinkConfig): Promise<SinkHeaders> {
    if (!cfg.headers) return {};
    try {
      const h = cleanSinkHeaders(typeof cfg.headers === 'function' ? await cfg.headers() : cfg.headers);
      this.lastHeaders.set(cfg.name, h);
      return h;
    } catch { return this.lastHeaders.get(cfg.name) ?? {}; }
  }

  /** Synchronous variant for the final drain: a promise from the header function can't be awaited at pagehide. */
  private headersNow(cfg: SinkConfig): SinkHeaders {
    if (!cfg.headers) return {};
    if (typeof cfg.headers !== 'function') return cleanSinkHeaders(cfg.headers);
    try {
      const h = cfg.headers();
      if (h && typeof (h as Promise<SinkHeaders>).then === 'function') { void (h as Promise<SinkHeaders>).then(undefined, () => undefined); return this.lastHeaders.get(cfg.name) ?? {}; }
      return cleanSinkHeaders(h);
    } catch { return this.lastHeaders.get(cfg.name) ?? {}; }
  }

  private async post(url: string, text: string, timeoutMs: number, keepalive = false, headers: SinkHeaders = {}, credentials?: SinkConfig['credentials']): Promise<'ok' | SinkErrorClass> {
    const f = this.d.fetch!;
    let timer: unknown; let timedOut = false;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    try {
      const res = await Promise.race([
        f(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: text, keepalive, ...(credentials ? { credentials } : {}), ...(ctrl ? { signal: ctrl.signal } : {}) }),
        new Promise<never>((_, rej) => { timer = this.d.setTimeout(() => { timedOut = true; try { ctrl?.abort(); } catch { /* ignore */ } rej(new Error('timeout')); }, timeoutMs); }),
      ]);
      if (res.ok) return 'ok';
      if (res.status === 422 || res.status === 400) return 'schema-rejection';
      if (res.status === 413) return 'payload-too-large';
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
    for (const s of enabled) {
      const text = this.payloadFor(s, body);
      const url = `${s.url}/${kind}`;
      const cfg = this.configs.get(s.name);
      const headers = cfg ? this.headersNow(cfg) : {};
      // A beacon can't carry headers, so a sink with headers drains through fetch keepalive.
      const canBeacon = Object.keys(headers).length === 0 && !cfg?.headers;
      let queued = false;
      if (canBeacon && this.d.sendBeacon && text.length < 60_000) {
        try { queued = this.d.sendBeacon(url, new Blob([text], { type: 'application/json' })); } catch { queued = false; }
        if (queued) method = 'beacon';
      }
      if (!queued && this.d.fetch && text.length < 60_000) {
        try { void this.d.fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: text, keepalive: true, ...(cfg?.credentials ? { credentials: cfg.credentials } : {}) }).catch(() => undefined); queued = true; method = 'fetch-keepalive'; } catch { /* ignore */ }
      }
      if (queued) s.sent++; else { s.failures++; s.undelivered++; s.lastErrorClass = text.length >= 60_000 ? 'payload-too-large' : 'network'; }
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
