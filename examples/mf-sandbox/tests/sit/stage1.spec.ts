import { test, expect, snapshot, gotoRoute, crosshairsAfterEach, violations, CANARIES } from '../support/crosshairs';

test.afterEach(crosshairsAfterEach);

/** Stage 1 (tech design + proof matrix) in Chromium against the real Module Federation sandbox. */
test.describe('Stage 1: four incident classes, host policy and artifact export', () => {
  test('feat-0013:happy feat-0203:happy host symbol, 512 ring, hook timing and host policy are reported in health', async ({ page }) => {
    await gotoRoute(page, 'both');
    const s = await snapshot(page);
    expect(await page.evaluate(() => (window as any)[Symbol.for('crosshairs.host.v1')] === (window as any).__CROSSHAIRS__)).toBe(true);
    expect(s.health.latest.bootStatus).toMatchObject({ hookTiming: 'pre-host', enabled: true });
    expect(s.health.latest.stage1).toMatchObject({ ringCapacity: 512, hostPolicy: { configured: true, policyVersion: 'sandbox-2026.12.21' }, manifestSchemaSkew: [] });
  });

  test('feat-0402:happy SIT stores keys and types only by default: no raw values in the snapshot a flush sends (D3)', async ({ page }) => {
    await gotoRoute(page, 'both');
    const s = await snapshot(page);
    expect(s.health.latest.stage1).toMatchObject({ payloadPolicy: 'keys-and-types-only', payloadPolicySource: 'default' });
    const values = s.trail.filter((e) => e.kind === 'storage' && e.op === 'write' && e.after != null).map((e) => e.after!);
    expect(values.length).toBeGreaterThan(0);
    const native = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)!).filter((v) => v.length > 3));
    for (const v of native) expect(values).not.toContain(v);
  });

  test('feat-0203:happy approved globals stay clean; an unapproved remote write is Yellow with host-default governance', async ({ page }) => {
    await gotoRoute(page, 'both');
    await page.getByTestId('wl-win-own').click();
    await page.getByTestId('wl-win-yellow').click();
    const s = await snapshot(page);
    const w = violations(s, 'undeclared-write').filter((v) => v.resource.startsWith('win::'));
    expect(w.find((v) => v.resource === 'win::__WISHLIST_COUNT__')).toBeUndefined();
    expect(w.find((v) => v.resource === 'win::__CART_COUNT__' && v.mfe === 'remote-wishlist')).toMatchObject({ card: 'yellow', approvalState: 'host-default', policyVersion: 'sandbox-2026.12.21' });
  });

  test('feat-0202:happy class 1: a listener and an interval left behind after unmount are retained-handle findings', async ({ page }) => {
    await gotoRoute(page, 'wishlist');
    await page.getByTestId('wl-s1-leak').click();
    await gotoRoute(page, 'home');
    await expect.poll(async () => violations(await snapshot(page), 'retained-handle').length, { timeout: 5000 }).toBeGreaterThanOrEqual(2);
    const r = violations(await snapshot(page), 'retained-handle');
    expect(r.map((v) => v.resource).sort()).toEqual(expect.arrayContaining(['listener::window::resize', 'interval::remote-wishlist::setInterval']));
    expect(r.every((v) => v.mfe === 'remote-wishlist' && v.attributionConfidence === 'recovered')).toBe(true);
  });

  test('feat-0202:happy class 3: a module store that keeps state into the next route is a singleton bleed; reset is checked on unmount', async ({ page }) => {
    await gotoRoute(page, 'wishlist');
    await page.getByTestId('wl-s1-filter').click();
    await gotoRoute(page, 'react');
    await expect.poll(async () => violations(await snapshot(page), 'esm-singleton-bleed').length, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
    expect(violations(await snapshot(page), 'esm-singleton-bleed')[0]).toMatchObject({ resource: 'esm::remote-wishlist::filters', subKey: 'query', mfe: 'remote-wishlist' });
    await expect.poll(async () => violations(await snapshot(page), 'esm-singleton-not-reset').length, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
  });

  test('feat-0202:happy class 4: a popover on document.body outside the portal roots, over the z-index budget', async ({ page }) => {
    await gotoRoute(page, 'wishlist');
    await page.getByTestId('wl-s1-portal').click();
    const s = await snapshot(page);
    expect(violations(s, 'layout-portal-escape')[0]).toMatchObject({ mfe: 'remote-wishlist', resource: 'layout::body::div.wl-popover' });
    expect(violations(s, 'layout-zindex-budget')[0]).toMatchObject({ mfe: 'remote-wishlist' });
  });

  test('feat-0501:happy feat-0011:happy exportArtifacts: one envelope per class, deterministic, redacted, fingerprints stable across a reload', async ({ page }) => {
    const run = async () => {
      await gotoRoute(page, 'both');
      await page.getByTestId('wl-win-yellow').click();
      await page.getByTestId('wl-s1-portal').click();
      await page.getByTestId('wl-s1-filter').click();
      await page.getByTestId('wl-s1-leak').click();
      await gotoRoute(page, 'home');
      await expect.poll(async () => violations(await snapshot(page), 'retained-handle').length, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
      return page.evaluate(() => (window as any).__CROSSHAIRS__.exportArtifacts({ mfeId: 'remote-wishlist', limit: 512 }));
    };
    const a = await run();
    const instanceA = (await snapshot(page)).envelope.instance.instanceId;
    const classes = new Set(a.artifacts.map((x: any) => x.incidentClass));
    expect([...classes].sort()).toEqual(['esm-singleton-bleed', 'layout-interference', 'shared-global-pollution', 'unbounded-retention']);
    const text = JSON.stringify(a);
    for (const c of CANARIES) expect(text).not.toContain(c);
    expect(a.artifacts.every((x: any) => x.redaction.payloadPolicy === 'keys-and-types-only')).toBe(true);
    await page.reload();
    const b = await run();
    expect((await snapshot(page)).envelope.instance.instanceId).not.toBe(instanceA); // a new collector instance, same tab session
    const fp = (r: any) => r.artifacts.map((x: any) => `${x.violatedContract.ruleId}|${x.sink.target}|${x.fingerprint}`).sort();
    expect(fp(b)).toEqual(fp(a));
  });
});
