import { test, expect, crosshairsTeardown, resolveOptions } from '@crosshairsjs/playwright';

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
  // The fixture itself only reports here; the test runs the fixture's own teardown on the real page to see it fail.
  test.use({ crosshairs: { gate: 'report' } });
  test('feat-0406:integration feat-0503:integration on a planted Yellow card the gate fails a passing test and attaches the snapshot', async ({ page, crosshairsTags }) => {
    await page.goto('/');
    await page.evaluate(() => { location.hash = '#/both'; });
    await expect(page.getByTestId('wl-card')).toBeVisible();
    await page.getByTestId('wl-ls-yellow').click();
    await expect.poll(() => page.evaluate(() => (window as any).__CROSSHAIRS__.snapshot().trail.some((e: any) => e.resource === 'storage::local::rr:cart' && e.op === 'write'))).toBe(true);
    const attached: string[] = [];
    const info = { status: 'passed', expectedStatus: 'passed', annotations: [] as Array<{ type: string; description?: string }>, attach: async (name: string) => { attached.push(name); } };
    await expect(crosshairsTeardown([page], 0, crosshairsTags, resolveOptions({}), info)).rejects.toThrow(/YELLOW undeclared-write on storage::local::rr:cart by remote-wishlist/);
    expect(attached).toContain('crosshairs-snapshot.json');
  });

  test('feat-0403:integration feat-0406:happy a finding from before the host logs out is handed over and still fails the gate', async ({ page, crosshairsTags }) => {
    await page.goto('/');
    await page.evaluate(() => { location.hash = '#/both'; });
    await expect(page.getByTestId('wl-card')).toBeVisible();
    await page.getByTestId('wl-ls-yellow').click();
    await expect.poll(() => page.evaluate(() => (window as any).__CROSSHAIRS__.snapshot().cards.yellow)).toBeGreaterThan(0);
    await page.getByTestId('host-logout').click();
    await expect.poll(() => crosshairsTags.beforeLogout.length).toBe(1);
    const info = { status: 'passed', expectedStatus: 'passed', annotations: [] as Array<{ type: string; description?: string }>, attach: async () => undefined };
    await expect(crosshairsTeardown([page], 0, crosshairsTags, resolveOptions({}), info)).rejects.toThrow(/YELLOW undeclared-write on storage::local::rr:cart by remote-wishlist .*\(before logout 1\)/);
  });
});

test.describe('ignore file', () => {
  test.use({ crosshairs: { gate: 'report' } });
  test('feat-0410:integration in Chromium, crosshairs.ignoreFile allows the noted finding and the gate passes; without it the gate fails', async ({ page, crosshairsTags }, testInfo) => {
    const { writeFileSync } = await import('node:fs');
    await page.goto('/');
    await page.evaluate(() => { location.hash = '#/both'; });
    await expect(page.getByTestId('wl-card')).toBeVisible();
    await page.getByTestId('wl-ls-yellow').click();
    await expect.poll(() => page.evaluate(() => (window as any).__CROSSHAIRS__.snapshot().trail.some((e: any) => e.resource === 'storage::local::rr:cart' && e.op === 'write'))).toBe(true);
    const fp: string = await page.evaluate(() => { const all = Object.values((window as any).__CROSSHAIRS__.snapshot().governanceViolationsByResource as Record<string, any[]>).flat(); return all.find((v) => v.resource === 'storage::local::rr:cart' && v.rule === 'undeclared-write').fingerprint; });
    const file = testInfo.outputPath('crosshairs.ignore.json');
    writeFileSync(file, JSON.stringify({ ignoreVersion: 1, scope: 'remote-wishlist', entries: [{ fingerprint: fp, level: 'yellow', reason: 'planted by the sandbox' }] }));
    const info = () => ({ status: 'passed', expectedStatus: 'passed', annotations: [] as Array<{ type: string; description?: string }>, attach: async () => undefined });
    const opts = { mfe: 'remote-wishlist', tolerate: { degraded: true, droppedEvents: true, budgetExceeded: true } };
    await expect(crosshairsTeardown([page], 0, crosshairsTags, resolveOptions(opts), info())).rejects.toThrow(/YELLOW undeclared-write on storage::local::rr:cart/);
    const r = await crosshairsTeardown([page], 0, crosshairsTags, resolveOptions({ ...opts, gate: 'report', ignoreFile: file }), info());
    expect(r.failures.filter((f) => f.includes(fp))).toEqual([]);
    expect([r.pagesRead, r.failures.join('\n')]).toEqual([1, expect.not.stringContaining('ignoreFile')]);
  });
});
