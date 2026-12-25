// @vitest-environment jsdom
// fix-0002: outside dev, a canary build's manifest is fixed for the page, like the primary build's.
import { describe, it, expect, afterEach } from 'vitest';
import { boot, getCrosshairs } from '../src/index.js';

const page = () => (window as any).__CROSSHAIRS__;
const cart = (extra: Record<string, unknown> = {}) => ({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', approved: { write: ['storage::local::cart:*'] }, ...extra });
const canary = (extra: Record<string, unknown> = {}) => cart({ buildId: 'b2', ...extra });
const meta = (buildId: string) => ({ mfe: 'cart', file: 'src/c.ts', line: 1, symbol: 'c', buildId });
const errors = (cx: any) => cx.registries().contracts.errors as string[];
const findings = (cx: any, resource: string) =>
  (Object.values(cx.snapshot().governanceViolationsByResource).flat() as any[]).filter((x) => x.mfe === 'cart' && x.resource === resource);
// Boot outside dev with cart's primary build b1 registered and its canary b2 seen on the page.
const start = (env = 'sit') => {
  const cx: any = boot({ env, enabled: true, console: false })!;
  page().registerManifest(cart());
  cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b2', sv: 1 });
  return cx;
};
afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* already gone */ }
  localStorage.clear(); sessionStorage.clear();
  try { delete (window as any).__CROSSHAIRS__; } catch { /* non-configurable */ }
});

