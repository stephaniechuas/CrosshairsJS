// @vitest-environment jsdom
// fix-0001: registering the same manifest twice is a silent success with no second effect.
import { describe, it, expect, afterEach } from 'vitest';
import { boot, getCrosshairs } from '../src/index.js';

const page = () => (window as any).__CROSSHAIRS__;
const cart = (extra: Record<string, unknown> = {}) => ({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', approved: { write: ['storage::local::cart:*'] }, ...extra });
const errors = (cx: any) => cx.registries().contracts.errors as string[];
afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* already gone */ }
  localStorage.clear(); sessionStorage.clear();
  try { delete (window as any).__CROSSHAIRS__; } catch { /* non-configurable */ }
});

describe('fix-0001 registering the same manifest twice', () => {
  it('fix-0001:happy feat-0010:order the same manifest after boot outside dev returns true and logs nothing', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    expect(page().registerManifest(cart())).toBe(true);
    expect(page().registerManifest(cart())).toBe(true);
    expect(errors(cx)).toEqual([]);
    expect(cx.health().stage1.manifestContested).toBe(0);
    expect(cx.registries().contracts.repeated).toEqual([{ mfe: 'cart', count: 1 }]);
  });

  it('fix-0001:fallback a different manifest for the same build is still refused and reported', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest(cart());
    // Same team, other approvals: contested.
    expect(page().registerManifest(cart({ approved: { write: ['*'] } }))).toBe(false);
    expect(cx.health().stage1.manifestContested).toBe(1);
    // Same team and approvals, another field changed: refused as a replacement, not contested.
    expect(page().registerManifest(cart({ multiWriter: ['storage::local::cart:*'] }))).toBe(false);
    expect(errors(cx).join('\n')).toMatch(/manifest contested/);
    expect(errors(cx).join('\n')).toMatch(/already registered; runtime replacement ignored/);
    expect(cx.health().stage1.manifestContested).toBe(1);
  });

  it('fix-0001:input key order and stage 1 aliases do not make an identical manifest look different', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest(cart({ globals: { reads: ['__A__'], writes: ['__B__'] } }));
    // Same content: keys reordered, mfeId/team aliases, and an invalid entry that validation drops either way.
    expect(page().registerManifest({ globals: { writes: ['__B__'], reads: ['__A__'] }, approved: { write: ['storage::local::cart:*'] }, buildId: 'b1', team: 'team-cart', mfeId: 'cart' })).toBe(true);
    expect(errors(cx)).toEqual([]);
    // Invalid input is still rejected with a reason, never treated as a repeat.
    expect(page().registerManifest({ mfe: 'cart' })).toBe(false);
    expect(errors(cx).join('\n')).toMatch(/no ownerTeam/);
  });

  it('fix-0001:order fix-0002:fallback a skewed manifest twice logs one skew event; a canary twice keeps one entry; dev still accepts a new manifest', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const skewed = { mfe: 'old', ownerTeam: 'team-old', buildId: 'o1', schemaVersion: '2.0.0' };
    page().registerManifest(skewed);
    page().registerManifest(skewed);
    expect(cx.snapshot().trail.filter((e: any) => e.op === 'manifest_schema_skew')).toHaveLength(1);
    expect(errors(cx).filter((e) => e.includes('manifest_schema_skew'))).toHaveLength(1);
    // Canary: a second build seen on the page, registered twice.
    page().registerManifest(cart());
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b2', sv: 1 });
    expect(page().registerManifest(cart({ buildId: 'b2' }))).toBe(true);
    expect(page().registerManifest(cart({ buildId: 'b2' }))).toBe(true);
    expect(cx.snapshot().mfes.cart.buildId).toBe('b1');
    expect(errors(cx).filter((e) => !e.includes('manifest_schema_skew'))).toEqual([]);
    cx.reset();
    // dev: a changed manifest still replaces the current one (hot reload); the same one changes nothing.
    const dx: any = boot({ env: 'dev', enabled: true, console: false })!;
    page().registerManifest(cart());
    expect(page().registerManifest(cart())).toBe(true);
    expect(page().registerManifest(cart({ ownerTeam: 'team-cart-2' }))).toBe(true);
    expect(dx.snapshot().mfes.cart.ownerTeam).toBe('team-cart-2');
  });

  it('fix-0001:integration a manifest queued before boot and registered again after boot (build plugin plus runtime plugin) is one registration', () => {
    (window as any).__CROSSHAIRS__ = [['registerManifest', cart({ watchGlobals: ['__CART_COUNT__'] })]];
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    expect(page().registerManifest(cart({ watchGlobals: ['__CART_COUNT__'] }))).toBe(true);
    expect(errors(cx)).toEqual([]);
    expect(cx.snapshot().mfes.cart.ownerTeam).toBe('team-cart');
  });
});

describe('fix-0001 audit follow-ups', () => {
  it('fix-0001:fallback a repeat whose team the build stamp now disagrees with is still refused and logged', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    expect(page().registerManifest(cart())).toBe(true);
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-other', buildId: 'b1', sv: 1 });
    expect(page().registerManifest(cart())).toBe(false);
    expect(errors(cx).join('\n')).toMatch(/does not match the build stamp/);
  });

  it('fix-0001:input validation warnings are logged once, not on every repeat', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const withJunk = cart({ multiWriter: ['storage::local::cart:*', 5] });
    page().registerManifest(withJunk);
    expect(page().registerManifest(withJunk)).toBe(true);
    expect(errors(cx).filter((e) => e.includes('invalid multiWriter'))).toHaveLength(1);
  });

  it('fix-0001:order a stale entry for a build not seen on the page is not a repeat', () => {
    // Remote manifests come from the remote's own bundle, not from boot(): build b2 runs and registers itself.
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerStamp({ mfe: 'cart', ownerTeam: cart().ownerTeam, buildId: 'b2', sv: 1, pv: '0.5.0' }, true);
    expect(page().registerManifest(cart({ buildId: 'b2' }))).toBe(true);
    expect(page().registerManifest(cart())).toBe(false);
    expect(errors(cx).join('\n')).toMatch(/has not been seen on this page/);
  });

  it('fix-0001:order in dev a skewed manifest twice logs one skew event, and a repeat picks up globals missed while off', () => {
    const cx: any = boot({ env: 'dev', enabled: true, console: false })!;
    const skewed = { mfe: 'old', ownerTeam: 'team-old', buildId: 'o1', schemaVersion: '2.0.0' };
    page().registerManifest(skewed);
    page().registerManifest(skewed);
    expect(cx.snapshot().trail.filter((e: any) => e.op === 'manifest_schema_skew')).toHaveLength(1);
    cx.setEnabled(false);
    page().registerManifest(cart({ watchGlobals: ['__CART_REWATCH__'] }));
    cx.setEnabled(true);
    expect(Object.getOwnPropertyDescriptor(window, '__CART_REWATCH__')).toBeUndefined();
    expect(page().registerManifest(cart({ watchGlobals: ['__CART_REWATCH__'] }))).toBe(true);
    expect(typeof Object.getOwnPropertyDescriptor(window, '__CART_REWATCH__')?.set).toBe('function');
  });
});
