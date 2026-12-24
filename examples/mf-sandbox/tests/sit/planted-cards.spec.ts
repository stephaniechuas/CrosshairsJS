import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, TestInfo } from '@playwright/test';
import { serializeArtifact, type Snapshot, type TrailEvent } from '@crosshairsjs/runtime';
import { test, expect, snapshot, incident, gotoRoute, crosshairsAfterEach } from '../support/crosshairs';

// These specs assert before/after values: opt the SIT tab in to previews (default is keys and types only).
test.use({ previews: true });

test.afterEach(crosshairsAfterEach);
const EVIDENCE = process.env.CROSSHAIRS_EVIDENCE_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-results', 'evidence');

/**
 * Live check with planted, harmless changes (no bug, no crash). On each shared surface the Wishlist remote:
 *  - changes its own declared data      -> recorded, no card
 *  - reads data the Cart team owns       -> Info card (undeclared-read)
 *  - overrides a value the Cart team set -> Yellow card
 * Nothing throws, so there is never an incident, a Red card or a causality verdict.
 */
type Step = { button: string; resource: string; op: string; expectCard: 'none' | 'info' | 'yellow'; rule?: string };

const lastEvent = (s: Snapshot, resource: string, op: string, after: number): TrailEvent | undefined =>
  [...s.trail].reverse().find((e) => e.resource === resource && e.op === op && e.seq > after);

async function runSteps(page: Page, steps: Step[], waitFor?: Record<string, string>) {
  const out: Array<Step & { event: TrailEvent }> = [];
  for (const step of steps) {
    const before = (await snapshot(page)).trail.at(-1)?.seq ?? 0;
    await page.getByTestId(step.button).click();
    if (waitFor?.[step.button]) await expect(page.getByTestId('wl-seen')).toHaveText(waitFor[step.button]);
    let ev: TrailEvent | undefined;
    await expect.poll(async () => (ev = lastEvent(await snapshot(page), step.resource, step.op, before)) !== undefined, { message: `${step.button} recorded ${step.op} on ${step.resource}` }).toBe(true);
    out.push({ ...step, event: ev! });
  }
  return out;
}

function checkCards(results: Array<Step & { event: TrailEvent }>) {
  for (const r of results) {
    expect(r.event.mfe, `${r.button} mfe`).toBe('remote-wishlist');
    expect(r.event.callingComponent, `${r.button} component`).toBe('Wishlist');
    if (r.expectCard === 'none') expect(r.event.card, `${r.button} card`).toBeUndefined();
    else expect({ card: r.event.card, rule: r.event.rule }, `${r.button} card`).toEqual({ card: r.expectCard, rule: r.rule });
  }
}

async function evidence(page: Page, testInfo: TestInfo, surface: string, results: Array<Step & { event: TrailEvent }>, pageErrors: Error[]) {
  const s = await snapshot(page);
  expect(pageErrors).toEqual([]);
  expect(await incident(page)).toBeNull();
  expect(s.cards.red).toBe(0);
  mkdirSync(EVIDENCE, { recursive: true });
  const shot = await page.screenshot({ fullPage: true });
  writeFileSync(join(EVIDENCE, `planted-${surface}.png`), shot);
  await testInfo.attach(`planted-${surface}.png`, { body: shot, contentType: 'image/png' });
  const violations = Object.fromEntries(results.filter((r) => r.expectCard !== 'none').map((r) => [r.button, s.governanceViolationsByResource[r.resource]?.find((v) => v.seq === r.event.seq) ?? null]));
  const summary = {
    surface,
    steps: results.map((r) => ({ button: r.button, expected: r.expectCard, resource: r.resource, op: r.event.op, card: r.event.card ?? null, rule: r.event.rule ?? null,
      mfe: r.event.mfe, callingComponent: r.event.callingComponent, attributionSource: r.event.attributionSource, attributionConfidence: r.event.attributionConfidence,
      offendingSymbol: r.event.offendingSymbol, before: r.event.before ?? null, after: r.event.after ?? null })),
    violations, cards: s.cards, incident: null, causalityStatus: 'none (no error, so no incident)', coverage: s.coverage,
  };
  writeFileSync(join(EVIDENCE, `planted-${surface}.json`), serializeArtifact(summary));
  writeFileSync(join(EVIDENCE, `latest-after-${surface}.json`), serializeArtifact(s));
  await testInfo.attach(`planted-${surface}.json`, { body: serializeArtifact(summary), contentType: 'application/json' });
  return summary;
}

test('feat-0201:happy localStorage: own change is clean, reading Cart is Info, overriding Cart is Yellow', async ({ page, pageErrors }, testInfo) => {
  await gotoRoute(page, 'both');
  await page.getByTestId('rr-add').click();
  const results = await runSteps(page, [
    { button: 'wl-add', resource: 'storage::local::wl:items', op: 'write', expectCard: 'none' },
    { button: 'wl-ls-info', resource: 'storage::local::rr:cart', op: 'read', expectCard: 'info', rule: 'undeclared-read' },
    { button: 'wl-ls-yellow', resource: 'storage::local::rr:cart', op: 'write', expectCard: 'yellow', rule: 'undeclared-write' },
  ]);
  checkCards(results);
  expect(results.map((r) => r.event.attributionConfidence)).toEqual(['exact', 'exact', 'exact']);
  expect(results[2].event.after).toBe('{"items":0}');
  expect(results[2].event.before).not.toBe('{"items":0}');
  await evidence(page, testInfo, 'localstorage', results, pageErrors);
});

