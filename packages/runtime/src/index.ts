import { Crosshairs } from './collector.js';
import { HOST_KEY, INSTALLED } from './ids.js';
import { DEFAULT_PREBOOT_QUEUE_LIMIT } from './collector.js';
import type { BootOptions, Env } from './types.js';

export * from './types.js';
export { Crosshairs, serializeArtifact, sortKeys, changedSubKeys, TRAIL_CAPACITY, validateManifest, DEFAULT_TEARDOWN_GRACE_MS, TOMBSTONE_RETENTION_MS, DEFAULT_PREBOOT_QUEUE_LIMIT } from './collector.js';
export {
  ARTIFACT_ENVELOPE_VERSION, MANIFEST_SCHEMA_MAJOR, LINE_BUCKET, EXPORT_LIMIT_DEFAULT, EXPORT_LIMIT_MAX, INCIDENT_CLASS_NUMBER, NON_INCIDENT_RULES,
  buildArtifact, exportArtifacts, fingerprintV1, canonicalJson, normalizeUrl, normalizeFile, normalizeTarget, stripSelectorValues, ruleContract, HostPolicyRegistry,
  type ArtifactEnvelope, type ExportFilter, type ExportResult, type IncidentClass, type HostGrant,
} from './artifact.js';
export { sha256Hex } from './sha256.js';
export {
  tokenize, isSensitiveKey, sanitize, previewValue, shapePreview, boundedStringify, redactArtifact, scrubString, findLeaks, MAX_PREVIEW, REDACTED,
  configureRedaction, redactionCounters, resetRedactionCounters, redactionPolicySummary, withBoundary, stripValues, type RedactionBoundary, type RedactionCounters,
} from './redact.js';
export { PolicyRegistry, RULE_CATALOG, fingerprint, incidentFingerprint, type RuleDefinition, type RuleId } from './policy.js';
export { Transport, QUEUE_CAPACITY, type SinkState, type SinkErrorClass } from './transport.js';
export { DEFAULT_THRESHOLDS, evaluateDegradation, type SeamState } from './health.js';
export { migrateArtifact, detectArtifactVersion, type MigrationResult } from './migrate.js';
export { crosshairsGate, type GateOptions, type GateResult } from './gate.js';
export * from './version.js';
export { classifyManifest, normalizeRemote, fetchAndNormalize } from './normalizer.js';
export { checkCrosshairsInvariants, assertCrosshairsInvariants } from './invariants.js';
export { createBridgeClient } from './bridge-client.js';
export { crosshairsFederationPlugin, type CrosshairsFederationOptions } from './federation.js';
export { id, matchResource, FN_META, INSTALLED, HOST_KEY } from './ids.js';
export { sha1Hex, sha1_8 } from './sha1.js';

const g: any = typeof window !== 'undefined' ? window : globalThis;

/** SIT activation: ?crosshairs=1, localStorage.crosshairs = '1', or Playwright's init flag. */
export function sitOptIn(): boolean {
  try { if (new URLSearchParams(g.location?.search ?? '').get('crosshairs') === '1') return true; } catch { /* ignore */ }
  try { if (g.localStorage?.getItem('crosshairs') === '1') return true; } catch { /* ignore */ }
  return g.__CROSSHAIRS_PLAYWRIGHT__ === true;
}

/**
 * Pre-mount boot. Call from the host shell bootstrap before any remote entry loads or Zone.js is imported.
 * Idempotent: a second call returns the same collector and installs nothing.
 */
/** Kill switch read before anything is installed: config, a window flag set by the platform, or localStorage. */
export function killSwitchEngaged(options: BootOptions = {}): string | null {
  if (options.killSwitch?.disabled === true) return 'config';
  if (g.__CROSSHAIRS_KILL__ === true) return 'window.__CROSSHAIRS_KILL__';
  try { if (g.localStorage?.getItem('crosshairs:kill') === '1') return "localStorage 'crosshairs:kill'"; } catch { /* ignore */ }
  return null;
}

/** Methods an MFE may queue before the host collector exists (never policy: MFEs can't self-authorize). */
const PREBOOT_DROPPED = Symbol.for('crosshairs.preboot.dropped');
const QUEUEABLE = new Set(['registerManifest', 'registerSingleton', 'setJourney', 'setCorrelation', 'registerStamp']);

/**
 * Pre-boot call for MFE code that may run before the host boots: calls the collector when it exists, otherwise
 * queues `[method, ...args]` in window.__CROSSHAIRS__ (bounded: oldest dropped past the limit).
 */
export function crosshairsCall(method: string, ...args: unknown[]): void {
  try {
    const h = g[HOST_KEY] ?? (g[INSTALLED] ? g.__CROSSHAIRS__ : null);
    if (h && typeof h[method] === 'function') { h[method](...args); return; }
    if (!QUEUEABLE.has(method)) return;
    const q: unknown[] = Array.isArray(g.__CROSSHAIRS__) ? g.__CROSSHAIRS__ : (g.__CROSSHAIRS__ === undefined ? (g.__CROSSHAIRS__ = []) : null);
    if (!q) return;
    // Full queue: keep the earliest calls (manifests register first) and count the overflow.
    if (q.length >= DEFAULT_PREBOOT_QUEUE_LIMIT) {
      try { Object.defineProperty(q, PREBOOT_DROPPED, { value: (Number((q as any)[PREBOOT_DROPPED]) || 0) + 1, configurable: true, writable: true, enumerable: false }); } catch { /* ignore */ }
      return;
    }
    q.push([method, ...args]);
  } catch { /* fail-open */ }
}

