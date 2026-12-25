// @vitest-environment jsdom
// P1 and P2b: the Playwright fixture's tags, init script, teardown gate and attachments, against the real runtime.
// The fixture wiring itself (context, pages, Playwright's report) is proven in examples/mf-sandbox/tests/sit/playwright-fixture.spec.ts.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { boot, getCrosshairs, crosshairsGate, type FnMeta } from '@crosshairsjs/runtime';
import { cleanCorrelation } from '../../runtime/src/envelope.js';
import { resolveOptions, resolveRunId, scenarioIdFor, tagsFor, initScript, SCENARIO_ANNOTATION } from '../src/tags.js';
import { crosshairsTeardown, readInPage, type PageLike, type InfoLike } from '../src/teardown.js';
import { journey } from '../../cli/src/fleet.js';

const w = window as any;
afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* gone */ }
  localStorage.clear(); sessionStorage.clear();
  for (const k of ['__CROSSHAIRS__', '__CROSSHAIRS_PLAYWRIGHT__', '__CROSSHAIRS_JOURNEY__']) { try { delete w[k]; } catch { w[k] = undefined; } }
});

const info = (o: Partial<{ titlePath: string[]; annotations: Array<{ type: string; description?: string }>; retry: number; project: string }> = {}) => ({
  titlePath: o.titlePath ?? ['tests/sit/cart.spec.ts', 'cart', 'adds an item'], annotations: o.annotations ?? [], retry: o.retry ?? 0, project: { name: o.project ?? 'sit' },
});
const noCi = {} as NodeJS.ProcessEnv;
const tags = (o = resolveOptions({}), i = info()) => { const { warning: _w, ...t } = tagsFor(i, o, { CROSSHAIRS_RUN_ID: 'run-42' }); return t; };
const meta = (mfe: string, symbol: string): FnMeta => ({ mfe, file: `src/${symbol}.ts`, line: 3, symbol, ownerTeam: `team-${mfe}`, buildId: `${mfe}-b1`, sv: 1, pv: '0.5.0' });
// Remote manifests: each remote registers its own when it runs, never the host.
const manifests = [
  { mfe: 'cart', ownerTeam: 'team-cart', approved: { write: ['storage::local::cart:*'] } },
  { mfe: 'checkout', ownerTeam: 'team-checkout', approved: { write: ['storage::local::co:*'] } },
];

/** A real SIT session, tagged the way the fixture does it, with one unapproved write (a Yellow card) unless clean. */
function session(clean = false) {
  if (w.__CROSSHAIRS_PLAYWRIGHT__ !== true) initScript({ activate: true, correlation: tags().correlation, journeyId: null });
  const cx: any = boot({ env: 'sit', console: false })!;
  for (const m of manifests) cx.registerManifest(m); // as each remote does when it runs
  cx.wrapFn(() => localStorage.setItem('cart:items', '[]'), meta('cart', 'save'))();
  if (!clean) cx.wrapFn(() => localStorage.setItem('cart:items', '[1]'), meta('checkout', 'reset'))();
  return cx;
}
/** A PageLike over this jsdom window, the way Playwright's page.evaluate runs readInPage in the browser. */
const page = (url = 'http://localhost:4100/#/cart', o: { closed?: boolean; hang?: boolean } = {}): PageLike => ({
  isClosed: () => !!o.closed, url: () => url,
  evaluate: (fn: any, arg: any) => (o.hang ? new Promise(() => undefined) : Promise.resolve(fn(arg))),
});
const testInfo = (status = 'passed', expectedStatus = 'passed') => {
  const attached: Array<{ name: string; body: string; contentType: string }> = [];
  const i: InfoLike & { attached: typeof attached } = { status, expectedStatus, annotations: [], attached, attach: async (name, o) => { attached.push({ name, ...o }); } };
  return i;
};
const notes = (i: InfoLike, type: string) => i.annotations.filter((a) => a.type === type).map((a) => a.description ?? '');

