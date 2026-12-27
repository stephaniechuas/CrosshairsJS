import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, snapshot, gotoRoute, crosshairsAfterEach, ARTIFACT_DIR, violations } from '../support/crosshairs';

test.afterEach(crosshairsAfterEach);

test.describe('0.5.0: identity, health and registries in Chromium', () => {
  test('feat-0012:happy feat-0013:happy feat-0205:happy every snapshot carries the envelope and start/latest health; all four MFEs are stamped by plugin 0.5.0', async ({ page }) => {
    await gotoRoute(page, 'both');
    const s = await snapshot(page);
    expect(s.schemaVersion).toBe(2);
    expect(s.envelope).toMatchObject({ sessionId: expect.stringMatching(/^s-/), seq: s.seq, instance: { env: 'sit', runtimeVersion: '0.5.0', userAgentClass: 'chromium' } });
    expect(s.health.start).toMatchObject({ phase: 'start', bootStatus: { status: 'installed', bootPhase: 'pre-mount' } });
    expect(s.health.latest.hookCoverage).toMatchObject({ 'Storage.setItem': 'installed', 'Cache.put': 'installed', 'History.pushState': 'installed' });
    const reg = s.registries as any;
    const stamps = Object.fromEntries(reg.attribution.entries.map((e: any) => [e.mfe, `${e.status}@${e.pluginVersion}`]));
    expect(stamps).toMatchObject({ host: 'ok@0.5.0', 'remote-react': 'ok@0.5.0', 'remote-angular': 'ok@0.5.0', 'remote-wishlist': 'ok@0.5.0' });
    expect(s.compliance.filter((c) => !c.isolatedFrame).every((c) => c.stamp === 'stamped' && c.manifest === 'present')).toBe(true);
    expect(s.detected.map((d) => d.name)).toEqual(expect.arrayContaining(['zone.js', 'module-federation-runtime']));
  });

  test('feat-0205:happy a remote that skipped the build plugin is a compliance finding, and its writes are unknown with cause untagged-mfe', async ({ page }) => {
    await gotoRoute(page, 'home');
    await page.evaluate(() => { location.hash = '#/legacy'; });
    await expect(page.getByTestId('lg-banner')).toBeVisible();
    await page.getByTestId('lg-write').click();
    const s = await snapshot(page);
    expect(s.compliance.find((c) => c.mfe === 'remote-legacy')).toMatchObject({ stamp: 'unstamped', manifest: 'missing', loaded: true });
    expect(violations(s, 'unstamped-remote')[0]).toMatchObject({ mfe: 'remote-legacy', escalationOwner: 'team-platform', card: 'yellow' });
    const w = s.trail.find((e) => e.resource === 'storage::local::legacy:seen')!;
    expect(w).toMatchObject({ mfe: null, attributionConfidence: 'unknown', unknownCause: 'untagged-mfe' });
  });

  test('feat-0013:happy console health summary at session start, opt-in in SIT (?crosshairs-console=1)', async ({ page }) => {
    const lines: string[] = [];
    page.on('console', (m) => lines.push(m.text()));
    await page.goto('/?crosshairs-console=1');
    await expect(page.getByTestId('route')).toBeVisible();
    await expect.poll(() => lines.some((l) => /^\[crosshairs\] session start · s-[0-9a-f]+ · boot installed \(pre-mount\)/.test(l))).toBe(true);
    const n = lines.length;
    await page.goto('/');
    await expect(page.getByTestId('route')).toBeVisible();
    expect(lines.slice(n).some((l) => l.startsWith('[crosshairs] session start'))).toBe(false); // off by default in SIT
  });

  test('feat-0019:input crosshairs:v1 bridge accepts wire v1 and v2 frames, counts the rest', async ({ page }) => {
    await gotoRoute(page, 'home');
    await page.getByTestId('host-open-frames').click();
    await expect.poll(async () => ((await snapshot(page)).registries as any).bridge.accepted).toBeGreaterThanOrEqual(3);
    const s = await snapshot(page);
    expect(s.trail.find((e) => e.resource === 'storage::local::frame:v2')).toMatchObject({ frameSeq: 4, isolatedFrame: true });
    const b = (s.registries as any).bridge;
    expect(b.droppedBy.origin).toBeGreaterThan(0);
    expect(b.droppedBy.seq).toBeGreaterThan(0);
  });
});

