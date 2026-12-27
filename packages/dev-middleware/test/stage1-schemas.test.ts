// @vitest-environment jsdom
/** Stage 1 output must validate against the published schemas (the middleware rejects anything that doesn't). */
import { it, expect } from 'vitest';
import { boot } from '../../runtime/src/index.js';
import { validateArtifact } from '../src/index.js';
it('feat-0016:happy a snapshot, an artifact export and a Stage 1 manifest from every incident class validate', async () => {
  const meta = (mfe: string, symbol: string, extra: any = {}) => ({ mfe, file: `src/${symbol}.ts`, line: 12, symbol, buildId: `${mfe}-b1`, ...extra });
  const cx = boot({ env: 'sit', enabled: true, console: false, teardownGraceMs: 5, hostPolicy: { policyVersion: 'pol_1', grants: [{ mfe: 'cart', resource: 'win::__T__', access: 'write', state: 'approved', repoRef: 'org/cart@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0' }] }, manifests: [
    { mfe: 'host', ownerTeam: 'platform', role: 'host', schemaVersion: '1.0.0', layout: { allowedPortalSelectors: ['#modal-root'] } } as any,
    { mfe: 'cart', ownerTeam: 'c', schemaVersion: '1.1.0', globals: { writes: ['__C__'], requestedPermissions: [{ key: '__T__', access: 'write', reason: 'x', repoRef: 'org/cart@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0' }] }, watchGlobals: ['__C__', '__T__'], lifecycle: { maxRetainedHandles: 0, teardownGraceMs: 5, allowedPersistentSubscriptions: [] }, state: { esmSingletons: [{ name: 'f', resetOnUnmount: true, allowedCrossRouteKeys: [] }] }, layout: { maxZIndex: 10, allowedPortalSelectors: [], styleScopeMode: 'prefix' }, crossRouteRetention: false, vendorAllowlist: ['lodash'] } as any,
    { mfe: 'future', ownerTeam: 'f', schemaVersion: '2.0.0' } as any,
  ] })!;
  const ep = cx.mount('cart'); cx.mount('cart');
  const st = { q: '' }; cx.registerSingleton({ mfe: 'cart', name: 'f', read: () => st });
  cx.wrapFn(() => {
    (window as any).__C__ = 1; (window as any).__T__ = 2; localStorage.setItem('x?y', 'v');
    document.addEventListener('scroll', () => undefined); setInterval(() => undefined, 9999);
    const d = document.createElement('div'); d.style.zIndex = '99'; document.body.appendChild(d); st.q = 'a';
  }, meta('cart', 'Comp', { kind: 'component' }))();
  history.pushState({}, '', '/a/123');
  cx.unmount('cart', ep);
  await new Promise((r) => setTimeout(r, 40));
  (window as any).__G__ = 1; cx.checkpoint('t'); delete (window as any).__G__; cx.checkpoint('t');
  const snap = cx.snapshot();
  const rules = new Set(Object.values(snap.governanceViolationsByResource).flat().map((v: any) => v.rule));
  for (const r of ['undeclared-write', 'layout-portal-escape', 'layout-zindex-budget', 'esm-singleton-bleed', 'esm-singleton-not-reset', 'global-delete']) expect(rules).toContain(r);
  expect(validateArtifact('latest', snap)).toEqual({ ok: true, errors: [] });
  const arts = cx.exportArtifacts({ limit: 512 });
  expect(arts.artifacts.length).toBeGreaterThan(0);
  expect(validateArtifact('artifact', arts)).toEqual({ ok: true, errors: [] });
  const manifest = { schemaVersion: '1.1.0', mfeId: 'cart', team: 'c', globals: { requestedPermissions: [{ key: '__T__', access: 'write', repoRef: 'org/cart@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0' }] }, lifecycle: { teardownGraceMs: 250 } };
  expect(validateArtifact('manifest', manifest)).toEqual({ ok: true, errors: [] });
  expect(validateArtifact('manifest', { ...manifest, schemaVersion: 'two' }).ok).toBe(false);
  cx.reset();
});
