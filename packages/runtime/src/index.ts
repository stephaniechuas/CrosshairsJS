import { Crosshairs } from './collector.js';
import { INSTALLED } from './ids.js';
import type { BootOptions, Env } from './types.js';

export * from './types.js';
export { Crosshairs, serializeArtifact, sortKeys, changedSubKeys, TRAIL_CAPACITY, validateManifest } from './collector.js';
export {
  tokenize, isSensitiveKey, sanitize, previewValue, boundedStringify, redactArtifact, scrubString, findLeaks, MAX_PREVIEW, REDACTED,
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
export { id, matchResource, FN_META, INSTALLED } from './ids.js';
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

export function boot(options: BootOptions = {}): Crosshairs | null {
  if (g[INSTALLED] && g.__CROSSHAIRS__) {
    for (const m of options.manifests ?? []) g.__CROSSHAIRS__.registerManifest(m);
    return g.__CROSSHAIRS__ as Crosshairs;
  }
  const env: Env = options.env ?? (g.__CROSSHAIRS_ENV__ as Env) ?? 'dev';
  // dev is always on; sit and uat are opt-in.
  const active = options.activate ?? (env === 'dev' ? true : sitOptIn());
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
  Object.defineProperty(g, INSTALLED, { value: true, configurable: true, writable: true, enumerable: false });
  Object.defineProperty(g, '__CROSSHAIRS__', { value: cx, configurable: true, writable: false, enumerable: false });
  g.__CROSSHAIRS_WRAP__ = (fn: Function, meta: any) => cx.wrapFn(fn, meta);
  g.__CROSSHAIRS_WRAP_METHODS__ = (Cls: any, metas: any) => cx.wrapMethods(Cls, metas);
  g.__CROSSHAIRS_BIND__ = (cb: Function) => cx.bindContext(cb, 'build-plugin');
  // Re-entry point used by the idempotency acceptance test (calling it again is a no-op).
  g.__CROSSHAIRS_BOOT__ = boot;
  try { cx.install(); } catch (e) {
    try { cx.reset(); } catch { /* ignore */ }
    try { g.console?.warn?.('[crosshairs] install failed; hooks restored', String((e as Error)?.message ?? e)); } catch { /* ignore */ }
    return null;
  }
  return cx;
}

export function getCrosshairs(): Crosshairs | null {
  return (g.__CROSSHAIRS__ as Crosshairs) ?? null;
}