describe('fix-0002 a canary build registered twice with different approvals', () => {
  it('fix-0002:happy outside dev the second canary manifest is refused as contested and the first one stays in force', () => {
    const cx = start();
    expect(page().registerManifest(canary())).toBe(true);
    expect(page().registerManifest(canary({ approved: { write: ['*'] } }))).toBe(false);
    expect(cx.health().stage1.manifestContested).toBe(1);
    expect(errors(cx).join('\n')).toMatch(/cart: manifest contested: a different manifest for build b2 was already registered \(team team-cart\)/);
    // The first canary manifest still decides: a write outside cart:* by build b2 is still a finding.
    cx.wrapFn(() => localStorage.setItem('elsewhere', '1'), meta('b2'))();
    expect(findings(cx, 'storage::local::elsewhere').length).toBeGreaterThan(0);
    expect(cx.snapshot().mfes.cart.buildId).toBe('b1');
  });

  // The same canary manifest again staying a silent repeat is proved by fix-0001's order test, tagged fix-0002:fallback.
  it('fix-0002:fallback another changed field in a canary manifest is refused as a replacement, not contested', () => {
    const cx = start();
    page().registerManifest(canary());
    expect(page().registerManifest(canary({ multiWriter: ['storage::local::cart:*'] }))).toBe(false);
    expect(errors(cx).join('\n')).toMatch(/cart: manifest for build b2 is already registered; runtime replacement ignored outside dev/);
    expect(cx.health().stage1.manifestContested).toBe(0);
  });

  it('fix-0002:fallback in dev a changed canary manifest still replaces the earlier one (hot reload)', () => {
    const cx = start('dev');
    page().registerManifest(canary());
    expect(page().registerManifest(canary({ approved: { write: ['storage::local::*'] } }))).toBe(true);
    expect(cx.health().stage1.manifestContested).toBe(0);
    cx.wrapFn(() => localStorage.setItem('elsewhere', '1'), meta('b2'))();
    expect(findings(cx, 'storage::local::elsewhere')).toHaveLength(0);
  });

  it('fix-0002:input a canary for a build seen only from a mount (no stamp) cannot change its team either', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest(cart());
    cx.mount('cart', { buildId: 'b2' });
    expect(page().registerManifest(canary())).toBe(true);
    expect(page().registerManifest(canary({ ownerTeam: 'team-other' }))).toBe(false);
    expect(cx.health().stage1.manifestContested).toBe(1);
    // Key order and stage 1 aliases still make an identical canary a repeat, not a contest.
    expect(page().registerManifest({ approved: { write: ['storage::local::cart:*'] }, buildId: 'b2', team: 'team-cart', mfeId: 'cart' })).toBe(true);
    expect(cx.health().stage1.manifestContested).toBe(1);
  });

  it('fix-0002:order a canary refused before its build is seen can still register once seen, and only that first manifest holds', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest(cart());
    expect(page().registerManifest(canary({ approved: { write: ['*'] } }))).toBe(false);
    expect(errors(cx).join('\n')).toMatch(/buildId b2 has not been seen on this page/);
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b2', sv: 1 });
    expect(page().registerManifest(canary())).toBe(true);
    expect(page().registerManifest(canary({ approved: { write: ['*'] } }))).toBe(false);
    expect(cx.health().stage1.manifestContested).toBe(1);
    // The primary build is untouched by either.
    expect(page().registerManifest(cart())).toBe(true);
    expect(cx.snapshot().mfes.cart.buildId).toBe('b1');
  });

  it('fix-0002:integration a refused canary manifest is not reported to onMfeRegistered plugins', () => {
    const cx = start();
    const seen: any[] = [];
    cx.onMfeRegistered((r: any) => seen.push(r));
    page().registerManifest(canary());
    page().registerManifest(canary({ approved: { write: ['*'] } }));
    expect(seen.filter((r) => r.buildId === 'b2')).toEqual([{ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b2', role: 'remote', canary: true }]);
  });
});

describe('fix-0002 audit: other ways to swap a canary manifest', () => {
  it('fix-0002:order a canary registered before the host-passed copy gives way keeps its first manifest', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [cart()] })!;
    cx.mount('cart', { buildId: 'b2' }); // b2 seen, no stamp yet
    expect(page().registerManifest(canary())).toBe(true);
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b2', sv: 1 });
    expect(page().registerManifest(canary({ approved: { write: ['*'] } }))).toBe(false);
    expect(cx.health().stage1.manifestContested).toBe(1);
    expect(cx.snapshot().mfes.cart.buildId).toBe('b1');
    cx.wrapFn(() => localStorage.setItem('elsewhere', '1'), meta('b2'))();
    expect(findings(cx, 'storage::local::elsewhere').length).toBeGreaterThan(0);
  });

  it('fix-0002:input an MFE name with @ cannot take over the canary entry of another MFE, or block a real one', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest(cart());
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'x@b2', sv: 1 });
    expect(page().registerManifest(canary({ buildId: 'x@b2' }))).toBe(true);
    // cart@x build b2 used to share the key cart@x@b2 with cart's canary x@b2.
    expect(page().registerManifest({ mfe: 'cart@x', ownerTeam: 'team-x', buildId: 'b2', approved: { write: ['*'] } })).toBe(true);
    expect(cx.health().stage1.manifestContested).toBe(0);
    cx.wrapFn(() => localStorage.setItem('elsewhere', '1'), meta('x@b2'))();
    expect(findings(cx, 'storage::local::elsewhere').length).toBeGreaterThan(0);
  });

  it('fix-0002:fallback at the per-build cap a new MFE never evicts the manifest of a canary', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest(cart({ approved: { write: ['*'] } }));
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b2', sv: 1 });
    page().registerManifest(canary());
    // Fill the per-build map (512) with canaries of MFEs that have no buildId of their own.
    for (let i = 0; i < 170; i++) {
      page().registerManifest({ mfe: `m${i}`, ownerTeam: 't' });
      for (const b of ['c1', 'c2', 'c3']) { cx.registerStamp({ mfe: `m${i}`, ownerTeam: 't', buildId: b, sv: 1 }); page().registerManifest({ mfe: `m${i}`, ownerTeam: 't', buildId: b }); }
    }
    expect(page().registerManifest({ mfe: 'late1', ownerTeam: 't', buildId: 'l1' })).toBe(true);
    expect(page().registerManifest({ mfe: 'late2', ownerTeam: 't', buildId: 'l2' })).toBe(true);
    // b2 is still judged by its own manifest, not cart's main one that approves everything.
    cx.wrapFn(() => localStorage.setItem('elsewhere', '1'), meta('b2'))();
    expect(findings(cx, 'storage::local::elsewhere').length).toBeGreaterThan(0);
  });
});
