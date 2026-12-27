import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, incident, gotoRoute, crosshairsAfterEach, ARTIFACT_DIR, CANARIES } from '../support/crosshairs';

// These specs assert before/after values: opt the SIT tab in to previews (default is keys and types only).
test.use({ previews: true });

test.afterEach(crosshairsAfterEach);
const here = dirname(fileURLToPath(import.meta.url));
const SANDBOX = join(here, '..', '..');
const cli = (...args: string[]) => {
  try {
    return { code: 0, out: execFileSync('node', [join(SANDBOX, '..', '..', 'packages', 'cli', 'bin', 'crosshairs.js'), ...args, '--dir', ARTIFACT_DIR, '--manifests', SANDBOX], { encoding: 'utf8' }) };
  } catch (e: any) { return { code: e.status as number, out: String(e.stdout ?? '') }; }
};

test('feat-0102:happy explain: a real clobber crash in Chromium is explained with writer, victim, lines and a fix', async ({ page, pageErrors }) => {
  await gotoRoute(page, 'both');
  await page.getByTestId('rr-save-prefs').click();
  await page.getByTestId('ra-pay').click();
  await expect.poll(() => pageErrors.length).toBeGreaterThan(0);
  await expect.poll(async () => (await incident(page))?.causalityStatus).toBe('confirmed');
  expect(await page.evaluate(() => (window as any).__CROSSHAIRS__.flush())).toBe(true);

  const j = JSON.parse(cli('explain', 'latest', '--json').out);
  expect(j.causalityStatus).toBe('confirmed');
  expect(j.writer).toMatchObject({ mfe: 'remote-react', ownerTeam: 'team-cart', file: 'src/Cart.tsx', rule: 'cross-mfe-clobber', subKey: 'currency' });
  expect(j.victim).toMatchObject({ mfe: 'remote-angular', ownerTeam: 'team-checkout', file: 'src/checkout.component.ts' });
  expect(j.shapeChange).toEqual({ subKey: 'currency', from: 'an object with code, symbol', to: 'the string "USD"' });
  expect(j.fixes[0]).toMatchObject({ kind: 'primary', owner: 'team-cart', pattern: 'keep-shape' });
  const text = cli('explain', 'latest');
  expect(text.code).toBe(0);
  expect(text.out).toContain('Who did it');
  for (const c of CANARIES) expect(text.out + JSON.stringify(j)).not.toContain(c);
});

test('feat-0102:happy explain --cards: the planted changes are explained without an incident', async ({ page, pageErrors }) => {
  await gotoRoute(page, 'both');
  for (const id of ['rr-add', 'wl-ls-info', 'wl-ls-yellow', 'wl-css-class-yellow']) await page.getByTestId(id).click();
  expect(await page.evaluate(() => (window as any).__CROSSHAIRS__.flush())).toBe(true);
  const j = JSON.parse(cli('explain', '--cards', '--json').out);
  const rules = j.cards.map((c: any) => `${c.card}:${c.rule}:${c.resource}`);
  expect(rules).toContain('yellow:undeclared-write:storage::local::rr:cart');
  expect(rules).toContain('info:undeclared-read:storage::local::rr:cart');
  expect(rules).toContain('yellow:css-class-collision:css-class::.promo-badge::color');
  expect(pageErrors).toEqual([]);
});
