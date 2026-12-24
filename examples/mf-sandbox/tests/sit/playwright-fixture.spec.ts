import { test, expect } from '@crosshairsjs/playwright';

// The @crosshairsjs/playwright fixture against the real SIT build: no support file, no afterEach.
const envelope = (page: import('@playwright/test').Page) => page.evaluate(() => (window as any).__CROSSHAIRS__.envelope());

test.describe('tagging', () => {
  // The sandbox plants findings on purpose; these tests prove tagging, so the gate only reports.
  test.use({ crosshairs: { gate: 'report' } });

  test('feat-0405:happy feat-0405:integration the first session in a SIT build is on and tagged with run, scenario and attempt', async ({ page, crosshairsTags }) => {
    await page.goto('/');
    expect(await envelope(page)).toMatchObject({ correlation: { runId: crosshairsTags.runId, scenarioId: crosshairsTags.scenarioId, attempt: '0', project: 'sit' } });
  });

  test('feat-0405:order a reload and a second page are tagged too', async ({ page, context, crosshairsTags }) => {
    await page.goto('/');
    await page.reload();
    expect((await envelope(page)).correlation.scenarioId).toBe(crosshairsTags.scenarioId);
    const popup = await context.newPage();
    await popup.goto('/');
    expect((await envelope(popup)).correlation.scenarioId).toBe(crosshairsTags.scenarioId);
  });

  test('feat-0405:input a crosshairs-scenario annotation names the scenario', { annotation: { type: 'crosshairs-scenario', description: 'sandbox-home' } }, async ({ page, crosshairsTags }) => {
    await page.goto('/');
    expect(crosshairsTags.scenarioId).toBe('sandbox-home');
    expect((await envelope(page)).correlation.scenarioId).toBe('sandbox-home');
  });
});

test.describe('journey from scenario', () => {
  test.use({ crosshairs: { gate: 'report', journeyFromScenario: true } });
  test('feat-0409:happy the session journey is the scenario id', async ({ page, crosshairsTags }) => {
    await page.goto('/');
    expect((await envelope(page)).journeyId).toBe(crosshairsTags.scenarioId);
  });
});

test.describe('gate in report mode', () => {
  test.use({ crosshairs: { gate: 'report' } });
  test('feat-0407:integration a planted Yellow card is reported and the test still passes', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => { location.hash = '#/both'; });
    await expect(page.getByTestId('wl-card')).toBeVisible();
    await page.getByTestId('wl-ls-yellow').click();
    await expect.poll(() => page.evaluate(() => (window as any).__CROSSHAIRS__.snapshot().trail.some((e: any) => e.resource === 'storage::local::rr:cart' && e.op === 'write'))).toBe(true);
  });
});

test.describe('gate', () => {
  test('feat-0406:integration feat-0503:integration a planted Yellow card fails the test at teardown and attaches the snapshot', async ({ page }) => {
    test.fail(true, 'the gate fails this test on purpose: Wishlist overrides a value the Cart team set');
    await page.goto('/');
    await page.evaluate(() => { location.hash = '#/both'; });
    await expect(page.getByTestId('wl-card')).toBeVisible();
    await page.getByTestId('wl-ls-yellow').click();
    await expect.poll(() => page.evaluate(() => (window as any).__CROSSHAIRS__.snapshot().trail.some((e: any) => e.resource === 'storage::local::rr:cart' && e.op === 'write'))).toBe(true);
  });
});
