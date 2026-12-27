import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';

/**
 * Stage 1 proof matrix, Experiment 1 (attribution accuracy, hook overhead, heap after route cycles, gzip delta)
 * in Chromium against the real sandbox. Writes docs/proof/stage1/metrics.json.
 * Run on purpose only: STAGE1_EXPERIMENTS=1 npx playwright test --project=tools tests/tools/stage1-experiments.spec.ts
 */
test.skip(!process.env.STAGE1_EXPERIMENTS, 'set STAGE1_EXPERIMENTS=1 to run the Stage 1 experiments');
test.setTimeout(300_000);

const here = dirname(fileURLToPath(import.meta.url));
const SANDBOX = join(here, '..', '..');
const OUT = join(SANDBOX, '..', '..', 'docs', 'proof', 'stage1');
const metrics: Record<string, unknown> = { generatedAt: new Date().toISOString(), browser: 'chromium' };

const snapshot = (page: Page) => page.evaluate(() => (window as any).__CROSSHAIRS__.snapshot());
async function go(page: Page, route: string, testid: string) {
  await page.evaluate((r) => { location.hash = `#/${r}`; }, route);
  await expect(page.getByTestId(testid)).toBeVisible();
}

test('feat-0004:happy Experiment 1a: attribution accuracy on planted writes with known owners', async ({ page }) => {
  await page.addInitScript(() => { (window as any).__CROSSHAIRS_PLAYWRIGHT__ = true; });
  await page.goto('/');
  await go(page, 'both', 'wl-card');
  // [button, resource, true owner]
  const cases: Array<[string, string, string]> = [
    ['rr-add', 'storage::local::rr:cart', 'remote-react'],
    ['rr-save-prefs', 'storage::local::shared:prefs', 'remote-react'],
    ['wl-add', 'storage::local::wl:items', 'remote-wishlist'],
    ['wl-ls-yellow', 'storage::local::rr:cart', 'remote-wishlist'],
    ['wl-win-own', 'win::__WISHLIST_COUNT__', 'remote-wishlist'],
    ['wl-win-yellow', 'win::__CART_COUNT__', 'remote-wishlist'],
    ['ra-reset-prefs', 'storage::local::shared:prefs', 'remote-angular'],
  ];
  const rows: Array<Record<string, unknown>> = [];
  for (const [button, resource, owner] of cases) {
    const before = (await snapshot(page)).seq;
    await page.getByTestId(button).click();
    const s = await snapshot(page);
    const ev = s.trail.filter((e: any) => e.seq > before && e.resource === resource && e.op === 'write').pop();
    rows.push({ button, resource, owner, attributed: ev?.mfe ?? null, confidence: ev?.attributionConfidence ?? null, correct: ev?.mfe === owner });
  }
  const correct = rows.filter((r) => r.correct).length;
  metrics.attribution = { provider: 'ast-esm build stamps + async-context propagation', cases: rows.length, correct, accuracy: correct / rows.length, rows,
    notCompared: 'proxy-seam and async-zone providers are not built (Proxy identity ban; Zone is the host app\'s, not ours). See ADR-0001 D16.' };
  expect(correct).toBe(rows.length);
});

test('feat-0013:happy Experiment 1b: hook overhead per Storage.setItem call, p50 and p99 over 30 batches of 10 000', async ({ browser }) => {
  const measure = async (active: boolean) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    if (active) await page.addInitScript(() => { (window as any).__CROSSHAIRS_PLAYWRIGHT__ = true; });
    await page.goto('/');
    await expect(page.getByTestId('route')).toBeVisible();
    const samples: number[] = await page.evaluate(() => {
      const out: number[] = [];
      for (let b = 0; b < 30; b++) {
        const t0 = performance.now();
        for (let i = 0; i < 10_000; i++) localStorage.setItem('host:bench', String(i));
        out.push(((performance.now() - t0) * 1000) / 10_000); // microseconds per call
      }
      return out;
    });
    const isActive = await page.evaluate(() => !!(window as any).__CROSSHAIRS__?.snapshot);
    await ctx.close();
    const sorted = [...samples].sort((a, b) => a - b);
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    return { active: isActive, p50us: +q(0.5).toFixed(3), p99us: +q(0.99).toFixed(3) };
  };
  const off = await measure(false);
  const on = await measure(true);
  expect(on.active).toBe(true); expect(off.active).toBe(false);
  metrics.overhead = { unit: 'microseconds per Storage.setItem call (10 000-call batches, host code, storm coalescing on)', native: off, crosshairs: on,
    addedP50us: +(on.p50us - off.p50us).toFixed(3), addedP99us: +(on.p99us - off.p99us).toFixed(3) };
});

