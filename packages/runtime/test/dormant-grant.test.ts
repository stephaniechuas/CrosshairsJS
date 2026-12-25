// @vitest-environment jsdom
// feat-0307: a host grant for a window global counts only while the MFE's manifest declares it (shadow mode first).
import { describe, it, expect, afterEach } from 'vitest';
import { boot, getCrosshairs, HostPolicyRegistry, RULE_CATALOG } from '../src/index.js';
import type { Crosshairs } from '../src/collector.js';
import type { FnMeta } from '../src/types.js';

const SHA = 'org/cart@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0';
const meta = (mfe: string, symbol: string, buildId = `${mfe}-b1`): FnMeta => ({ mfe, file: `src/${symbol}.ts`, line: 1, symbol, buildId });
const all = (cx: Crosshairs) => Object.values(cx.snapshot().governanceViolationsByResource).flat();
const grant = (resource: string, access: 'read' | 'write' | 'readwrite' = 'write') => ({ mfe: 'cart', resource, access, state: 'approved' as const, repoRef: SHA });
const host = { mfe: 'host', ownerTeam: 'platform', role: 'host' as const };
const cart = (globals: Record<string, unknown>) => ({ mfe: 'cart', ownerTeam: 'team-cart', globals, watchGlobals: ['__CART_COUNT__', '__CART_TOTAL__', '__app_x', '__app_y'] });
let cx: Crosshairs | null = null;
const clean = () => { getCrosshairs()?.reset(); cx = null; for (const k of ['__CROSSHAIRS__', '__CART_COUNT__', '__CART_TOTAL__', '__app_x', '__app_y']) { try { delete (window as any)[k]; } catch { /* ignore */ } } };
afterEach(clean);

const run = (globals: Record<string, unknown>, policy: Record<string, unknown>, act: (w: (k: string) => void, r: (k: string) => unknown) => void) => {
  cx = boot({ env: 'sit', enabled: true, console: false, manifests: [host, cart(globals)], hostPolicy: { policyVersion: 'pol_1', ...policy } as any })!;
  const w = cx.wrapFn((k: string) => { (window as any)[k] = 1; }, meta('cart', 'sync'));
  const r = cx.wrapFn((k: string) => (window as any)[k], meta('cart', 'peek'));
  act(w, r);
  return all(cx);
};

describe('feat-0307 runtime: a grant counts only while the manifest declares it', () => {
  it('feat-0307:happy shadow mode: an archived global the host still grants is allowed and gets a dormant-grant Info finding', () => {
    const vs = run({ writes: ['__CART_COUNT__'], archived: [{ key: '__CART_TOTAL__', access: 'write', from: 'requestedPermissions', archivedAt: '2026-12-01', grantRef: SHA }] },
      { grants: [grant('win::__CART_TOTAL__'), grant('win::__CART_COUNT__')] }, (w) => { w('__CART_TOTAL__'); w('__CART_COUNT__'); });
    expect(vs.find((v) => v.rule === 'dormant-grant' && v.resource === 'win::__CART_TOTAL__')).toMatchObject({ card: 'info', mfe: 'cart', approvalState: 'approved-partial' });
    expect(vs.find((v) => v.rule === 'undeclared-write' && v.resource === 'win::__CART_TOTAL__')).toBeUndefined();
    // A declared, granted global gets nothing.
    expect(vs.filter((v) => v.resource === 'win::__CART_COUNT__')).toEqual([]);
  });
  it('feat-0307:fallback with requireDeclaration the grant no longer counts: the access is undeclared, with no dormant-grant finding', () => {
    const vs = run({}, { requireDeclaration: true, grants: [grant('win::__CART_TOTAL__', 'readwrite')] }, (w, r) => { w('__CART_TOTAL__'); r('__CART_TOTAL__'); });
    expect(vs.find((v) => v.rule === 'undeclared-write' && v.resource === 'win::__CART_TOTAL__')).toMatchObject({ card: 'yellow' });
    expect(vs.find((v) => v.rule === 'undeclared-read' && v.resource === 'win::__CART_TOTAL__')).toBeTruthy();
    expect(vs.some((v) => v.rule === 'dormant-grant')).toBe(false);
  });
  it('feat-0307:input a pattern grant is dormant only for keys the manifest doesn\'t declare; requireDeclaration must be true, not truthy', () => {
    const vs = run({ writes: ['__app_x'] }, { requireDeclaration: 'yes', grants: [grant('win::__app_*')] }, (w) => { w('__app_x'); w('__app_y'); });
    expect(vs.filter((v) => v.rule === 'dormant-grant').map((v) => v.resource)).toEqual(['win::__app_y']);
    expect(vs.some((v) => v.rule === 'undeclared-write')).toBe(false);
    const p = new HostPolicyRegistry(); p.set({ requireDeclaration: 1 } as any); expect(p.requireDeclaration).toBe(false);
  });
  it('feat-0307:order before the MFE registers its manifest nothing is dormant; once it registers without the global, the granted access is', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [host], hostPolicy: { grants: [grant('win::__CART_TOTAL__')] } })!;
    const r = cx.wrapFn((k: string) => (window as any)[k], meta('cart', 'peek'));
    r('__CART_TOTAL__');
    expect(all(cx).some((v) => v.rule === 'dormant-grant')).toBe(false);
    // Manifests register on the MFE side, when the MFE runs (PR #23).
    cx.registerManifest({ ...cart({ reads: ['__CART_COUNT__'] }), buildId: 'cart-b1' } as any);
    r('__CART_TOTAL__');
    expect(all(cx).filter((v) => v.rule === 'dormant-grant').map((v) => v.resource)).toEqual(['win::__CART_TOTAL__']);
  });
  it('feat-0307:integration a new Info rule in the catalog; fingerprints of other findings are unchanged; the host and allowlisted globals are never dormant', () => {
    expect(RULE_CATALOG.find((r) => r.id === 'dormant-grant')).toMatchObject({ card: 'info', modes: { dev: 'observe', sit: 'report' } });
    const before = run({}, { grants: [] }, (w) => w('__CART_COUNT__')).find((v) => v.rule === 'undeclared-write')!.fingerprint;
    clean();
    const after = run({}, { grants: [grant('win::__CART_TOTAL__')] }, (w) => { w('__CART_COUNT__'); w('__CART_TOTAL__'); });
    expect(after.find((v) => v.rule === 'undeclared-write' && v.resource === 'win::__CART_COUNT__')!.fingerprint).toBe(before);
    clean();
    const allowed = run({}, { allow: ['win::__CART_TOTAL__'], grants: [grant('win::__CART_TOTAL__')] }, (w) => w('__CART_TOTAL__'));
    expect(allowed.some((v) => v.rule === 'dormant-grant')).toBe(false);
  });
});
