import { Crosshairs } from './collector.js';
import { HOST_KEY, INSTALLED } from './ids.js';
import { RUNTIME_VERSION } from './version.js';
import { DEFAULT_PREBOOT_QUEUE_LIMIT } from './collector.js';
import type { BootOptions, Env } from './types.js';

export * from './types.js';
export { Crosshairs, serializeArtifact, sortKeys, changedSubKeys, TRAIL_CAPACITY, validateManifest, DEFAULT_TEARDOWN_GRACE_MS, TOMBSTONE_RETENTION_MS, DEFAULT_PREBOOT_QUEUE_LIMIT, MAX_PLUGIN_HOOKS } from './collector.js';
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
export { Transport, QUEUE_CAPACITY, KEEPALIVE_BUDGET, cleanSinkHeaders, type SinkState, type SinkErrorClass } from './transport.js';
export { DEFAULT_THRESHOLDS, evaluateDegradation, type SeamState } from './health.js';
export { migrateArtifact, detectArtifactVersion, type MigrationResult } from './migrate.js';
export { crosshairsGate, type GateOptions, type GateResult } from './gate.js';
export { parseIgnore, ignoreState, levelRank, isDate, expiresAt, IgnoreFileError, IGNORE_FILE, IGNORE_SCHEMA_URL, IGNORE_LEVELS, FLEET_SCOPE, type IgnoreFile, type IgnoreEntry, type IgnoreLevel, type IgnoreState } from './ignore.js';
export * from './version.js';
export { parseRepository, repositoryWebUrl } from './repository.js';
export { classifyManifest, normalizeRemote, fetchAndNormalize } from './normalizer.js';
export { checkCrosshairsInvariants, assertCrosshairsInvariants } from './invariants.js';
export { createBridgeClient } from './bridge-client.js';
export { crosshairsFederationPlugin, type CrosshairsFederationOptions } from './federation.js';
export { id, matchResource, manifestRequests, FN_META, INSTALLED, HOST_KEY, type ManifestRequestShape } from './ids.js';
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
const QUEUEABLE = new Set(['registerManifest', 'registerSingleton', 'setJourney', 'setCorrelation', 'registerStamp', 'onBeforeLogout', 'onMfeRegistered']);

/**
 * Pre-boot call for MFE code that may run before the host boots: calls the collector when it exists, otherwise
 * queues `[method, ...args]` in window.__CROSSHAIRS__ (bounded: oldest dropped past the limit).
 */
