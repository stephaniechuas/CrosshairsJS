import { RUNTIME_VERSION } from './version.js';
import { truncate, scrubString } from './redact.js';
import type { Env } from './types.js';

/**
 * Identity envelope attached to every chunk, snapshot, incident, health report and CLI output.
 *
 * Multi-tab stance: `sessionId` is per tab. It lives in sessionStorage (which browsers scope to one tab and
 * keep across reloads of that tab), so a reload continues the session and a second tab starts its own.
 * Every page load gets a fresh `instanceId`; `seq` is monotonic within one instance, and (sessionId,
 * instanceId, seq) orders and dedupes any two records. Frames reporting over the bridge keep their own
 * `seq` as `frameSeq`; the host assigns its own monotonic `seq` on receipt, so the host trail never goes
 * backwards whatever the frames do.
 */
export interface Envelope {
  sessionId: string;
  journeyId: string;
  /** Collector seq at the time the artifact was produced. */
  seq: number;
  instance: {
    instanceId: string;
    /** Number of page loads seen in this session (1 = first). */
    loadIndex: number;
    env: Env;
    runtimeVersion: string;
    origin: string | null;
    path: string | null;
    startedAt: string;
    userAgentClass: string;
  };
  /** Optional external telemetry keys (e.g. an APM or replay session id), redacted like any value. */
  correlation?: Record<string, string>;
}

const g: any = typeof window !== 'undefined' ? window : globalThis;
const SESSION_KEY = 'crosshairs:session';

export function randomId(prefix: string): string {
  let r = '';
  try {
    const a = new Uint8Array(8);
    g.crypto.getRandomValues(a);
    r = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    r = Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-8);
  }
  return `${prefix}-${r.slice(0, 16)}`;
}

/** Coarse browser family only, never the raw user agent string. */
export function userAgentClass(): string {
  const ua = String(g.navigator?.userAgent ?? '');
  if (!ua) return 'non-browser';
  const mobile = /Mobi|Android|iPhone|iPad/.test(ua) ? '-mobile' : '';
  const webview = /; wv\)|FBAN|FBAV|Instagram|Line\//.test(ua) || (/iPhone|iPad/.test(ua) && !/Safari\//.test(ua)) ? '-webview' : '';
  const fam = /Firefox\//.test(ua) ? 'firefox' : /Edg\//.test(ua) ? 'edge' : /Chrome\/|Chromium\//.test(ua) ? 'chromium' : /Safari\//.test(ua) ? 'webkit' : /jsdom/i.test(ua) ? 'jsdom' : 'other';
  return fam + mobile + webview;
}

export interface SessionStore { getItem(k: string): string | null; setItem(k: string, v: string): void }

/**
 * Restores or starts the per-tab session. Uses the pristine Storage methods (passed in) so Crosshairs never
 * records its own bookkeeping. Partitioned or blocked storage (Safari ITP, sandboxed iframes) falls back to
 * an in-memory session for this page load, and says so through `persisted: false`.
 */
export function restoreSession(store: SessionStore | null): { sessionId: string; loadIndex: number; persisted: boolean } {
  try {
    if (store) {
      const raw = store.getItem(SESSION_KEY);
      const prev = raw ? JSON.parse(raw) : null;
      const sessionId = prev && typeof prev.sessionId === 'string' && /^s-[0-9a-f]{6,16}$/.test(prev.sessionId) ? prev.sessionId : randomId('s');
      const loadIndex = prev && prev.sessionId === sessionId && Number.isInteger(prev.loadIndex) ? prev.loadIndex + 1 : 1;
      store.setItem(SESSION_KEY, JSON.stringify({ sessionId, loadIndex }));
      return { sessionId, loadIndex, persisted: true };
    }
  } catch { /* storage blocked or evicted */ }
  return { sessionId: randomId('s'), loadIndex: 1, persisted: false };
}

export function writeSession(store: SessionStore | null, sessionId: string): boolean {
  try { store?.setItem(SESSION_KEY, JSON.stringify({ sessionId, loadIndex: 1 })); return !!store; } catch { return false; }
}

export function instanceInfo(env: Env, loadIndex: number): Envelope['instance'] {
  let origin: string | null = null; let path: string | null = null;
  try { origin = String(g.location?.origin ?? '') || null; path = truncate(String(g.location?.pathname ?? '') || '/', 120); } catch { /* no location */ }
  return {
    instanceId: randomId('i'), loadIndex, env, runtimeVersion: RUNTIME_VERSION, origin, path,
    startedAt: new Date().toISOString(), userAgentClass: userAgentClass(),
  };
}

/** Correlation keys are untrusted input: string keys/values only, bounded, scrubbed. */
export function cleanCorrelation(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== 'object') return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>).slice(0, 8)) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,40}$/.test(k)) continue;
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    out[k] = truncate(scrubString(String(v)), 80);
  }
  return out;
}

export function validJourneyId(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,79}$/.test(v) ? v : null;
}