test('feat-0201:happy CacheStorage: own cache is clean, reading Cart\'s cache is Info, replacing Cart\'s entry is Yellow', async ({ page, pageErrors }, testInfo) => {
  await gotoRoute(page, 'both');
  await page.getByTestId('rr-warm-cache').click();
  await expect.poll(async () => page.evaluate(async () => !!(await (await caches.open('rr-assets')).match('/api/catalog')))).toBe(true);
  const results = await runSteps(page, [
    { button: 'wl-cache-own', resource: 'cache::wl-images::/wl/hero.json', op: 'write', expectCard: 'none' },
    { button: 'wl-cache-info', resource: 'cache::rr-assets::/api/catalog', op: 'read', expectCard: 'info', rule: 'undeclared-read' },
    { button: 'wl-cache-yellow', resource: 'cache::rr-assets::/api/catalog', op: 'write', expectCard: 'yellow', rule: 'undeclared-write' },
  ], { 'wl-cache-own': 'wishlist cache saved', 'wl-cache-info': 'catalog {"items":3}', 'wl-cache-yellow': 'catalog replaced' });
  checkCards(results);
  // Cache calls run after `await caches.open()`, so the component is inherited from whoever opened the cache.
  expect(results.map((r) => r.event.attributionConfidence)).toEqual(['inherited', 'inherited', 'inherited']);
  await evidence(page, testInfo, 'cache', results, pageErrors);
});

test('feat-0201:happy window global: own global is clean, reading Cart\'s badge is Info, resetting it is Yellow', async ({ page, pageErrors }, testInfo) => {
  await gotoRoute(page, 'both');
  await page.getByTestId('rr-add').click();
  const results = await runSteps(page, [
    { button: 'wl-win-own', resource: 'win::__WISHLIST_COUNT__', op: 'write', expectCard: 'none' },
    { button: 'wl-win-info', resource: 'win::__CART_COUNT__', op: 'read', expectCard: 'info', rule: 'undeclared-read' },
    { button: 'wl-win-yellow', resource: 'win::__CART_COUNT__', op: 'write', expectCard: 'yellow', rule: 'undeclared-write' },
  ]);
  checkCards(results);
  expect(results.map((r) => r.event.attributionConfidence)).toEqual(['exact', 'exact', 'exact']);
  expect(results[2].event.after).toBe('0');
  expect(results[2].event.before).toBe(results[1].event.after);
  await evidence(page, testInfo, 'global', results, pageErrors);
});

test('feat-0201:happy CSS: own variable is clean, reading Cart\'s variable is Info, overriding Cart\'s variable and shared class is Yellow', async ({ page, pageErrors }, testInfo) => {
  await gotoRoute(page, 'both');
  const badge = page.getByTestId('rr-promo');
  const colorBefore = await badge.evaluate((el) => getComputedStyle(el).color);
  const results = await runSteps(page, [
    { button: 'wl-css-own', resource: 'css-var::--wl-accent', op: 'define', expectCard: 'none' },
    { button: 'wl-css-info', resource: 'css-var::--rr-accent', op: 'read', expectCard: 'info', rule: 'undeclared-read' },
    { button: 'wl-css-var-yellow', resource: 'css-var::--rr-accent', op: 'define', expectCard: 'yellow', rule: 'css-var-collision' },
    { button: 'wl-css-class-yellow', resource: 'css-class::.promo-badge::color', op: 'define', expectCard: 'yellow', rule: 'css-class-collision' },
  ]);
  checkCards(results);
  expect(results.map((r) => r.event.attributionConfidence)).toEqual(['exact', 'exact', 'exact', 'exact']);
  // The override is real: Cart's badge now shows Wishlist's colour, and Cart's accent changed.
  expect(await badge.evaluate((el) => getComputedStyle(el).color)).not.toBe(colorBefore);
  expect(results[2].event).toMatchObject({ before: '#fb7185', after: '#7c3aed' });
  const s = await snapshot(page);
  expect(s.governanceViolationsByResource['css-class::.promo-badge::color'][0].previousWriter).toBe('remote-react');
  expect(s.governanceViolationsByResource['css-var::--rr-accent'].find((v) => v.rule === 'css-var-collision')!.previousWriter).toBe('remote-react');
  // Crosshairs never records its own reads of style declarations.
  expect(s.trail.filter((e) => e.kind === 'css' && e.op === 'read').map((e) => e.mfe)).toEqual(['remote-wishlist']);
  await evidence(page, testInfo, 'css', results, pageErrors);
});
