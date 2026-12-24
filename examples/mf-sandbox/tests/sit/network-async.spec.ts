import { test, expect, snapshot, gotoRoute, crosshairsAfterEach } from '../support/crosshairs';

test.afterEach(crosshairsAfterEach);

test.describe('network jitter with page.route', () => {
  test('feat-0004:order delayed remoteEntry.js reorders remote loads; attribution and ordering stay consistent', async ({ page }) => {
    await page.route('**/localhost:4101/remoteEntry.js', async (route) => {
      await new Promise((r) => setTimeout(r, 1_500));
      await route.continue();
    });
    await gotoRoute(page, 'both');
    const s = await snapshot(page);
    const inits = s.trail.filter((e) => e.kind === 'remote' && e.op === 'init').map((e) => e.mfe);
    expect([...inits].sort()).toEqual(['remote-angular', 'remote-react', 'remote-wishlist']);
    expect(inits[inits.length - 1]).toBe('remote-react'); // the delayed MF1 container initializes last
    expect(s.trail.filter((e) => e.kind === 'remote' && e.op === 'get').map((e) => e.mfe).sort()).toEqual(['remote-angular', 'remote-react', 'remote-wishlist']);
    expect(s.trail.filter((e) => e.kind === 'remote').every((e) => /\/(remoteEntry\.js|mf-manifest\.json)$/.test(e.entryUrl ?? ''))).toBe(true);
  });

  test('feat-0010:integration,fallback MF1 and MF2 remotes normalize by manifest shape; 404 and unrecognized JSON resolve to none', async ({ page, pageErrors }) => {
    await gotoRoute(page, 'both');
    const s = await snapshot(page);
    const byMfe = Object.fromEntries(s.remotes.map((r) => [r.mfe, r]));
    expect(byMfe['remote-react']).toMatchObject({ manifestKind: 'none', ownerTeam: 'team-cart' }); // MF1: remoteEntry.js only
    expect(byMfe['remote-angular']).toMatchObject({ manifestKind: 'federation-json', exposes: [{ key: './mount', file: 'remoteEntry.js' }] });
    expect(byMfe['remote-wishlist']).toMatchObject({ manifestKind: 'federation-stats', ownerTeam: 'team-wishlist', exposes: [{ key: './mount' }] }); // MF2 mf-manifest.json
    for (const r of s.remotes) expect(r.buildIdSource).toBe('fn-meta'); // build-plugin stamp wins once remote code ran
    expect(pageErrors).toEqual([]);

    for (const [status, body] of [[404, 'gone'], [200, '{"hello":"world"}']] as const) {
      const p = await page.context().newPage();
      await p.addInitScript(() => { (window as any).__CROSSHAIRS_PLAYWRIGHT__ = true; });
      await p.route('**/remoteEntry.json', (r) => r.fulfill({ status, contentType: 'application/json', body }));
      const errs: Error[] = []; p.on('pageerror', (e) => errs.push(e));
      await gotoRoute(p, 'angular');
      const d = (await snapshot(p)).remotes.find((r) => r.mfe === 'remote-angular')!;
      expect(d.manifestKind).toBe('none');
      expect(d.entryUrl).toMatch(/\/remoteEntry\.js$/);
      expect(errs).toEqual([]);
      await p.close();
    }
  });

  test('feat-0010:fallback a missing MF2 manifest is recorded as a remote load error, not an uncaught exception', async ({ page, pageErrors }) => {
    await page.route('**/mf-manifest.json', (r) => r.fulfill({ status: 404, body: 'gone' }));
    await page.goto('/');
    await page.evaluate(() => { location.hash = '#/wishlist'; });
    await expect(page.getByTestId('slot-remote-wishlist')).toHaveAttribute('data-status', /^error/);
    const s = await snapshot(page);
    expect(s.trail.some((e) => e.kind === 'remote' && e.op === 'load-error' && e.mfe === 'remote-wishlist')).toBe(true);
    expect(pageErrors).toEqual([]);
  });

  test('feat-0004:fallback P0-5: uninstrumented native async/await crossing MFE boundaries reports unknown, never a guess', async ({ page }) => {
    await page.route('**/api/prefs', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"currency":"SGD"}' }));
    await gotoRoute(page, 'react');
    await page.getByTestId('rr-sync').click();
    await expect.poll(async () => (await snapshot(page)).trail.some((e) => e.resource === 'storage::local::rr:prefsSyncedAt')).toBe(true);
    const ev = (await snapshot(page)).trail.find((e) => e.resource === 'storage::local::rr:prefsSyncedAt')!;
    expect(ev).toMatchObject({ attributionConfidence: 'unknown', callingComponent: null, offendingSymbol: null, mfe: null, attributionSource: 'none' });
    expect((await snapshot(page)).coverage.asyncContext).toBe('partial');
  });

  test('feat-0004:happy async-parent inheritance through timers is reported as inherited', async ({ page }) => {
    await gotoRoute(page, 'react');
    await page.getByTestId('rr-warm-cache').click(); // caches.open(...).then(...) runs inside the click's fnMeta frame
    await expect(page.locator('body')).toHaveAttribute('data-cache-warm', '1');
    const put = (await snapshot(page)).trail.find((e) => e.resource === 'cache::rr-assets::/api/catalog')!;
    expect(put).toMatchObject({ mfe: 'remote-react', callingComponent: 'Cart', attributionSource: 'async-parent', attributionConfidence: 'inherited' });
  });
});