export function boot(options: BootOptions = {}): Crosshairs | null {
  // Never overwrite an active collector, including one bound by another copy of this runtime.
  if (g[HOST_KEY] && typeof g[HOST_KEY].registerManifest === 'function') {
    for (const m of options.manifests ?? []) g[HOST_KEY].registerManifest(m);
    return g[HOST_KEY] as Crosshairs;
  }
  if (g[INSTALLED] && g.__CROSSHAIRS__ && !Array.isArray(g.__CROSSHAIRS__) && typeof g.__CROSSHAIRS__.registerManifest === 'function') {
    for (const m of options.manifests ?? []) g.__CROSSHAIRS__.registerManifest(m);
    return g.__CROSSHAIRS__ as Crosshairs;
  }
  const env: Env = options.env ?? (g.__CROSSHAIRS_ENV__ as Env) ?? 'dev';
  // dev is always on; sit and uat are opt-in.
  // Stage 1 safe rollout: `enabled: false` never starts the collector. Absent, dev is on and sit/uat need the tab's opt-in.
  const active = options.enabled ?? options.activate ?? (env === 'dev' ? true : sitOptIn());
  if (!active) return null;
  const killed = killSwitchEngaged(options);
  if (killed) {
    try { g.console?.info?.(`[crosshairs] not started: kill switch (${killed})`); } catch { /* ignore */ }
    return null;
  }
  let cx: Crosshairs;
  try { cx = new Crosshairs(options, env); } catch (e) {
    // Boot must never break the host: report and run without instrumentation.
    try { g.console?.warn?.('[crosshairs] boot failed; running without instrumentation', String((e as Error)?.message ?? e)); } catch { /* ignore */ }
    return null;
  }
  // Pre-boot queue left by MFEs that ran first (bounded; unknown methods rejected).
  let queued: unknown[] = [];
  let enqueueDropped = 0;
  try {
    if (Array.isArray(g.__CROSSHAIRS__)) { queued = g.__CROSSHAIRS__.slice(); enqueueDropped = Number((g.__CROSSHAIRS__ as any)[PREBOOT_DROPPED]) || 0; }
  } catch { /* hostile getter: treat as empty */ }
  // Registration can collide with a host-owned, non-configurable property: never throw into the SPA.
  try {
    Object.defineProperty(g, INSTALLED, { value: true, configurable: true, writable: true, enumerable: false });
    Object.defineProperty(g, '__CROSSHAIRS__', { value: cx, configurable: true, writable: false, enumerable: false });
    Object.defineProperty(g, HOST_KEY, { value: cx, configurable: true, writable: false, enumerable: false });
    g.__CROSSHAIRS_WRAP__ = (fn: Function, meta: any) => cx.wrapFn(fn, meta);
    g.__CROSSHAIRS_WRAP_METHODS__ = (Cls: any, metas: any) => cx.wrapMethods(Cls, metas);
    g.__CROSSHAIRS_BIND__ = (cb: Function) => cx.bindContext(cb, 'build-plugin');
    // Re-entry point used by the idempotency acceptance test (calling it again is a no-op).
    g.__CROSSHAIRS_BOOT__ = boot;
  } catch (e) {
    try { if (g[HOST_KEY] === cx) delete g[HOST_KEY]; } catch { /* ignore */ }
    try { if (g.__CROSSHAIRS__ === cx) delete g.__CROSSHAIRS__; } catch { /* ignore */ }
    try { delete g[INSTALLED]; } catch { /* ignore */ }
    for (const k of ['__CROSSHAIRS_WRAP__', '__CROSSHAIRS_WRAP_METHODS__', '__CROSSHAIRS_BIND__', '__CROSSHAIRS_BOOT__']) { try { delete g[k]; } catch { /* ignore */ } }
    try { g.console?.warn?.('[crosshairs] could not register on window; running without instrumentation', String((e as Error)?.message ?? e)); } catch { /* ignore */ }
    return null;
  }
  try { cx.install(); } catch (e) {
    try { cx.reset(); } catch { /* ignore */ }
    try { g.console?.warn?.('[crosshairs] install failed; hooks restored', String((e as Error)?.message ?? e)); } catch { /* ignore */ }
    return null;
  }
  const limit = Math.max(0, Math.min(10_000, options.preBootQueueLimit ?? DEFAULT_PREBOOT_QUEUE_LIMIT));
  const dropped = Math.max(0, queued.length - limit);
  cx.preBoot.dropped = dropped + enqueueDropped;
  for (const entry of queued.slice(0, limit)) {
    try {
      const [method, ...args] = Array.isArray(entry) ? entry : [];
      if (typeof method !== 'string' || !QUEUEABLE.has(method) || typeof (cx as any)[method] !== 'function') { cx.preBoot.rejected++; continue; }
      (cx as any)[method](...args);
      cx.preBoot.drained++;
    } catch { cx.preBoot.rejected++; }
  }
  return cx;
}

export function getCrosshairs(): Crosshairs | null {
  try {
    const c = g[HOST_KEY] ?? g.__CROSSHAIRS__;
    return c && !Array.isArray(c) && typeof c.snapshot === 'function' ? (c as Crosshairs) : null;
  } catch { return null; }
}
