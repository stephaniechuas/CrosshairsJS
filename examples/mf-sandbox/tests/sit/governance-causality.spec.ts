import { test, expect, snapshot, incident, violations, gotoRoute, crosshairsAfterEach, CANARIES } from '../support/crosshairs';

// These specs assert before/after values: opt the SIT tab in to previews (default is keys and types only).
test.use({ previews: true });

test.afterEach(crosshairsAfterEach);

test.describe('governance cards', () => {
  test('feat-0202:happy zombie write: an uncancelled timer fires after unmount (page.clock.fastForward)', async ({ page }) => {
    await page.clock.install();
    await gotoRoute(page, 'react');
    const mountedEpoch = (await snapshot(page)).mfes['remote-react'].activeEpoch;
    await gotoRoute(page, 'home'); // route unmount ends the epoch
    await expect.poll(async () => (await snapshot(page)).mfes['remote-react'].activeEpoch).toBeNull();
    await page.clock.fastForward(6_000);
    await expect.poll(async () => violations(await snapshot(page), 'zombie-write').length).toBeGreaterThan(0);
    const z = violations(await snapshot(page), 'zombie-write')[0];
    expect(z).toMatchObject({ card: 'yellow', resource: 'storage::local::rr:lastSeen', mfe: 'remote-react', ownerTeam: 'team-cart', epoch: mountedEpoch, activeEpoch: null });
    expect(z.callingComponent).toBe('Cart');
    // Stage 1: past T_grace (250 ms) a continuation of an unmounted epoch keeps its owner but is 'recovered'.
    expect(z.attributionConfidence).toBe('recovered');
  });

  test('feat-0201:happy cross-MFE clobber, CSS collision and selector bleed, cyclic CustomEvent chain', async ({ page }) => {
    await gotoRoute(page, 'both');
    await page.getByTestId('rr-save-prefs').click();
    await page.getByTestId('rr-ping').click();
    const s = await snapshot(page);
    const clob = violations(s, 'cross-mfe-clobber')[0];
    expect(clob).toMatchObject({ resource: 'storage::local::shared:prefs', mfe: 'remote-react', previousWriter: 'remote-angular', subKey: 'currency', attributionConfidence: 'exact' });
    expect(clob.offendingSymbol).toMatch(/^remote-react::src\/Cart\.tsx#Cart\.savePrefsUsd$/);
    expect(clob.callingComponent).toBe('Cart');
    expect(clob.before).toContain('S$');
    expect(violations(s, 'css-var-collision').some((v) => v.resource === 'css-var::--brand-color')).toBe(true);
    expect(violations(s, 'css-selector-bleed').some((v) => v.mfe === 'remote-angular' && v.selector === 'button')).toBe(true);
    const ev = s.trail.filter((e) => e.kind === 'event');
    expect(Math.max(...ev.map((e) => e.causalDepth ?? 0))).toBeGreaterThan(1);
    expect(violations(s, 'event-cycle').length).toBeGreaterThan(0);
  });

  test('feat-0201:happy feat-0007:happy Red card: secrets written into shared Web Storage and window are carded without their values', async ({ page }) => {
    await gotoRoute(page, 'react');
    await page.getByTestId('rr-login').click();
    const s = await snapshot(page);
    const red = s.redCards.filter((r) => r.rule === 'secret-write').map((r) => r.resource).sort();
    expect(red).toEqual(['storage::local::authToken', 'storage::session::session_id', 'win::__AUTH_TOKEN__']);
    const text = JSON.stringify(s);
    for (const c of CANARIES) expect(text).not.toContain(c);
  });
});

test.describe('P0-3 causal vs correlated discrimination', () => {
  test('feat-0101:happy confirmed: victim consumes the clobbered value and throws (pageerror escalates to a Red record)', async ({ page, pageErrors }) => {
    await gotoRoute(page, 'both');
    await page.getByTestId('rr-save-prefs').click(); // Yellow: remote-react clobbers remote-angular's currency object
    await page.getByTestId('ra-pay').click();          // remote-angular reads it in a timer outside the zone and throws
    await expect.poll(() => pageErrors.length).toBeGreaterThan(0);
    expect(pageErrors[0].message).toMatch(/toUpperCase/);
    const inc = (await incident(page))!;
    expect(inc).toMatchObject({ causalityStatus: 'confirmed', card: 'red', enforceable: true });
    expect(inc.causalRecord).toMatchObject({
      resource: 'storage::local::shared:prefs', relation: 'consumed',
      writer: { mfe: 'remote-react', ownerTeam: 'team-cart', rule: 'cross-mfe-clobber' },
      victim: { mfe: 'remote-angular', journey: 'CheckoutComponent' },
    });
    const s = await snapshot(page);
    // every uncaught exception preceded by a Yellow card has a Red record
    expect(s.redCards.filter((r) => r.rule === 'causal-chain')).toHaveLength(pageErrors.length);
    expect(s.cards.red).toBeGreaterThanOrEqual(1);
  });

  test('feat-0101:integration feat-0018:integration confirmed through Angular ErrorHandler too (in-zone failure, no pageerror)', async ({ page, pageErrors }) => {
    await gotoRoute(page, 'both');
    await page.getByTestId('rr-save-prefs').click();
    await page.getByTestId('ra-pay-zone').click();
    await expect.poll(async () => (await incident(page))?.causalityStatus).toBe('confirmed');
    expect((await incident(page))!.error.source).toBe('angular.ErrorHandler');
    expect(pageErrors).toEqual([]);
  });

  test('feat-0101:fallback correlated: an unrelated error after a Yellow mutation is never promoted to confirmed', async ({ page, pageErrors }) => {
    await gotoRoute(page, 'both');
    await page.getByTestId('rr-save-prefs').click();        // Yellow exists
    await page.getByTestId('host-unrelated-crash').click(); // host throws without reading shared:prefs
    await expect.poll(() => pageErrors.length).toBe(1);
    const inc = (await incident(page))!;
    expect(inc).toMatchObject({ causalityStatus: 'correlated', enforceable: false });
    expect(inc.causalRecord?.relation).toBe('temporal');
    const s = await snapshot(page);
    expect(s.cards.red).toBe(0);
    expect(s.redCards.filter((r) => r.rule === 'causal-chain')).toHaveLength(1); // Red record, correlated, not enforceable
    expect(s.redCards[0]).toMatchObject({ causalityStatus: 'correlated', enforceable: false });
  });
});