describe('feat-0405 the fixture turns Crosshairs on and tags each session', () => {
  it('feat-0405:happy the init script activates SIT and the first event of the session carries runId, scenarioId and attempt', () => {
    const t = tags(resolveOptions({}), info({ retry: 1 }));
    initScript({ activate: true, correlation: t.correlation, journeyId: null });
    const cx = session(true);
    expect(cx.enabled).toBe(true);
    expect(cx.envelope().correlation).toEqual({ runId: 'run-42', scenarioId: t.scenarioId, attempt: '1', project: 'sit' });
    expect(cx.snapshot().trail[0].seq).toBeGreaterThan(0);
    expect(cx.snapshot().envelope.correlation.scenarioId).toBe(t.scenarioId);
  });

  it('feat-0405:fallback with no CI variables every worker of one local run gets the same local id', () => {
    const day = new Date('2026-12-24T10:00:00Z');
    expect(resolveRunId(noCi, undefined, 4242, day)).toBe('local-20261224-4242');
    expect(resolveRunId(noCi, undefined, 4242, day)).toBe(resolveRunId(noCi, undefined, 4242, day));
    expect(resolveRunId(noCi, undefined, 999, day)).not.toBe('local-20261224-4242');
  });

  it('feat-0405:input a long title or one with an email gets a stable slug with a hash; an annotation overrides it; a bad annotation is reported', () => {
    const long = scenarioIdFor(['a.spec.ts', 'checkout', 'pays with '.repeat(20) + 'jane.doe@example.com']);
    expect(long.id).toMatch(/^[a-z0-9-]{1,60}-[0-9a-f]{8}$/);
    expect(cleanCorrelation({ scenarioId: long.id }).scenarioId).toBe(long.id); // the runtime's scrub leaves it as it is
    const email = scenarioIdFor(['a.spec.ts', 'login as jane.doe@example.com']);
    expect(cleanCorrelation({ scenarioId: email.id }).scenarioId).toBe(email.id);
    // Same title in two files: different ids.
    expect(scenarioIdFor(['a.spec.ts', 'x']).id).not.toBe(scenarioIdFor(['b.spec.ts', 'x']).id);
    expect(scenarioIdFor(['a.spec.ts', 'x'], [{ type: SCENARIO_ANNOTATION, description: 'checkout-happy' }])).toEqual({ id: 'checkout-happy' });
    // An id the runtime would scrub (it looks like an email) would be stored as [REDACTED], so it is refused.
    expect(scenarioIdFor(['a.spec.ts', 'x'], [{ type: SCENARIO_ANNOTATION, description: 'admin@corp.com' }]).warning).toMatch(/not a valid id/);
    const bad = scenarioIdFor(['a.spec.ts', 'x'], [{ type: SCENARIO_ANNOTATION, description: 'has spaces' }]);
    expect(bad.id).toBe(scenarioIdFor(['a.spec.ts', 'x']).id);
    expect(bad.warning).toMatch(/not a valid id/);
  });

  it('feat-0405:order a collector already running is tagged directly; after a logout the new session is tagged again, and teardown fixes keys that page code changed', async () => {
    const cx = session(true);
    const t = tags();
    initScript({ activate: true, correlation: t.correlation, journeyId: null }); // e.g. a page that booted before the script was added
    expect(cx.envelope().correlation.scenarioId).toBe(t.scenarioId);
    await cx.logout({ maxWaitMs: 0 });
    await Promise.resolve();
    expect(cx.envelope().correlation.scenarioId).toBe(t.scenarioId);
    cx.setCorrelation({ scenarioId: 'changed-by-page' });
    const read = await readInPage({ correlation: t.correlation, journeyId: null, ms: 50, withArtifacts: false });
    expect(read!.snapshot.envelope.correlation!.scenarioId).toBe(t.scenarioId);
    // A queue that MFEs already started is appended to, not replaced.
    cx.reset(); delete w.__CROSSHAIRS__;
    w.__CROSSHAIRS__ = [['registerManifest', manifests[0]]];
    initScript({ activate: true, correlation: t.correlation, journeyId: null });
    expect(w.__CROSSHAIRS__.map((e: any) => e[0])).toEqual(['registerManifest', 'setCorrelation', 'onBeforeLogout']);
  });

  it('feat-0405:integration CI run variables are read in order, and the runtime keeps every key the fixture sets', () => {
    expect(resolveRunId({ GITHUB_RUN_ID: '991', GITHUB_RUN_ATTEMPT: '2' })).toBe('991-2');
    expect(resolveRunId({ CI_PIPELINE_ID: '77', BUILD_ID: '5' })).toBe('77');
    expect(resolveRunId({ CROSSHAIRS_RUN_ID: 'nightly-3', GITHUB_RUN_ID: '991' })).toBe('nightly-3');
    expect(resolveRunId({ GITHUB_RUN_ID: '991' }, 'from-option')).toBe('from-option');
    const t = tags();
    expect(cleanCorrelation(t.correlation)).toEqual(t.correlation);
  });
});

