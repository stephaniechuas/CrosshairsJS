import { test, expect, snapshot, gotoRoute, crosshairsAfterEach } from '../support/crosshairs';

test.afterEach(crosshairsAfterEach);

test.describe('P0-1 pre-mount initialization & prototype reinstatement', () => {
  test('feat-0001:order boots at host shell bootstrap before any remote or Zone.js', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('route')).toBeVisible();
    expect(await page.evaluate(() => typeof (window as any).Zone)).toBe('undefined');
    const s0 = await snapshot(page);
    expect(s0.bootPhase).toBe('pre-mount');
    expect(s0.trail[0]).toMatchObject({ seq: 1, kind: 'lifecycle', op: 'boot' });
    expect(s0.trail.some((e) => e.kind === 'remote')).toBe(false);
    await gotoRoute(page, 'both');
    const s = await snapshot(page);
    const firstRemote = s.trail.find((e) => e.kind === 'remote')!;
    expect(firstRemote.seq).toBeGreaterThan(1);
    expect(s.zoneDetectedAtSeq).toBeGreaterThan(1);
    expect(Object.keys(s.mfes).sort()).toEqual(['host', 'remote-angular', 'remote-react', 'remote-wishlist']);
  });

  test('feat-0001:order double init is idempotent: same collector, no double wrapping, one record per write', async ({ page }) => {
    await gotoRoute(page, 'react');
    const r = await page.evaluate(() => {
      const w = window as any;
      const before = { cx: w.__CROSSHAIRS__, setItem: Storage.prototype.setItem, setTimeout: window.setTimeout };
      const again = w.__CROSSHAIRS_BOOT__({ env: 'sit', activate: true });
      localStorage.setItem('rr:idem', '1');
      const n = w.__CROSSHAIRS__.snapshot().trail.filter((e: any) => e.resource === 'storage::local::rr:idem').length;
      return { same: again === before.cx, setItem: Storage.prototype.setItem === before.setItem, timer: window.setTimeout === before.setTimeout, n };
    });
    expect(r).toEqual({ same: true, setItem: true, timer: true, n: 1 });
  });

  test('feat-0003:integration Zone.js patches on top; Crosshairs chains under it, zone propagation intact, no periodic clobbering', async ({ page }) => {
    await page.clock.install();
    await gotoRoute(page, 'angular');
    const before = await page.evaluate(() => {
      const w = window as any;
      w.__zoneSetTimeout = window.setTimeout;
      w.__zoneThen = Promise.prototype.then;
      return { delegate: typeof w.setTimeout.__zone_symbol__OriginalDelegate === 'function' };
    });
    expect(before.delegate).toBe(true);
    await page.clock.fastForward(120_000); // two minutes of timers: nothing may re-patch globals
    // page.clock.install() keeps time flowing, so the probe timer fires on its own.
    const after = await page.evaluate(async () => {
      const w = window as any;
      const probe = await new Promise<string>((resolve) => {
        w.Zone.current.fork({ name: 'probe' }).run(() => window.setTimeout(() => resolve(w.Zone.current.name), 0));
      });
      return { sameTimer: window.setTimeout === w.__zoneSetTimeout, sameThen: Promise.prototype.then === w.__zoneThen, probe };
    });
    expect(after).toMatchObject({ sameTimer: true, sameThen: true, probe: 'probe' });
    const s = await snapshot(page);
    expect(s.hooks.find((h) => h.target === 'setTimeout')?.state).toBe('zone-chained');
    expect(s.trail.filter((e) => e.op === 'hook-rechained' && /setTimeout|Promise/.test(e.note ?? ''))).toEqual([]);
  });

  test('feat-0003:happy an MFE overriding Storage.prototype after init is re-chained at the next checkpoint', async ({ page }) => {
    await gotoRoute(page, 'react');
    await page.getByTestId('rr-polyfill').click();
    await gotoRoute(page, 'angular'); // unmount + remote get = checkpoints
    await page.evaluate(() => localStorage.setItem('host:after-polyfill', '1'));
    const s = await snapshot(page);
    expect(s.hooks.find((h) => h.target === 'Storage.setItem')?.state).toBe('rechained');
    expect(s.trail.filter((e) => e.resource === 'storage::local::host:after-polyfill')).toHaveLength(1);
    expect(await page.evaluate(() => (window as any).__POLYFILL_CALLS__)).toBeGreaterThanOrEqual(1);
  });
});