export function crosshairsCall(method: string, ...args: unknown[]): void {
  try {
    if (killSwitchEngaged()) return; // a killed page queues and calls nothing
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

/**
 * What page code sees on window (`__CROSSHAIRS__` and `Symbol.for('crosshairs.host.v1')`): read, record and
 * register methods only. Host controls (policy, kill switch, enable, reset, fault injection) stay on the object
 * that boot() returns to the host. This keeps casual or accidental governance changes off the global; it is not a
 * sandbox against hostile same-origin code, which can always patch the page.
 */
const FACADE_METHODS = [
  'activeEpoch', 'attachRemote', 'bindContext', 'checkpoint', 'compliance', 'coverage', 'endSession', 'envelope', 'export',
  'exportArtifacts', 'flush', 'health', 'hookState', 'incidentArtifact', 'loadManifest', 'logout', 'mount', 'noteRuntimeCopy', 'onBeforeLogout', 'onMfeRegistered',
  'recordProfile', 'recordRemote', 'registerAdapter', 'registerManifest', 'registerRemote', 'registerSingleton', 'registerStamp',
  'registries', 'remoteLoadFailed', 'remoteMfe', 'reportError', 'runWith', 'scanStyles', 'setCorrelation', 'setJourney', 'snapshot', 'status',
  'trackSubscription', 'unmount', 'watchGlobal', 'wrapFn', 'wrapMethods',
] as const;

function makeFacade(cx: Crosshairs, withDebug: boolean): object {
  const f: Record<string, unknown> = {};
  for (const name of FACADE_METHODS) {
    const fn = (cx as any)[name];
    // Page code calls these: a collector fault must never throw into an MFE. Wrappers hand back the original function.
    const passThrough = name === 'wrapFn' || name === 'bindContext';
    if (typeof fn === 'function') Object.defineProperty(f, name, { value: (...a: unknown[]) => { try { return fn.apply(cx, a); } catch { return passThrough ? a[0] : undefined; } }, enumerable: true });
  }
  Object.defineProperty(f, 'version', { get: () => cx.version, enumerable: true });
  Object.defineProperty(f, 'env', { get: () => cx.env, enumerable: true });
  Object.defineProperty(f, 'enabled', { get: () => cx.enabled, enumerable: true });
  // Queue-compatible: a late MFE's `__CROSSHAIRS__.push(['registerManifest', m])` dispatches, nothing else does.
  Object.defineProperty(f, 'push', {
    value: (...entries: unknown[]) => {
      for (const entry of entries) {
        try {
          const [method, ...args] = Array.isArray(entry) ? entry : [];
          if (typeof method === 'string' && QUEUEABLE.has(method)) (cx as any)[method](...args);
        } catch { /* fail-open */ }
      }
      return 0;
    },
  });
  if (withDebug) Object.defineProperty(f, '__debug', { get: () => cx.__debug });
  return Object.freeze(f);
}

let current: Crosshairs | null = null;

function restoreQueue(q: unknown[] | null): void {
  if (!q) return;
  try { if (g.__CROSSHAIRS__ === undefined) g.__CROSSHAIRS__ = q; } catch { /* ignore */ }
}

export function boot(options: BootOptions = {}): Crosshairs | null {
  // Never overwrite an active collector, including one bound by another copy of this runtime.
  try {
    if (current && g[HOST_KEY] === (current as any).__facade) {
      for (const m of options.manifests ?? []) current.registerManifest(m);
      return current;
    }
    const bound = g[HOST_KEY] ?? (g[INSTALLED] && !Array.isArray(g.__CROSSHAIRS__) ? g.__CROSSHAIRS__ : null);
    if (bound && typeof bound.registerManifest === 'function') {
      // Another copy of this runtime bound first (e.g. a split shared chunk). This copy starts nothing and returns
      // null: the bound collector is reachable only through its page facade, which has no host controls.
      // A copy told not to run (enabled: false or a kill switch) registers nothing either.
      if (options.enabled === false || options.activate === false || killSwitchEngaged(options)) return null;
      const ignored = Object.keys(options).filter((k) => k !== 'manifests' && (options as Record<string, unknown>)[k] !== undefined);
      try { bound.noteRuntimeCopy?.(RUNTIME_VERSION, ignored); } catch { /* ignore */ }
      if (ignored.length) {
        try { g.console?.warn?.(`[crosshairs] another runtime copy is already bound; boot options ignored: ${ignored.join(', ')}`); } catch { /* ignore */ }
      }
      for (const m of options.manifests ?? []) { try { bound.registerManifest(m); } catch { /* fail-open */ } }
      return null;
    }
  } catch { return null; }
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
  let origQueue: unknown[] | null = null; // put back if boot rolls back, so queued calls survive a later boot
  try {
    if (Array.isArray(g.__CROSSHAIRS__)) { origQueue = g.__CROSSHAIRS__; queued = g.__CROSSHAIRS__.slice(); enqueueDropped = Number((g.__CROSSHAIRS__ as any)[PREBOOT_DROPPED]) || 0; }
  } catch { /* hostile getter: treat as empty */ }
  const facade = makeFacade(cx, env === 'dev' || g.__CROSSHAIRS_PLAYWRIGHT__ === true);
  // Registration can collide with a host-owned, non-configurable property: never throw into the SPA.
  try {
    Object.defineProperty(g, INSTALLED, { value: true, configurable: true, writable: true, enumerable: false });
    Object.defineProperty(cx, '__facade', { value: facade });
    // Accessors, not read-only values: a late MFE's `window.__CROSSHAIRS__ = window.__CROSSHAIRS__ || []` must not
    // throw in strict-mode ESM. Assigning an array drains it as queue calls; any other assignment is ignored.
    const set = (v: unknown) => { try { if (Array.isArray(v)) (facade as any).push(...v); } catch { /* fail-open */ } };
    Object.defineProperty(g, '__CROSSHAIRS__', { get: () => facade, set, configurable: true, enumerable: false });
    Object.defineProperty(g, HOST_KEY, { get: () => facade, set, configurable: true, enumerable: false });
    g.__CROSSHAIRS_WRAP__ = (fn: Function, meta: any) => cx.wrapFn(fn, meta);
    g.__CROSSHAIRS_WRAP_METHODS__ = (Cls: any, metas: any) => cx.wrapMethods(Cls, metas);
    g.__CROSSHAIRS_BIND__ = (cb: Function) => cx.bindContext(cb, 'build-plugin');
    // Re-entry point used by the idempotency acceptance test (calling it again is a no-op). Page code gets the
    // facade back, never the host's full object.
    g.__CROSSHAIRS_BOOT__ = (o?: BootOptions) => { const r = boot(o); return r === cx ? facade : r; };
  } catch (e) {
    try { if (g[HOST_KEY] === (cx as any).__facade) delete g[HOST_KEY]; } catch { /* ignore */ }
    try { if (g.__CROSSHAIRS__ === (cx as any).__facade) delete g.__CROSSHAIRS__; } catch { /* ignore */ }
    try { delete g[INSTALLED]; } catch { /* ignore */ }
    for (const k of ['__CROSSHAIRS_WRAP__', '__CROSSHAIRS_WRAP_METHODS__', '__CROSSHAIRS_BIND__', '__CROSSHAIRS_BOOT__']) { try { delete g[k]; } catch { /* ignore */ } }
    restoreQueue(origQueue);
    try { g.console?.warn?.('[crosshairs] could not register on window; running without instrumentation', String((e as Error)?.message ?? e)); } catch { /* ignore */ }
    return null;
  }
  try { cx.install(); } catch (e) {
    try { cx.reset(); } catch { /* ignore */ }
    restoreQueue(origQueue);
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
  current = cx;
  return cx;
}

export function getCrosshairs(): Crosshairs | null {
  try {
    // This copy of the runtime booted the collector: the full object (host controls included).
    if (current && g[HOST_KEY] === (current as any).__facade) return current;
    // Otherwise (an adapter or remote bundling its own copy): the page-facing facade, typed for its methods.
    const c = g[HOST_KEY] ?? g.__CROSSHAIRS__;
    return c && !Array.isArray(c) && typeof c.snapshot === 'function' ? (c as Crosshairs) : null;
  } catch { return null; }
}