describe('feat-0406 the gate runs after each test', () => {
  it('feat-0406:happy an unapproved write fails a passing test with the finding', async () => {
    session();
    const i = testInfo();
    await expect(crosshairsTeardown([page()], 0, tags(), resolveOptions({}), i)).rejects.toThrow(/Crosshairs gate failed:\n {2}YELLOW/);
    expect(notes(i, 'crosshairs')[0]).toMatch(/run run-42 · scenario .* · attempt 0 · 1 page\(s\) · 1 finding\(s\) · gate fail/);
  });

  it('feat-0406:fallback with no runtime on the page (an off build) it warns, or fails when required', async () => {
    const i = testInfo();
    const r = await crosshairsTeardown([page()], 0, tags(), resolveOptions({}), i);
    expect(r).toMatchObject({ pagesRead: 0, threw: false });
    expect(notes(i, 'crosshairs-warning')[0]).toMatch(/runtime not found/);
    await expect(crosshairsTeardown([page()], 0, tags(), resolveOptions({ required: true }), testInfo())).rejects.toThrow(/runtime not found/);
  });

  it('feat-0406:input an unknown option is reported and ignored; blank and closed pages are skipped', async () => {
    const o = resolveOptions({ gaet: 'off' } as any);
    expect(o.warnings).toEqual(['crosshairs.gaet is not an option; ignored']);
    session(true);
    const i = testInfo();
    const r = await crosshairsTeardown([page('about:blank'), page(undefined, { closed: true }), page()], 0, tags(), o, i);
    expect(r.pagesRead).toBe(1);
    expect(notes(i, 'crosshairs-warning')).toContain('crosshairs.gaet is not an option; ignored');
  });

  it('feat-0406:order a test that already failed gets the findings as an annotation, not a second error; a hung page times out', async () => {
    session();
    const i = testInfo('failed');
    const r = await crosshairsTeardown([page()], 0, tags(), resolveOptions({}), i);
    expect(r.threw).toBe(false);
    expect(notes(i, 'crosshairs-gate')[0]).toMatch(/^YELLOW/);
    vi.useFakeTimers();
    const pending = crosshairsTeardown([page(undefined, { hang: true })], 0, tags(), resolveOptions({ timeoutMs: 100 }), testInfo());
    await vi.advanceTimersByTimeAsync(2200);
    vi.useRealTimers();
    const hung = await pending;
    expect(hung.pagesRead).toBe(0);
  });

  it('feat-0406:order under test.fail() a finding is annotated, not thrown, so it never stands in for the expected failure; a skipped test is not gated', async () => {
    session();
    const expectedFail = testInfo('passed', 'failed');
    const r = await crosshairsTeardown([page()], 0, tags(), resolveOptions({}), expectedFail);
    expect(r.threw).toBe(false);
    expect(notes(expectedFail, 'crosshairs-gate')[0]).toMatch(/^YELLOW/);
    const skipped = await crosshairsTeardown([page()], 0, tags(), resolveOptions({ required: true }), testInfo('skipped', 'skipped'));
    expect(skipped).toMatchObject({ threw: false, failures: [] });
  });

  it('feat-0406:happy feat-0403:integration a finding from before a logout still fails the test: the before-logout hook hands its snapshot over', async () => {
    const t = tags();
    w.__crosshairsBeforeLogout__ = (r: any) => t.beforeLogout.push(JSON.parse(JSON.stringify(r)));
    initScript({ activate: true, correlation: t.correlation, journeyId: null });
    const cx = session();
    await cx.logout({ maxWaitMs: 0 });
    expect(t.beforeLogout).toHaveLength(1);
    const i = testInfo();
    await expect(crosshairsTeardown([page()], 0, t, resolveOptions({}), i)).rejects.toThrow(/YELLOW undeclared-write .* \(before logout 1\)/);
    expect(i.attached.map((a) => a.name)).toContain('crosshairs-snapshot-before-logout-1.json');
    expect(notes(i, 'crosshairs-warning')).toEqual([]);
    delete w.__crosshairsBeforeLogout__;
  });

  it('feat-0405:order feat-0503:order after a logout the new session is tagged again at once, and a page unloading hands its snapshot over as an earlier page', async () => {
    const t = tags(resolveOptions({ journeyFromScenario: true }));
    w.__crosshairsBeforeLogout__ = (r: any) => t.beforeLogout.push(JSON.parse(JSON.stringify(r)));
    initScript({ activate: true, correlation: t.correlation, journeyId: t.journeyId });
    const cx = session();
    await cx.logout({ maxWaitMs: 0 });
    await Promise.resolve();
    expect(cx.envelope()).toMatchObject({ journeyId: t.scenarioId, correlation: t.correlation });
    window.dispatchEvent(new Event('pagehide'));
    expect(t.beforeLogout.map((r) => r.reason)).toEqual(['logout', 'pagehide']);
    const i = testInfo('failed');
    await crosshairsTeardown([], 0, t, resolveOptions({}), i);
    expect(i.attached.map((a) => a.name)).toContain('crosshairs-snapshot-before-logout-1.json');
    expect(i.attached.map((a) => a.name)).toContain('crosshairs-snapshot-earlier-page-1.json');
    delete w.__crosshairsBeforeLogout__;
  });

  it('feat-0406:input a malformed hand-over is skipped, never a second error', async () => {
    const t = { ...tags(), beforeLogout: [{ reason: 'logout', snapshot: undefined }, { reason: 'logout', snapshot: { envelope: {}, health: { latest: { droppedEvents: null } } } }] as any };
    const i = testInfo('failed');
    const r = await crosshairsTeardown([], 0, t, resolveOptions({}), i);
    expect(r.threw).toBe(false);
    expect(notes(i, 'crosshairs-warning').join()).toMatch(/could not gate before logout 1/);
  });

  it('feat-0406:fallback without the hand-over (no fixture binding), a logout during the test is warned about', async () => {
    const cx = session();
    await cx.logout({ maxWaitMs: 0 });
    const i = testInfo();
    const r = await crosshairsTeardown([page()], 0, tags(), resolveOptions({}), i);
    expect(r.findings).toBe(0);
    expect(notes(i, 'crosshairs-warning').join()).toMatch(/a logout during the test started a new session in 1 page\(s\)/);
  });

  it('feat-0406:integration gate options pass straight through: same result as crosshairsGate on the snapshot', async () => {
    const cx = session();
    const fp = crosshairsGate(cx.snapshot()).findings[0].fingerprint!;
    for (const g of [{ mfe: 'cart' }, { allowFingerprints: [fp] }, { allowRules: [crosshairsGate(cx.snapshot()).findings[0].rule] }]) {
      const direct = crosshairsGate(cx.snapshot(), g);
      const r = await crosshairsTeardown([page()], 0, tags(), resolveOptions(g), testInfo());
      expect(r.findings).toBe(direct.findings.length);
      expect(r.threw).toBe(!direct.ok);
    }
  });
});