test('feat-0013:happy Experiment 1c: heap after 50 route cycles through every remote, with and without Crosshairs (CDP, forced GC)', async ({ browser }) => {
  const cycle = async (active: boolean) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    if (active) await page.addInitScript(() => { (window as any).__CROSSHAIRS_PLAYWRIGHT__ = true; });
    await page.goto('/');
    await expect(page.getByTestId('route')).toBeVisible();
    const cdp = await context.newCDPSession(page);
    const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
    await go(page, 'both', 'wl-card'); await go(page, 'home', 'route');
    const start = await heap();
    for (let i = 0; i < 50; i++) { await go(page, 'both', 'wl-card'); await go(page, 'home', 'route'); }
    await page.waitForTimeout(400); // T_grace teardown checks
    const end = await heap();
    const sizes50 = active ? await page.evaluate(() => (window as any).__CROSSHAIRS__.__debug.storeSizes()) : null;
    // 50 more cycles: a bounded collector stops growing once its ring and ledgers are full.
    for (let i = 0; i < 50; i++) { await go(page, 'both', 'wl-card'); await go(page, 'home', 'route'); }
    await page.waitForTimeout(400);
    const end100 = await heap();
    const s = active ? await snapshot(page) : null;
    const sizes100 = active ? await page.evaluate(() => (window as any).__CROSSHAIRS__.__debug.storeSizes()) : null;
    await context.close();
    return { start, end, delta: end - start, next50: end100 - end, s, sizes50, sizes100 };
  };
  const off = await cycle(false);
  const on = await cycle(true);
  const s = on.s;
  metrics.heap = {
    cycles: 50, unit: 'bytes of used JS heap after forced GC',
    withoutCrosshairs: { startBytes: off.start, endBytes: off.end, deltaBytes: off.delta, cycles51to100DeltaBytes: off.next50 },
    withCrosshairs: { startBytes: on.start, endBytes: on.end, deltaBytes: on.delta, cycles51to100DeltaBytes: on.next50 },
    attributableToCrosshairsBytes: on.delta - off.delta,
    attributableToCrosshairsCycles51to100Bytes: on.next50 - off.next50,
    // Every Map, Set and array in the collector, after 50 and after 100 cycles: a store still growing is listed.
    collectorStoresStillGrowing: Object.keys(on.sizes100).filter((k) => on.sizes100[k] > on.sizes50[k]).map((k) => `${k} ${on.sizes50[k]} -> ${on.sizes100[k]}`),
    collectorStoreSizesAt100: on.sizes100,
    trailLength: s.trail.length, retentionTracked: s.health.latest.stage1.retention.tracked, ledger: s.health.latest.stage1.ledger,
    retainedHandleFindings: Object.values(s.governanceViolationsByResource).flat().filter((v: any) => v.rule === 'retained-handle').map((v: any) => `${v.mfe} ${v.resource} ${v.offendingSymbol}`).filter((x, i, a) => a.indexOf(x) === i),
    note: 'remote-react Cart.useEffect never clears a setTimeout on purpose (the sandbox zombie-write bug); it is the only retained-handle finding.',
    dualInstance: s.health.latest.stage1.dualInstance, epochRaces: s.health.latest.stage1.epochRaces, runtimeCopies: s.health.latest.stage1.runtimeCopies,
  };
  expect(s.trail.length).toBeLessThanOrEqual(512);
});

test('feat-0006:happy Experiment 1d: gzip bundle delta, dist-sit vs dist-off (same sources)', async () => {
  const gz = (dist: string) => {
    const per: Record<string, number> = {};
    for (const app of ['host', 'remote-react', 'remote-wishlist', 'remote-angular']) {
      const dir = join(SANDBOX, dist, app);
      per[app] = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.js'))
        .reduce((n, f) => n + gzipSync(readFileSync(join(dir, f))).length, 0);
    }
    return per;
  };
  const on = gz('dist-sit'); const off = gz('dist-off');
  const total = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  metrics.bundle = { unit: 'gzip bytes, all .js files per app', sit: on, off, deltaBytes: total(on) - total(off), deltaKiB: +((total(on) - total(off)) / 1024).toFixed(1),
    runtimeDependencies: JSON.parse(readFileSync(join(SANDBOX, '..', '..', 'packages', 'runtime', 'package.json'), 'utf8')).dependencies ?? {} };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 2) + '\n');
});
