// @vitest-environment jsdom
// feat-0403: onBeforeLogout, the one lifecycle hook a plugin can hang off. Core still ends the session after it.
import { describe, it, expect, afterEach } from 'vitest';
import { boot, getCrosshairs, type FnMeta } from '../src/index.js';

const page = () => (window as any).__CROSSHAIRS__;
const meta: FnMeta = { mfe: 'checkout', file: 'src/reset.ts', line: 3, symbol: 'reset', ownerTeam: 'team-checkout', buildId: 'b1', sv: 1, pv: '0.5.0' };
const manifests = [{ mfe: 'cart', ownerTeam: 'team-cart', approved: { write: ['storage::local::cart:*'] } }];
afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* gone */ }
  localStorage.clear(); sessionStorage.clear();
  try { delete (window as any).__CROSSHAIRS__; } catch { /* non-configurable */ }
});

describe('feat-0403 onBeforeLogout', () => {
  it('feat-0403:happy a hook reads the old session, findings included, after the drain and before it ends', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest(manifests[0]); // the remote registers its own manifest
    cx.wrapFn(() => localStorage.setItem('cart:items', '[1]'), meta)();
    const old = cx.envelope().sessionId;
    const seen: any[] = [];
    expect(page().onBeforeLogout(() => { const s = page().snapshot(); seen.push({ sid: s.envelope.sessionId, cards: s.cards, logout: s.trail.some((e: any) => e.op === 'logout') }); })).toBe(true);
    const r = await cx.logout({ maxWaitMs: 0 });
    expect(seen).toEqual([{ sid: old, cards: expect.objectContaining({ yellow: 1 }), logout: true }]);
    expect(r.sessionId).not.toBe(old);
    expect(cx.snapshot().cards.yellow).toBe(0); // core still ended the session
  });

  it('feat-0403:input a hook that throws is ignored and logout still rotates; a non-function or a ninth hook is refused', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    expect(cx.onBeforeLogout(() => { throw new Error('plugin bug'); })).toBe(true);
    expect(cx.onBeforeLogout('nope')).toBe(false);
    for (let n = 2; n <= 8; n++) expect(cx.onBeforeLogout(() => undefined)).toBe(true);
    expect(cx.onBeforeLogout(() => undefined)).toBe(false);
    const old = cx.envelope().sessionId;
    expect((await cx.logout({ maxWaitMs: 0 })).sessionId).not.toBe(old);
  });

  it('feat-0403:input a hook that calls logout() again does not run the hooks a second time', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    let calls = 0;
    cx.onBeforeLogout(() => { calls++; void cx.logout({ maxWaitMs: 0 }); });
    await cx.logout({ maxWaitMs: 0 });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toBe(1);
  });

  it('feat-0403:order queued before boot it is registered at boot, and it fires on every logout', async () => {
    let calls = 0;
    (window as any).__CROSSHAIRS__ = [['onBeforeLogout', () => { calls++; }]];
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    await cx.logout({ maxWaitMs: 0 });
    await cx.logout({ maxWaitMs: 0 });
    expect(calls).toBe(2);
  });
});