test.describe('0.5.0: flush lifecycle, logout and kill switch', () => {
  test('feat-0403:order logout drains first, then rotates the session and clears its context', async ({ page }) => {
    const flushes: string[] = [];
    page.on('request', (r) => { if (r.url().endsWith('/__crosshairs/flush')) flushes.push(r.url()); });
    await gotoRoute(page, 'react');
    const before = (await snapshot(page)).envelope.sessionId;
    await page.getByTestId('host-logout').click();
    await expect(page.getByTestId('route')).toContainText('logged out');
    const s = await snapshot(page);
    expect(s.envelope.sessionId).not.toBe(before);
    expect(flushes.length).toBeGreaterThan(0);
    expect(s.trail.some((e) => e.kind === 'lifecycle' && e.op === 'session-start')).toBe(true);
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('crosshairs:session')!).sessionId)).toBe(s.envelope.sessionId);
  });

  test('feat-0403:happy feat-0015:happy route changes flush to the dev middleware, which keeps per-session history', async ({ page }) => {
    await gotoRoute(page, 'react');
    const sid = (await snapshot(page)).envelope.sessionId;
    await gotoRoute(page, 'wishlist');
    await expect.poll(() => {
      try { return JSON.parse(readFileSync(join(ARTIFACT_DIR, 'index.json'), 'utf8')).sessions.some((x: any) => x.sessionId === sid && x.eventsPersisted > 0); } catch { return false; }
    }).toBe(true);
    const flushes = (await snapshot(page)).flushes;
    expect(flushes.byReason.route).toBeGreaterThan(0);
  });

  test('feat-0403:order pagehide: the end-of-session health report reaches the sink by beacon', async ({ page }) => {
    await gotoRoute(page, 'react');
    const s = await snapshot(page);
    await page.goto('about:blank');
    await expect.poll(() => {
      try {
        const ix = JSON.parse(readFileSync(join(ARTIFACT_DIR, 'index.json'), 'utf8'));
        const e = ix.sessions.find((x: any) => x.sessionId === s.envelope.sessionId && x.instanceId === s.envelope.instance.instanceId);
        return e ? JSON.parse(readFileSync(join(ARTIFACT_DIR, e.file), 'utf8')).health.latest.phase : null;
      } catch { return null; }
    }, { timeout: 5000 }).toBe('end');
  });

  test('feat-0009:happy kill switch in localStorage: nothing installs, the app works', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('crosshairs:kill', '1'));
    await gotoRoute(page, 'both');
    expect(await page.evaluate(() => ({ cx: typeof (window as any).__CROSSHAIRS__, native: Function.prototype.toString.call(Storage.prototype.setItem).includes('[native code]') }))).toEqual({ cx: 'undefined', native: true });
  });

  test('feat-0009:happy remote kill flag: disables at runtime without a redeploy, status says why', async ({ page }) => {
    await page.route('**/crosshairs-flag.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ disabled: true, reason: 'release 42 rollback' }) }));
    await page.goto('/');
    await expect.poll(() => page.evaluate(() => (window as any).__CROSSHAIRS__?.status().bootStatus)).toBe('killed');
    await gotoRoute(page, 'react');
    const native = await page.evaluate(() => Function.prototype.toString.call(Storage.prototype.setItem).includes('[native code]'));
    expect(native).toBe(true);
    expect(await page.evaluate(() => (window as any).__CROSSHAIRS__.health().bootStatus.killedReason)).toBe('remote flag: release 42 rollback');
  });
});

test('feat-0013:happy budgets are measured in the browser and stay inside the configured numbers', async ({ page }) => {
  await gotoRoute(page, 'both');
  for (let i = 0; i < 5; i++) { await page.getByTestId('rr-save-prefs').click(); }
  const h = (await snapshot(page)).health.latest;
  expect(h.hookLatency.samples).toBeGreaterThan(20);
  expect(h.hookLatency.p50).toBeLessThanOrEqual(h.hookLatency.budgetP50);
  expect(h.hookLatency.p95).toBeLessThanOrEqual(h.hookLatency.budgetP95);
  expect(h.memory.budgetExceeded).toBe(false);
  expect(h.droppedEvents.total).toBe(0);
  expect(existsSync(ARTIFACT_DIR)).toBe(true);
});
