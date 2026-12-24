import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = dirname(fileURLToPath(import.meta.url));
import { execFileSync } from 'node:child_process';
import { previewValue } from '@crosshairsjs/runtime';
import { validateArtifact } from '@crosshairsjs/dev-middleware';
import { test, expect, snapshot, gotoRoute, crosshairsAfterEach, ARTIFACT_DIR, CANARIES } from '../support/crosshairs';

// These specs assert before/after values: opt the SIT tab in to previews (default is keys and types only).
test.use({ previews: true });

test.afterEach(crosshairsAfterEach);

test.describe('state & protocol cross-checks', () => {
  test('feat-0201:integration context.storageState() agrees with the recorded storage seam (and latest.json on disk)', async ({ page, context }) => {
    await gotoRoute(page, 'both');
    await page.getByTestId('rr-add').click();
    await page.getByTestId('rr-save-prefs').click();
    await page.getByTestId('rr-login').click();
    // Dev sink: POST /__crosshairs/flush through the dev middleware, then read .crosshairs/latest.json.
    expect(await page.evaluate(() => (window as any).__CROSSHAIRS__.flush())).toBe(true);
    const latest = JSON.parse(readFileSync(join(ARTIFACT_DIR, 'latest.json'), 'utf8'));
    expect(validateArtifact('latest', latest)).toEqual({ ok: true, errors: [] });

    const state = await context.storageState();
    const origin = state.origins.find((o) => o.origin === 'http://localhost:4100')!;
    const native = new Map(origin.localStorage.map((e) => [e.name, e.value]));
    const lastWrite = new Map<string, string | undefined>();
    for (const e of latest.trail) if (e.kind === 'storage' && e.op === 'write' && e.resource.startsWith('storage::local::')) lastWrite.set(e.resource.slice('storage::local::'.length), e.after);
    for (const [key, after] of lastWrite) {
      expect(native.has(key), `${key} recorded but absent from storageState`).toBe(true);
      expect(after).toBe(previewValue(key, native.get(key)!)); // same redaction + bounding as the collector
    }
    for (const key of native.keys()) {
      if (key === 'crosshairs') continue;
      expect(latest.lastWriterByResource[`storage::local::${key}`], `${key} in storageState but never observed`).toBeTruthy();
    }
  });

  test('feat-0201:integration CDP CacheStorage entries match recorded cache seam operations', async ({ page, context }) => {
    await gotoRoute(page, 'react');
    await page.getByTestId('rr-warm-cache').click();
    await expect(page.locator('body')).toHaveAttribute('data-cache-warm', '1');
    const cdp = await context.newCDPSession(page);
    const { caches } = await cdp.send('CacheStorage.requestCacheNames', { securityOrigin: 'http://localhost:4100' });
    const native: string[] = [];
    for (const c of caches) {
      const { cacheDataEntries } = await cdp.send('CacheStorage.requestEntries', { cacheId: c.cacheId, skipCount: 0, pageSize: 50 });
      for (const e of cacheDataEntries) native.push(`cache::${c.cacheName}::${new URL(e.requestURL).pathname}`);
    }
    const s = await snapshot(page);
    const recorded = s.trail.filter((e) => e.kind === 'cache' && e.op === 'write').map((e) => e.resource!);
    expect(native.sort()).toEqual([...new Set(recorded)].sort());
    expect(s.coverage.cacheStorage).toBe('active');
  });

  test('feat-0019:happy,input crosshairs:v1 bridge: allowlisted origin accepted and redacted; foreign origin, replay and >=64KB dropped', async ({ page }) => {
    await gotoRoute(page, 'home');
    await page.getByTestId('host-open-frames').click();
    await expect.poll(async () => (await snapshot(page)).trail.filter((e) => e.op.startsWith('bridge') || e.op === 'bridge-drop').length).toBeGreaterThanOrEqual(6);
    const s = await snapshot(page);
    const accepted = s.trail.filter((e) => e.isolatedFrame && e.op.startsWith('bridge:'));
    expect(accepted.map((e) => e.resource)).toEqual(['storage::local::frame:theme', 'storage::local::frame_token', 'storage::local::frame:v2']); // v1 and wire-v2 envelopes
    expect(accepted[1].after).toBe('[REDACTED]');
    expect(s.redCards.some((r) => r.resource === 'storage::local::frame_token')).toBe(true);
    const drops = s.trail.filter((e) => e.op === 'bridge-drop').map((e) => e.note);
    expect(drops.some((n) => /origin not allowlisted/.test(n ?? ''))).toBe(true);
    expect(drops.some((n) => /replayed/.test(n ?? ''))).toBe(true);
    expect(drops.some((n) => /64KB/.test(n ?? ''))).toBe(true);
    expect(s.coverage.crossOriginFrames).toBe('partial');
  });

  test('feat-0007:happy P0-4 redaction completeness: ring buffer, ledger, latest.json, incident, postMessage and CLI', async ({ page, pageErrors }) => {
    await gotoRoute(page, 'both');
    await page.getByTestId('rr-login').click();
    await page.getByTestId('rr-ping').click();
    await page.getByTestId('host-open-frames').click();
    await page.getByTestId('rr-save-prefs').click();
    await page.getByTestId('ra-pay').click();
    await expect.poll(() => pageErrors.length).toBeGreaterThan(0);
    await expect.poll(async () => (await snapshot(page)).trail.some((e) => e.resource === 'storage::local::frame_token')).toBe(true);
    expect(await page.evaluate(() => (window as any).__CROSSHAIRS__.flush())).toBe(true);
    const s = await snapshot(page);
    const cli = (args: string[]) => execFileSync('node', [join(__dirname, '..', '..', '..', '..', 'packages', 'cli', 'bin', 'crosshairs.js'), ...args, '--dir', ARTIFACT_DIR], { encoding: 'utf8' });
    const corpus = [
      JSON.stringify(s.trail), JSON.stringify(s.governanceViolationsByResource), JSON.stringify(s.redCards),
      readFileSync(join(ARTIFACT_DIR, 'latest.json'), 'utf8'), readFileSync(join(ARTIFACT_DIR, 'incident-latest.json'), 'utf8'),
      cli(['incident', 'latest']), cli(['incident', '--json']), cli(['impact', 'storage', '--depth', '3']), cli(['impact', 'remote-react', '--json']),
    ].join('\n');
    for (const c of CANARIES) expect(corpus, `leak of ${c.slice(0, 8)}…`).not.toContain(c);
    expect(corpus).toContain('[REDACTED]');
  });
});