describe('feat-0407 gate mode: fail, report or off', () => {
  it('feat-0407:happy report mode annotates the findings and never fails the test', async () => {
    session();
    const i = testInfo();
    const r = await crosshairsTeardown([page()], 0, tags(), resolveOptions({ gate: 'report' }), i);
    expect(r).toMatchObject({ threw: false, findings: 1 });
    expect(notes(i, 'crosshairs-gate')[0]).toMatch(/^YELLOW/);
    const off = await crosshairsTeardown([page()], 0, tags(), resolveOptions({ gate: 'off' }), testInfo());
    expect(off).toMatchObject({ threw: false, findings: 0, failures: [] });
  });

  it('feat-0407:fallback with the gate off the test is still tagged and its evidence still attached on failure', async () => {
    session();
    const i = testInfo('failed');
    await crosshairsTeardown([page()], 0, tags(), resolveOptions({ gate: 'off' }), i);
    expect(i.attached.map((a) => a.name)).toContain('crosshairs-snapshot.json');
    expect(JSON.parse(i.attached[0].body).envelope.correlation.runId).toBe('run-42');
  });

  it('feat-0407:order a shadow rollout: report then fail on the same session finds the same thing, only the outcome changes', async () => {
    session();
    const shadow = await crosshairsTeardown([page()], 0, tags(), resolveOptions({ gate: 'report' }), testInfo());
    let failed: any;
    try { await crosshairsTeardown([page()], 0, tags(), resolveOptions({ gate: 'fail' }), testInfo()); } catch (e) { failed = e; }
    expect(failed.crosshairsFailures).toEqual(shadow.failures);
  });

  it('feat-0407:input an unknown mode falls back to fail and says so', async () => {
    session();
    const o = resolveOptions({ gate: 'warn' as any });
    expect(o.gate).toBe('fail');
    const i = testInfo();
    await expect(crosshairsTeardown([page()], 0, tags(), o, i)).rejects.toThrow(/gate failed/);
    expect(notes(i, 'crosshairs-warning')).toContain('crosshairs.gate must be one of fail, report, off; using fail');
  });
});

