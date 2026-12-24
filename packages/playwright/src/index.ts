import { test as base, expect, type Page } from '@playwright/test';
import { resolveOptions, tagsFor, initScript, type CrosshairsOptions, type CrosshairsTags } from './tags.js';
import { crosshairsTeardown } from './teardown.js';

export { resolveOptions, resolveRunId, scenarioIdFor, SCENARIO_ANNOTATION, type CrosshairsOptions, type CrosshairsTags, type GateMode, type AttachMode } from './tags.js';
export { crosshairsTeardown } from './teardown.js';

export interface CrosshairsFixtures {
  /** Options, set with `test.use({ crosshairs: { ... } })` or in the config's `use`. */
  crosshairs: CrosshairsOptions;
  /** This test's run id, scenario id and attempt, as set in every page. */
  crosshairsTags: CrosshairsTags;
}

/**
 * Playwright `test` with Crosshairs on. For each test it sets the correlation keys before any page script runs, then
 * after the test reads every open page, runs the gate and attaches the evidence when the test fails.
 *
 *   import { test, expect } from '@crosshairsjs/playwright';
 */
export const test = base.extend<CrosshairsFixtures>({
  crosshairs: [{}, { option: true }],
  // Depends on `page` so it is torn down while the page is still open.
  crosshairsTags: [async ({ context, page: _page, crosshairs }, use, testInfo) => {
    const o = resolveOptions(crosshairs);
    const tags = tagsFor(testInfo, o);
    if (tags.warning) o.warnings.push(tags.warning);
    const { warning: _w, ...clean } = tags;
    if (!o.activate) {
      for (const w of o.warnings) testInfo.annotations.push({ type: 'crosshairs-warning', description: w });
      await use(clean);
      return;
    }
    const seen = new Set<Page>(context.pages());
    context.on('page', (p) => seen.add(p));
    await context.exposeBinding('__crosshairsBeforeLogout__', (_source, read) => { if (clean.beforeLogout.length < 10) clean.beforeLogout.push(read); });
    await context.addInitScript(initScript, { activate: true, correlation: clean.correlation, journeyId: clean.journeyId });
    await use(clean);
    const open = [...seen].filter((p) => !p.isClosed());
    await crosshairsTeardown(open, seen.size - open.length, clean, o, testInfo);
  }, { auto: true }],
});

export { expect };
