import { test, expect } from '../support/crosshairs';

test.describe('SIT runtime activation is opt-in', () => {
  test.use({ activate: false });
  test('feat-0401:input inactive without an opt-in signal', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('route')).toBeVisible();
    expect(await page.evaluate(() => typeof (window as any).__CROSSHAIRS__)).toBe('undefined');
  });
  test('feat-0401:happy ?crosshairs=1 activates', async ({ page }) => {
    await page.goto('/?crosshairs=1');
    await expect(page.getByTestId('route')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__CROSSHAIRS__.env)).toBe('sit');
  });
  test("feat-0401:happy localStorage.crosshairs = '1' activates", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('crosshairs', '1'));
    await page.goto('/');
    await expect(page.getByTestId('route')).toBeVisible();
    expect(await page.evaluate(() => typeof (window as any).__CROSSHAIRS__)).toBe('object');
  });
});
