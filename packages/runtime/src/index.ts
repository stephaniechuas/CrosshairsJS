import { Crosshairs } from './collector.js';
import { INSTALLED } from './ids.js';
import type { BootOptions, Env } from './types.js';

export * from './types.js';
export { Crosshairs, serializeArtifact, sortKeys, changedSubKeys, TRAIL_CAPACITY } from './collector.js';
export { tokenize, isSensitiveKey, sanitize, previewValue, boundedStringify, redactArtifact, scrubString, findLeaks, MAX_PREVIEW, REDACTED } from './redact.js';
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
export function boot(options: BootOptions = {}): Crosshairs | null {
  if (g[INSTALLED] && g.__CROSSHAIRS__) {
    for (const m of options.manifests ?? []) g.__CROSSHAIRS__.registerManifest(m);
    return g.__CROSSHAIRS__ as Crosshairs;
  }
  const env: Env = options.env ?? (g.__CROSSHAIRS_ENV__ as Env) ?? 'dev';
  const active = options.activate ?? (env === 'dev' ? true : sitOptIn());
  if (!active) return null;
  const cx = new Crosshairs(options, env);
  Object.defineProperty(g, INSTALLED, { value: true, configurable: true, writable: true, enumerable: false });
  Object.defineProperty(g, '__CROSSHAIRS__', { value: cx, configurable: true, writable: false, enumerable: false });
  g.__CROSSHAIRS_WRAP__ = (fn: Function, meta: any) => cx.wrapFn(fn, meta);
  g.__CROSSHAIRS_WRAP_METHODS__ = (Cls: any, metas: any) => cx.wrapMethods(Cls, metas);
  g.__CROSSHAIRS_BIND__ = (cb: Function) => cx.bindContext(cb, 'build-plugin');
  // Re-entry point used by the idempotency acceptance test (calling it again is a no-op).
  g.__CROSSHAIRS_BOOT__ = boot;
  cx.install();
  return cx;
}

export function getCrosshairs(): Crosshairs | null {
  return (g.__CROSSHAIRS__ as Crosshairs) ?? null;
}
