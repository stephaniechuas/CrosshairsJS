import { mkdirSync, writeFileSync, rmSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Browser, type Page } from '@playwright/test';

/**
 * Records the live examples on the docs site's example page (site/examples.md): three real sessions in Chromium against the sandbox,
 * persisted by the dev middleware, then every CLI command run on the result. Outputs go to docs/examples/live.
 * Run on purpose only: LIVE_EXAMPLES=1 npx playwright test --project=tools tests/tools/live-examples.spec.ts,
 * then node ../../scripts/update-live-examples.mjs
 */
test.skip(!process.env.LIVE_EXAMPLES, 'set LIVE_EXAMPLES=1 to record the live examples');
test.setTimeout(120_000);

const here = dirname(fileURLToPath(import.meta.url));
const SANDBOX = join(here, '..', '..');
const ROOT = join(SANDBOX, '..', '..');
const DIR = join(SANDBOX, '.crosshairs');
const OUT = join(ROOT, 'docs', 'examples', 'live');
const BIN = join(ROOT, 'packages', 'cli', 'bin', 'crosshairs.js');

const tidy = (s: string) => s.split(SANDBOX).join('.').split(ROOT).join('<repo>').replace(/\/tmp\/[^\s/]+/g, '<tmp>');
function cli(args: string[], cwd = SANDBOX): { code: number; out: string } {
  try { return { code: 0, out: execFileSync('node', [BIN, ...args], { cwd, encoding: 'utf8' }) }; }
  catch (e: any) { return { code: e.status ?? 1, out: String(e.stdout ?? '') + String(e.stderr ?? '') }; }
}
function record(name: string, args: string[], cwd = SANDBOX) {
  const r = cli(args, cwd);
  writeFileSync(join(OUT, `${name}.txt`), `$ npx crosshairs ${tidy(args.join(' '))}\n${tidy(r.out).trimEnd()}\n# exit code ${r.code}\n`);
  return r;
}

async function session(browser: Browser, journey: string, steps: (p: Page) => Promise<void>, consoleLines?: string[]) {
  const ctx = await browser.newContext({ baseURL: 'http://localhost:4100' });
  await ctx.addInitScript(() => { (window as any).__CROSSHAIRS_PLAYWRIGHT__ = true; });
  const page = await ctx.newPage();
  if (consoleLines) page.on('console', (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));
  await page.goto(`/?crosshairs-journey=${journey}${consoleLines ? '&crosshairs-console=1' : ''}`);
  await expect(page.getByTestId('route')).toBeVisible();
  await steps(page);
  expect(await page.evaluate(() => (window as any).__CROSSHAIRS__.flush())).toBe(true);
  const status = await page.evaluate(() => (window as any).__CROSSHAIRS__.status());
  await page.goto('about:blank'); // pagehide: end-of-session health by beacon
  await page.waitForTimeout(300);
  await ctx.close();
  return status;
}

const go = async (p: Page, hash: string, testId: string) => { await p.evaluate((h) => { location.hash = h; }, hash); await expect(p.getByTestId(testId)).toBeVisible(); };

