import { test as base, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCrosshairsInvariants, serializeArtifact, type Snapshot, type Incident } from '@crosshairsjs/runtime';

const here = dirname(fileURLToPath(import.meta.url));
export const ARTIFACT_DIR = join(here, '..', '..', '.crosshairs');

/** Raw values planted by the remotes and the frame; none may appear in any artifact. */
export const CANARIES = [
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnktdXNlciJ9.Q0FOQVJZLXNpZ25hdHVyZQ',
  'eyJzdWIiOiJjYW5hcnktdXNlciJ9',
  'CANARY-auth-5c1e9b',
  'CANARY-sess-0d4f22',
  'CANARY-frame-77aa1c',
];

export async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => (window as any).__CROSSHAIRS__.snapshot());
}
export async function incident(page: Page): Promise<Incident | null> {
  return page.evaluate(() => (window as any).__CROSSHAIRS__.incidentArtifact());
}
export const violations = (s: Snapshot, rule: string) =>
  Object.values(s.governanceViolationsByResource).flat().filter((v) => v.rule === rule);

type Fixtures = { pageErrors: Error[]; activate: boolean; previews: boolean };

/**
 * - Activates Crosshairs in SIT via window.__CROSSHAIRS_PLAYWRIGHT__ (unless a test opts out).
 * - Collects page.on('pageerror').
 * - test.afterEach: runs assertCrosshairsInvariants against window.__CROSSHAIRS__.snapshot(), writes the
 *   Playwright-mode artifacts (.crosshairs/latest.json, incident-latest.json) and attaches the incident
 *   with testInfo.attach() on any test failure or invariant violation.
 */
export const test = base.extend<Fixtures>({
  activate: [true, { option: true }],
  // SIT stores keys and types only by default (ADR-0001 D3). Specs that assert before/after values opt the tab in.
  previews: [false, { option: true }],
  // auto: every test gets the activation flag and the pageerror collector, used or not.
  pageErrors: [async ({ page, activate, previews }, use) => {
    const errors: Error[] = [];
    page.on('pageerror', (e) => errors.push(e));
    if (activate) await page.addInitScript(() => { (window as any).__CROSSHAIRS_PLAYWRIGHT__ = true; });
    if (previews) await page.addInitScript(() => { try { sessionStorage.setItem('crosshairs:previews', '1'); } catch { /* opaque origin */ } });
    await use(errors);
  }, { auto: true }],
});

/** Registered by every SIT spec as `test.afterEach(crosshairsAfterEach)`. */
export async function crosshairsAfterEach({ page, activate }: { page: Page; activate: boolean }, testInfo: import('@playwright/test').TestInfo) {
  if (!activate) return;
  const active = await page.evaluate(() => !!(window as any).__CROSSHAIRS__).catch(() => false);
  if (!active) return;
  const snap = await snapshot(page);
  const inc = await incident(page);
  // A test that provokes a health condition on purpose says so with an annotation, e.g.
  // test.info().annotations.push({ type: 'crosshairs-tolerate', description: 'degraded' }). A killed session is degraded by design.
  const tol = testInfo.annotations.filter((a) => a.type === 'crosshairs-tolerate').map((a) => a.description);
  const tolerate = { droppedEvents: tol.includes('droppedEvents'), budgetExceeded: tol.includes('budgetExceeded'), degraded: tol.includes('degraded') || snap.health?.latest?.bootStatus.status === 'killed' };
  const result = checkCrosshairsInvariants(snap, { secrets: CANARIES, incident: inc, tolerate });
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  const latestText = serializeArtifact(snap);
  writeFileSync(join(ARTIFACT_DIR, 'latest.json'), latestText);
  if (inc) writeFileSync(join(ARTIFACT_DIR, 'incident-latest.json'), serializeArtifact(inc));
  await testInfo.attach('latest.json', { body: latestText, contentType: 'application/json' });
  const failed = testInfo.status !== testInfo.expectedStatus || !result.ok;
  if (failed && inc) await testInfo.attach('incident-latest.json', { body: serializeArtifact(inc), contentType: 'application/json' });
  expect(result.failures, 'assertCrosshairsInvariants').toEqual([]);
}

export { expect };

export async function gotoRoute(page: Page, route: 'home' | 'react' | 'angular' | 'wishlist' | 'both' | 'legacy') {
  if (page.url() === 'about:blank') await page.goto('/');
  await page.evaluate((r) => { location.hash = `#/${r}`; }, route);
  if (route === 'react' || route === 'both') await expect(page.getByTestId('rr-cart')).toBeVisible();
  if (route === 'angular' || route === 'both') await expect(page.getByTestId('ra-checkout')).toBeVisible();
  if (route === 'wishlist' || route === 'both') await expect(page.getByTestId('wl-card')).toBeVisible();
  if (route === 'legacy') await expect(page.getByTestId('lg-banner')).toBeVisible();
}