describe('feat-0503 evidence attached to the test report', () => {
  it('feat-0503:happy a failed test gets the snapshot, the artifacts and the incident', async () => {
    const cx = session();
    let err: unknown;
    try { cx.wrapFn(() => JSON.parse(localStorage.getItem('cart:items')!).x.y, meta('cart', 'Cart.total'))(); } catch (e) { err = e; }
    cx.reportError(err, { source: 'test', mfe: 'cart' });
    const i = testInfo('failed');
    await crosshairsTeardown([page()], 0, tags(), resolveOptions({}), i);
    expect(i.attached.map((a) => a.name)).toEqual(['crosshairs-snapshot.json', 'crosshairs-incident.json', 'crosshairs-artifacts.json']);
    expect(JSON.parse(i.attached[0].body).envelope.correlation.runId).toBe('run-42');
  });

  it('feat-0503:fallback a page closed before teardown is noted; a passing clean test attaches nothing', async () => {
    session(true);
    const passing = testInfo();
    await crosshairsTeardown([page()], 0, tags(), resolveOptions({}), passing);
    expect(passing.attached).toEqual([]);
    const failed = testInfo('failed');
    await crosshairsTeardown([page()], 1, tags(), resolveOptions({}), failed);
    expect(notes(failed, 'crosshairs-warning').join()).toMatch(/1 page\(s\) closed before Crosshairs could read them/);
  });

  it('feat-0503:input attach never attaches nothing; an attachment over the limit becomes a short note', async () => {
    session();
    const never = testInfo('failed');
    await crosshairsTeardown([page()], 0, tags(), resolveOptions({ attach: 'never' }), never);
    expect(never.attached).toEqual([]);
    const small = testInfo('failed');
    await crosshairsTeardown([page()], 0, tags(), resolveOptions({ maxAttachmentBytes: 100 }), small);
    expect(small.attached[0]).toMatchObject({ name: 'crosshairs-snapshot.json.too-large.txt', contentType: 'text/plain' });
    expect(small.attached[0].body).toMatch(/over the 100-byte limit/);
  });

  it('feat-0503:order each retry is tagged with its own attempt, so its attachments are its own', async () => {
    session();
    const first = testInfo('failed'); const retry = testInfo('failed');
    await crosshairsTeardown([page()], 0, tags(resolveOptions({}), info({ retry: 0 })), resolveOptions({}), first);
    initScript({ activate: true, correlation: tags(resolveOptions({}), info({ retry: 1 })).correlation, journeyId: null });
    await crosshairsTeardown([page()], 0, tags(resolveOptions({}), info({ retry: 1 })), resolveOptions({}), retry);
    expect(JSON.parse(first.attached[0].body).envelope.correlation.attempt).toBe('0');
    expect(JSON.parse(retry.attached[0].body).envelope.correlation.attempt).toBe('1');
  });

  it('feat-0503:integration two pages are each attached with a page suffix; the same finding in both is one failure', async () => {
    session();
    const i = testInfo();
    let err: any;
    try { await crosshairsTeardown([page(), page('http://localhost:4100/#/popup')], 0, tags(), resolveOptions({}), i); } catch (e) { err = e; }
    expect(err.crosshairsFailures).toHaveLength(1);
    expect(err.crosshairsFailures[0]).toMatch(/\(page 1: http:\/\/localhost:4100\/#\/cart\)/);
    expect(i.attached.map((a) => a.name)).toContain('crosshairs-snapshot-page2.json');
  });
});

describe('feat-0409 journey from scenario', () => {
  it('feat-0409:happy with journeyFromScenario the session journey is the scenario id from boot', () => {
    const t = tags(resolveOptions({ journeyFromScenario: true }));
    initScript({ activate: true, correlation: t.correlation, journeyId: t.journeyId });
    const cx = session(true);
    expect(cx.envelope().journeyId).toBe(t.scenarioId);
  });

  it('feat-0409:fallback off by default: the runtime picks its own journey as before', () => {
    const t = tags();
    expect(t.journeyId).toBeNull();
    initScript({ activate: true, correlation: t.correlation, journeyId: t.journeyId });
    expect(session(true).envelope().journeyId).toMatch(/^auto-/);
  });

  it('feat-0409:integration crosshairs journey <scenarioId> finds the session', () => {
    const t = tags(resolveOptions({ journeyFromScenario: true }));
    initScript({ activate: true, correlation: t.correlation, journeyId: t.journeyId });
    const snap = session().snapshot();
    const store = { dir: '', latest: null, sessions: [{ file: 'latest.json', snap, migratedFrom: null }], incidents: [], problems: [], currentSessionOnly: true };
    const r = journey(store as any, t.scenarioId);
    expect(r.sessions).toHaveLength(1);
    expect(r.findings.map((f) => f.mfe)).toEqual(['checkout']);
  });

  it('feat-0409:input an invalid scenario annotation is skipped, so the journey is the title slug', () => {
    const o = resolveOptions({ journeyFromScenario: true });
    const t = tagsFor(info({ annotations: [{ type: SCENARIO_ANNOTATION, description: '-bad id' }] }), o, noCi);
    expect(t.warning).toMatch(/not a valid id/);
    expect(t.journeyId).toBe(scenarioIdFor(info().titlePath).id);
  });

  it('feat-0409:order the journey is set before boot, and set again right after a logout clears it', async () => {
    const t = tags(resolveOptions({ journeyFromScenario: true }));
    initScript({ activate: true, correlation: t.correlation, journeyId: t.journeyId });
    const cx = session(true);
    await cx.logout({ maxWaitMs: 0 });
    await Promise.resolve();
    expect(cx.envelope().journeyId).toBe(t.scenarioId);
    const read = await readInPage({ correlation: t.correlation, journeyId: t.journeyId, ms: 50, withArtifacts: false });
    expect(read!.snapshot.envelope.journeyId).toBe(t.scenarioId);
  });
});

describe('feat-0410 crosshairs.ignoreFile: the fixture gate reads the same ignore file as check --mfe', () => {
  const { mkdtempSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const file = (body: unknown) => { const f = join(mkdtempSync(join(tmpdir(), 'cx-pw-ignore-')), 'crosshairs.ignore.json'); writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body)); return f; };
  it('feat-0410:integration an active entry lets a passing test through, and the annotation counts it as ignored', async () => {
    const cx = session();
    const fp = crosshairsGate(cx.snapshot()).findings[0].fingerprint!;
    const i = testInfo();
    const r = await crosshairsTeardown([page()], 0, tags(), resolveOptions({ ignoreFile: file({ ignoreVersion: 1, scope: 'fleet', entries: [{ fingerprint: fp, level: 'yellow' }] }) }), i);
    expect(r).toMatchObject({ threw: false, failures: [] });
    expect(notes(i, 'crosshairs')[0]).toContain(`1 ignored (${fp})`); // counted, never silently missing
  });
  it('feat-0410:fallback,input a missing or invalid ignore file fails the gate instead of hiding findings', async () => {
    session();
    await expect(crosshairsTeardown([page()], 0, tags(), resolveOptions({ ignoreFile: '/nope/crosshairs.ignore.json' }), testInfo())).rejects.toThrow(/crosshairs.ignoreFile \/nope\/crosshairs.ignore.json: not found/);
    await expect(crosshairsTeardown([page()], 0, tags(), resolveOptions({ ignoreFile: file('{"ignoreVersion":1,"scope":"fleet","entries":[{"fingerprint":"fp-1","level":"red"}]}') }), testInfo())).rejects.toThrow(/invalid ignore file/);
    await expect(crosshairsTeardown([page()], 0, tags(), resolveOptions({ mfe: 'checkout', ignoreFile: file({ ignoreVersion: 1, scope: 'cart', entries: [] }) }), testInfo())).rejects.toThrow(/the ignore file is for cart, not checkout/);
    await expect(crosshairsTeardown([page()], 0, tags(), resolveOptions({ ignoreFile: file({ ignoreVersion: 1, scope: 'checkout', entries: [] }) }), testInfo())).rejects.toThrow(/the ignore file is for checkout, not the whole fleet/);
  });
});