test('docs-0001:docs record live CLI examples from three real sessions', async ({ browser }) => {
  rmSync(DIR, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const consoleLines: string[] = [];
  // Session 1: the confirmed clobber crash (Cart rewrites shared:prefs, Checkout reads it and throws).
  await session(browser, 'checkout', async (p) => {
    await go(p, '#/both', 'rr-cart'); await expect(p.getByTestId('ra-checkout')).toBeVisible();
    await p.getByTestId('rr-save-prefs').click();
    await p.getByTestId('ra-pay').click();
    await p.waitForTimeout(300);
  }, consoleLines);
  const snapA = readFileSync(join(DIR, 'latest.json'), 'utf8');
  writeFileSync(join(OUT, 'session-a.json'), snapA);
  // Session 2: same journey, same crash, another tab: dedupes into the same fingerprints.
  await session(browser, 'checkout', async (p) => {
    await go(p, '#/both', 'rr-cart'); await expect(p.getByTestId('ra-checkout')).toBeVisible();
    await p.getByTestId('rr-save-prefs').click();
    await p.getByTestId('ra-pay').click();
    await p.waitForTimeout(300);
  });
  // Session 3: browsing: planted Wishlist cards and the unstamped legacy remote. No crash.
  const status = await session(browser, 'browse', async (p) => {
    await go(p, '#/both', 'wl-card');
    for (const id of ['wl-ls-info', 'wl-ls-yellow', 'wl-win-yellow', 'wl-css-var-yellow']) { await p.getByTestId(id).click(); await p.waitForTimeout(80); }
    await go(p, '#/legacy', 'lg-banner');
    await p.getByTestId('lg-write').click();
  });
  writeFileSync(join(OUT, 'session-b.json'), readFileSync(join(DIR, 'latest.json'), 'utf8'));
  writeFileSync(join(OUT, 'browser-console.txt'), `# Chromium console, session 1 opened with ?crosshairs-console=1\n${consoleLines.filter((l) => l.includes('crosshairs')).join('\n')}\n`);
  writeFileSync(join(OUT, 'window-status.json'), JSON.stringify(status, null, 2) + '\n');

  const ix = JSON.parse(readFileSync(join(DIR, 'index.json'), 'utf8'));
  const firstIncident = ix.incidents[0].incidentId;
  const M = ['--manifests', '.'];
  record('incident', ['incident', firstIncident]);
  record('explain', ['explain', firstIncident, ...M]);
  record('explain-ticket', ['explain', firstIncident, '--ticket', ...M]);
  record('explain-cards', ['explain', '--cards', ...M]);
  record('coverage', ['coverage', firstIncident]);
  record('tail', ['tail', '-n', '8']);
  record('impact', ['impact', 'storage::local::shared:prefs', '--depth', '2']);
  record('map', ['map']);
  record('report', ['report']);
  const rep = record('report-json', ['report', '--json']);
  const firstFp = JSON.parse(rep.out).rows[0]?.fingerprint;
  record('report-ticket', ['report', '--ticket', '--rule', 'cross-mfe-clobber']);
  record('compliance', ['compliance']);
  record('incidents', ['incidents', '--writer', 'remote-react']);
  record('journey', ['journey', 'checkout']);
  record('diff', ['diff', 'session-a.json', 'session-b.json'], OUT);
  record('status', ['status']);
  record('manifest-check', ['manifest', '--check', '--mfe', 'remote-wishlist', ...M]);
  record('doctor', ['doctor', '--mfe', 'remote-react', '--manifests', 'remote-react', '--dist', 'dist-sit/remote-react']);
  const scratch = mkdtempSync(join(tmpdir(), 'cx-init-'));
  record('init', ['init', '--mfe', 'remote-search', '--team', 'team-search', '--manifests', scratch]);
  record('dashboard', ['dashboard']);
  writeFileSync(join(OUT, 'fingerprint.txt'), `${firstFp}\n`);
  // What the dev middleware persisted (ids shortened to their shape).
  const walk = (d: string, pre = ''): string[] => readdirSync(d).sort().flatMap((f) => {
    const p = join(d, f);
    return statSync(p).isDirectory() ? [`${pre}${f}/`, ...walk(p, pre + '  ')] : [`${pre}${f}  (${statSync(p).size} bytes)`];
  });
  writeFileSync(join(OUT, 'store-layout.txt'), `.crosshairs/\n${walk(DIR, '  ').join('\n')}\n`);

  // Dashboard screenshot (the static page written by `crosshairs dashboard`).
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1600 } });
  const page = await ctx.newPage();
  await page.goto(`file://${join(DIR, 'dashboard.html')}`);
  await expect(page.locator('#findings table')).toBeVisible();
  await page.screenshot({ path: join(OUT, 'dashboard.png'), fullPage: true });
  await ctx.close();
});
