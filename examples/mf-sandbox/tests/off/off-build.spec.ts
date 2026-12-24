import { test, expect } from '@playwright/test';

/** Runtime half of the gating proof: the disabled build behaves like plain production. */
test('feat-0006:fallback ENABLE_CROSSHAIRS=false: app works, no collector, pristine prototypes, no Crosshairs requests', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.addInitScript(() => { (window as any).__CROSSHAIRS_PLAYWRIGHT__ = true; localStorage.setItem('crosshairs', '1'); });
  await page.goto('/?crosshairs=1');
  await page.evaluate(() => { location.hash = '#/both'; });
  await expect(page.getByTestId('rr-cart')).toBeVisible();
  await expect(page.getByTestId('ra-checkout')).toBeVisible();
  await expect(page.getByTestId('wl-card')).toBeVisible();
  const probe = await page.evaluate(() => ({
    cx: typeof (window as any).__CROSSHAIRS__,
    wrap: typeof (window as any).__CROSSHAIRS_WRAP__,
    installed: Symbol.for('crosshairs.installed') in window,
    nativeSetItem: Function.prototype.toString.call(Storage.prototype.setItem).includes('[native code]'),
    nativeDispatch: Function.prototype.toString.call(EventTarget.prototype.dispatchEvent).includes('[native code]'),
    styleAttr: document.querySelectorAll('[data-crosshairs-mfe]').length,
  }));
  expect(probe).toEqual({ cx: 'undefined', wrap: 'undefined', installed: false, nativeSetItem: true, nativeDispatch: true, styleAttr: 0 });
  expect(requests.filter((u) => /crosshairs\.manifest\.json|remoteEntry\.json|__crosshairs/.test(u))).toEqual([]);
});

