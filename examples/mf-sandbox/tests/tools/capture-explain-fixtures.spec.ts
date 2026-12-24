import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serializeArtifact } from '@crosshairsjs/runtime';
import { test, expect, snapshot, incident, gotoRoute } from '../support/crosshairs';

// These specs assert before/after values: opt the SIT tab in to previews (default is keys and types only).
test.use({ previews: true });

/**
 * Regenerates the CLI's explain fixtures from real sandbox runs in Chromium.
 * Run on purpose only: CAPTURE_FIXTURES=1 npx playwright test --project=tools
 */
test.skip(!process.env.CAPTURE_FIXTURES, 'set CAPTURE_FIXTURES=1 to regenerate the explain fixtures');
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'packages', 'cli', 'test', 'fixtures');

const scenarios: Array<{ name: string; steps: string[]; expectIncident: boolean; route?: 'home' | 'both' }> = [
  { name: 'confirmed-clobber', steps: ['rr-save-prefs', 'ra-pay'], expectIncident: true },
  { name: 'confirmed-error-handler', steps: ['rr-save-prefs', 'ra-pay-zone'], expectIncident: true },
  { name: 'correlated', steps: ['rr-save-prefs', 'host-unrelated-crash'], expectIncident: true },
  { name: 'unknown', steps: ['host-unrelated-crash'], expectIncident: true, route: 'home' },
  { name: 'cards', steps: ['rr-add', 'rr-warm-cache', 'wl-ls-info', 'wl-ls-yellow', 'wl-win-info', 'wl-win-yellow', 'wl-css-var-yellow', 'wl-css-class-yellow'], expectIncident: false },
];

for (const sc of scenarios) {
  test(`feat-0102:happy capture ${sc.name}`, async ({ page }) => {
    await gotoRoute(page, sc.route ?? 'both');
    for (const s of sc.steps) { await page.getByTestId(s).click(); await page.waitForTimeout(150); }
    if (sc.expectIncident) await expect.poll(async () => (await incident(page)) !== null).toBe(true);
    const dir = join(OUT, sc.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'latest.json'), serializeArtifact(await snapshot(page)));
    const inc = await incident(page);
    if (inc) writeFileSync(join(dir, 'incident-latest.json'), serializeArtifact(inc));
  });
}
