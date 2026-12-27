import { test, expect, snapshot, gotoRoute, crosshairsAfterEach } from '../support/crosshairs';

test.afterEach(crosshairsAfterEach);

test.describe('P0-2 instrumentation transparency', () => {
  test('feat-0002:happy hooked members keep their exact descriptors, names, lengths and return values', async ({ page }) => {
    await gotoRoute(page, 'react');
    const diff = await page.evaluate(() => {
      // A same-origin iframe created now has pristine, never-hooked prototypes to compare against.
      const f = document.createElement('iframe'); document.body.appendChild(f);
      const P = f.contentWindow as any; const W = window as any;
      const pairs: Array<[string, any, any, string]> = [
        ['Storage.setItem', W.Storage.prototype, P.Storage.prototype, 'setItem'],
        ['Storage.getItem', W.Storage.prototype, P.Storage.prototype, 'getItem'],
        ['Storage.removeItem', W.Storage.prototype, P.Storage.prototype, 'removeItem'],
        ['EventTarget.dispatchEvent', W.EventTarget.prototype, P.EventTarget.prototype, 'dispatchEvent'],
        ['Node.appendChild', W.Node.prototype, P.Node.prototype, 'appendChild'],
        ['Cache.put', W.Cache.prototype, P.Cache.prototype, 'put'],
        ['CacheStorage.open', W.CacheStorage.prototype, P.CacheStorage.prototype, 'open'],
        ['CSSStyleSheet.insertRule', W.CSSStyleSheet.prototype, P.CSSStyleSheet.prototype, 'insertRule'],
        ['queueMicrotask', W, P, 'queueMicrotask'],
        ['requestAnimationFrame', W, P, 'requestAnimationFrame'],
      ];
      const out: string[] = [];
      for (const [label, a, b, k] of pairs) {
        const da = Object.getOwnPropertyDescriptor(a, k)!; const db = Object.getOwnPropertyDescriptor(b, k)!;
        for (const attr of ['writable', 'enumerable', 'configurable'] as const) if (da[attr] !== db[attr]) out.push(`${label}.${attr}`);
        if (da.value.name !== db.value.name) out.push(`${label}.name`);
        if (da.value.length !== db.value.length) out.push(`${label}.length`);
      }
      const el = document.createElement('span');
      if (document.body.appendChild(el) !== el) out.push('appendChild return');
      if (localStorage.setItem('rr:t', 'v') !== undefined) out.push('setItem return');
      if (window.dispatchEvent(new CustomEvent('x', { cancelable: true })) !== true) out.push('dispatchEvent return');
      f.remove();
      return out;
    });
    expect(diff).toEqual([]);
  });

  test('feat-0002:fallback collector exceptions are contained: app keeps working, error recorded, nothing reaches the page', async ({ page, pageErrors }) => {
    await gotoRoute(page, 'react');
    await page.evaluate(() => { (window as any).__CROSSHAIRS__.__debug.injectHookFault('storage'); });
    await page.getByTestId('rr-add').click();
    await expect(page.getByTestId('rr-items')).toHaveText('3');
    expect(await page.evaluate(() => localStorage.getItem('rr:cart'))).toBe('{"items":3}');
    await page.evaluate(() => { (window as any).__CROSSHAIRS__.__debug.clearFaults(); });
    const s = await snapshot(page);
    expect(s.instrumentationErrors.some((e) => /injected collector fault/.test(e.message))).toBe(true);
    expect(pageErrors).toEqual([]);
  });
});
