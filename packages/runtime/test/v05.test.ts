// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import {
  boot, getCrosshairs, checkCrosshairsInvariants, crosshairsGate, migrateArtifact, fingerprint, PolicyRegistry, Transport, cleanSinkHeaders,
  configureRedaction, isSensitiveKey, previewValue, redactionCounters, resetRedactionCounters, validateManifest, killSwitchEngaged,
  TRAIL_CAPACITY, RUNTIME_VERSION, sha1Hex,
} from '../src/index.js';
import type { Crosshairs } from '../src/collector.js';
import type { FnMeta } from '../src/types.js';

const manifests = [
  { mfe: 'remote-react', ownerTeam: 'team-cart', approved: { read: ['storage::local::shared:*'], write: ['storage::local::rr:*', 'storage::local::shared:prefs'] } },
  { mfe: 'remote-angular', ownerTeam: 'team-checkout', approved: { read: ['storage::local::shared:*'], write: ['storage::local::shared:prefs'] }, escalation: { owner: 'checkout-leads' } },
];
const meta = (mfe: string, symbol: string, extra: Partial<FnMeta> = {}): FnMeta => ({ mfe, file: `src/${symbol}.ts`, line: 1, symbol, ...extra });
const tick = (ms = 5) => new Promise<void>((r) => window.setTimeout(r, ms));
let cx: Crosshairs;

afterEach(() => { getCrosshairs()?.reset(); sessionStorage.clear(); localStorage.clear(); delete (window as any).__CROSSHAIRS_KILL__; delete (window as any).__CROSSHAIRS_STAMPS__; configureRedaction({}); });

describe('identity envelope (§3)', () => {
  beforeEach(() => { cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false })!; });
  it('feat-0012:happy stamps snapshot, incident and health with the same session, journey and seq', () => {
    localStorage.setItem('rr:a', '1');
    let err: unknown; try { cx.wrapFn(() => { throw new TypeError('x'); }, meta('remote-react', 'boom'))(); } catch (e) { err = e; }
    const inc = cx.reportError(err, { source: 'manual' })!;
    const s = cx.snapshot();
    expect(s.schemaVersion).toBe(2);
    expect(s.envelope).toMatchObject({ sessionId: expect.stringMatching(/^s-[0-9a-f]{16}$/), journeyId: expect.stringMatching(/^auto-/), seq: s.seq });
    expect(s.envelope.instance).toMatchObject({ instanceId: expect.stringMatching(/^i-/), loadIndex: 1, env: 'sit', runtimeVersion: RUNTIME_VERSION, userAgentClass: 'jsdom' });
    expect(inc.envelope.sessionId).toBe(s.envelope.sessionId);
    expect(inc.incidentId).toMatch(new RegExp(`^inc-\\d{4}-${s.envelope.sessionId.slice(2, 10)}$`));
    expect(s.health.latest.envelope.sessionId).toBe(s.envelope.sessionId);
    // Hook-latency budgets are asserted in the browser suite; jsdom timings under load are noise.
    expect(checkCrosshairsInvariants(s, { incident: inc, tolerate: { budgetExceeded: true } }).failures).toEqual([]);
  });
  it('feat-0012:happy,order sessionId is per tab (sessionStorage) and survives a reload; journey and correlation are settable', () => {
    const sid = cx.envelope().sessionId;
    expect(JSON.parse(sessionStorage.getItem('crosshairs:session')!)).toEqual({ sessionId: sid, loadIndex: 1 });
    cx.reset();
    const again = boot({ env: 'sit', activate: true, console: false })!;
    expect(again.envelope().sessionId).toBe(sid);
    expect(again.envelope().instance.loadIndex).toBe(2);
    expect(again.setJourney('checkout-happy-path')).toBe(true);
    expect(again.setJourney('bad journey with spaces')).toBe(false);
    again.setCorrelation({ rumSessionId: 'abc-123', 'bad key!': 'x' });
    expect(again.envelope()).toMatchObject({ journeyId: 'checkout-happy-path', correlation: { rumSessionId: 'abc-123' } });
    // Crosshairs' own sessionStorage bookkeeping is never recorded as an app write.
    expect(again.snapshot().trail.some((e) => e.resource === 'storage::session::crosshairs:session')).toBe(false);
  });
});

describe('ring buffer, drops and watermark (§3, §4, §5)', () => {
  it('feat-0008:happy,order holds 512 events (FIFO); evictions after an export are not drops, evictions before one are', () => {
    cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false, coalesce: { perSecond: 0 } })!;
    expect(TRAIL_CAPACITY).toBe(512);
    for (let i = 0; i < 400; i++) cx.wrapFn(() => localStorage.setItem('rr:k', String(i)), meta('remote-react', 'w'))();
    cx.snapshot(); // export point
    for (let i = 0; i < 400; i++) cx.wrapFn(() => localStorage.setItem('rr:k', String(i)), meta('remote-react', 'w'))();
    let s = cx.snapshot();
    expect(s.trail.length).toBe(512);
    expect(s.trail[0].seq).toBeLessThan(s.trail[511].seq); // oldest first
    expect(s.trailTruncated).toBe(true);
    expect(s.trailDropped).toBeGreaterThan(0);
    expect(s.health.latest.droppedEvents.ringOverflow).toBe(0);
    for (let i = 0; i < 700; i++) cx.wrapFn(() => localStorage.setItem('rr:k', String(i)), meta('remote-react', 'w'))();
    s = cx.snapshot();
    expect(s.health.latest.droppedEvents.ringOverflow).toBeGreaterThan(0);
    expect(s.health.latest.degraded).toBe(true);
    expect(checkCrosshairsInvariants(s).failures.join('\n')).toMatch(/collector dropped/);
    expect(checkCrosshairsInvariants(s, { tolerate: { droppedEvents: true, degraded: true } }).failures).toEqual([]);
  });
  it('feat-0403:happy a watermark flush to a sink keeps a long session lossless', async () => {
    const posted: any[] = [];
    const fetchMock = vi.fn(async (url: string, init: any) => { posted.push({ url, body: JSON.parse(init.body) }); return new Response('{}', { status: 200 }); });
    (window as any).fetch = fetchMock;
    cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false, sinkUrl: '/__crosshairs', coalesce: { perSecond: 0 } })!;
    for (let r = 0; r < 6; r++) {
      for (let i = 0; i < 250; i++) cx.wrapFn(() => localStorage.setItem('rr:k', String(i)), meta('remote-react', 'w'))();
      await tick(20);
    }
    const s = cx.snapshot();
    expect(s.flushes.byReason.watermark).toBeGreaterThan(0);
    expect(s.health.latest.droppedEvents.total).toBe(0);
    expect(posted.every((p) => p.url === '/__crosshairs/flush' && p.body.schemaVersion === 2)).toBe(true);
    delete (window as any).fetch;
  });
});

describe('health report (§4)', () => {
  it('feat-0013:happy start and latest reports carry boot status, per-seam coverage, budgets and redaction counts', () => {
    resetRedactionCounters();
    cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false })!;
    localStorage.setItem('api_key', 'CANARY-k');
    const s = cx.snapshot();
    expect(s.health.start.phase).toBe('start');
    expect(s.health.start.bootStatus).toMatchObject({ status: 'installed', bootPhase: 'pre-mount' });
    expect(s.health.latest.hookCoverage['Storage.setItem']).toBe('installed');
    // jsdom has no Worker/BroadcastChannel/CacheStorage: those seams are reported, not silently missing.
    expect(['unavailable', 'skipped']).toContain(s.health.latest.hookCoverage['Worker.postMessage']);
    expect(s.health.latest.redactionRemovals.record.removed).toBeGreaterThan(0);
    expect(s.health.latest.hookLatency).toMatchObject({ budgetP50: 0.5, budgetP95: 3 });
    expect(s.health.latest.attributionUnknown.total).toBeGreaterThan(0);
    expect(s.health.latest.attributionUnknown.byCause['async-boundary']).toBeGreaterThan(0);
  });
  it('feat-0013:fallback console summary once per boundary, console.warn when degraded, and nothing when console is off', () => {
    const info = vi.spyOn(console, 'groupCollapsed').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined); vi.spyOn(console, 'table').mockImplementation(() => undefined); vi.spyOn(console, 'groupEnd').mockImplementation(() => undefined);
    cx = boot({ env: 'dev', activate: true, manifests, autoFlush: false, thresholds: { droppedEvents: -1 } })!;
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0][0])).toMatch(/^\[crosshairs\] session start · s-/);
    expect(warn.mock.calls.some((c) => /DEGRADED/.test(String(c[0])))).toBe(true);
    cx.endSession('pagehide'); cx.endSession('visibilitychange');
    expect(info).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });
  it('feat-0403:order end of session: final drain by beacon, reported as unconfirmed', () => {
    const beacon = vi.fn(() => true);
    (navigator as any).sendBeacon = beacon;
    (window as any).fetch = vi.fn(async () => new Response('{}'));
    cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false, sinkUrl: '/__crosshairs' })!;
    const h = cx.endSession('pagehide')!;
    expect(beacon).toHaveBeenCalledWith('/__crosshairs/flush', expect.any(Blob));
    expect(h.phase).toBe('end');
    expect(h.queueDepth).toMatchObject({ drainMethod: 'beacon', drainConfirmed: false });
    delete (navigator as any).sendBeacon; delete (window as any).fetch;
  });
});

describe('policy, fingerprints and governance (§3, §6, §11)', () => {
  beforeEach(() => { cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false })!; });
  it('feat-0011:happy feat-0017:happy every violation has a fingerprint stable across sessions, a policy mode and an escalation owner', () => {
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ c: 1 })), meta('remote-angular', 'a'))();
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ c: 2 })), meta('remote-react', 'b'))();
    const v = cx.snapshot().governanceViolationsByResource['storage::local::shared:prefs'].find((x) => x.rule === 'cross-mfe-clobber')!;
    expect(v.fingerprint).toBe(fingerprint({ rule: 'cross-mfe-clobber', resource: 'storage::local::shared:prefs', writer: 'remote-react', subKey: 'c' }));
    expect(v).toMatchObject({ policyMode: 'report', escalationOwner: 'team-cart' });
    cx.wrapFn(() => localStorage.setItem('rr:x', '1'), meta('remote-angular', 'c'))();
    const u = cx.snapshot().governanceViolationsByResource['storage::local::rr:x'][0];
    expect(u.escalationOwner).toBe('checkout-leads'); // manifest escalation.owner
  });
  it('feat-0101:happy feat-0011:happy a causal-chain finding is fingerprinted and escalated to the writer, not the crashing victim', () => {
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: { symbol: 'S$' } })), meta('remote-angular', 'init'))();
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: 'USD' })), meta('remote-react', 'save'))();
    let err: unknown;
    try { cx.wrapFn(() => JSON.parse(localStorage.getItem('shared:prefs')!).currency.symbol.toUpperCase(), meta('remote-angular', 'total'))(); } catch (e) { err = e; }
    cx.reportError(err, { mfe: 'remote-angular' });
    const all = Object.values(cx.snapshot().governanceViolationsByResource).flat();
    const red = all.find((x) => x.rule === 'causal-chain');
    expect(red).toBeDefined();
    if (!red) return;
    expect(red.previousWriter).toBe('remote-react');
    expect(red.fingerprint).toBe(fingerprint({ rule: 'causal-chain', resource: red.resource, writer: 'remote-react', subKey: red.subKey ?? null }));
    expect(red.escalationOwner).toBe('team-cart');
  });
  it('feat-0002:integration the checkpoint diff ignores Module Federation containers and framework globals', () => {
    const w = window as any;
    w.remote_thing = { init: () => undefined, get: () => undefined }; w.chunk_remote_thing = []; w.ngDevMode = {}; w.appState = { a: 1 };
    cx.checkpoint('test');
    const flagged = JSON.stringify(cx.snapshot().trail);
    expect(flagged).not.toContain('remote_thing'); expect(flagged).not.toContain('ngDevMode');
    expect(flagged).toContain('appState');
    delete w.remote_thing; delete w.chunk_remote_thing; delete w.ngDevMode; delete w.appState;
  });
  it('feat-0017:input policy overrides are validated; unknown rules and modes are ignored', () => {
    const p = new PolicyRegistry({ rules: { 'undeclared-read': { modes: { sit: 'observe' } }, nope: { card: 'red' } as any, 'zombie-write': { modes: { sit: 'enforce' as any } }, 'retained-handle': { modes: { dev: 'warn', sit: 'observe' } } } });
    expect(p.mode('undeclared-read', 'sit')).toBe('observe');
    expect(p.mode('zombie-write', 'sit')).toBe('report');
    expect(p.mode('retained-handle', 'dev')).toBe('warn');
    expect(p.mode('retained-handle', 'sit')).toBe('observe');
    expect(p.card('retained-handle', 'red')).toBe('yellow');
    expect(p.get('esm-singleton-bleed')).toMatchObject({ card: 'yellow', modes: { dev: 'report', sit: 'report' } });
    expect(p.get('global-delete')).toMatchObject({ card: 'info', modes: { dev: 'report', sit: 'report' } });
    expect(p.get('layout-zindex-budget')).toMatchObject({ card: 'yellow', modes: { dev: 'report', sit: 'report' } });
    expect(p.get('nope')).toBeUndefined();
  });
  it('feat-0011:input fingerprint ignores the function and the "$" sub-key', () => {
    expect(fingerprint({ rule: 'r', resource: 'x', writer: 'm', subKey: '$' })).toBe(fingerprint({ rule: 'r', resource: 'x', writer: 'm' }));
    expect(fingerprint({ rule: 'r', resource: 'x', writer: 'm' })).toMatch(/^fp-[0-9a-f]{12}$/);
  });
});

describe('registries, stamps and compliance (§2, §6)', () => {
  it('feat-0205:order,input pending stamps from modules evaluated before boot are drained; legacy and unsupported stamps are classified', () => {
    (window as any).__CROSSHAIRS_STAMPS__ = [{ mfe: 'host', ownerTeam: 'team-platform', buildId: 'h1', sv: 1, pv: '0.5.0' }];
    cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false })!;
    (window as any).__CROSSHAIRS_STAMPS__.push({ mfe: 'remote-react', ownerTeam: 'team-cart', buildId: 'rr', sv: 1, pv: '0.5.0' });
    cx.wrapFn(() => 1, meta('remote-old', 'f', { ownerTeam: 'team-old', buildId: 'o1' }))();
    (window as any).__CROSSHAIRS_STAMPS__.push({ mfe: 'remote-future', sv: 9, pv: '9.0.0' }, { mfe: 42 } as any);
    const reg = cx.snapshot().registries as any;
    const st = Object.fromEntries(reg.attribution.entries.map((e: any) => [e.mfe, e.status]));
    expect(st).toEqual({ host: 'ok', 'remote-react': 'ok', 'remote-old': 'legacy', 'remote-future': 'unsupported' });
    expect(reg.version).toBe(1);
    expect(reg.policy.rules.length).toBeGreaterThan(10);
  });
  it('feat-0205:happy a remote whose code ran without stamps is a compliance finding, distinct from a coverage limitation', () => {
    cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false })!;
    const container = { init: () => undefined, get: () => () => ({}) };
    cx.attachRemote({ mfe: 'remote-unstamped', entryUrl: 'http://localhost:4199/remoteEntry.js', container });
    container.get('./x');
    const s = cx.snapshot();
    expect(s.compliance.find((c) => c.mfe === 'remote-unstamped')).toMatchObject({ stamp: 'unstamped', manifest: 'missing', loaded: true });
    const v = s.governanceViolationsByResource['remote::remote-unstamped'][0];
    expect(v).toMatchObject({ rule: 'unstamped-remote', card: 'yellow', escalationOwner: 'team-platform' });
  });
  it('feat-0010:input manifests are validated: invalid ones are rejected with a reason, bad entries dropped', () => {
    cx = boot({ env: 'sit', activate: true, autoFlush: false, console: false })!;
    expect(cx.registerManifest({ mfe: 'x' } as any)).toBe(false);
    expect(cx.registerManifest({ mfe: 'ok', ownerTeam: 't', approved: { write: ['a', 3 as any] }, watchGlobals: ['__X__', 'bad name'] })).toBe(true);
    const reg = cx.snapshot().registries as any;
    expect(reg.contracts.errors.join(' ')).toMatch(/no ownerTeam.*1 invalid approved.write entry dropped/s);
    expect(validateManifest({ mfe: 'm', ownerTeam: 't', manifestVersion: 2 }, () => undefined)).toMatchObject({ manifestVersion: 2 });
  });
  it('feat-0018:happy adapters are a versioned registry: same name with a higher version swaps in', () => {
    cx = boot({ env: 'sit', activate: true, autoFlush: false, console: false })!;
    expect(cx.registerAdapter({ name: 'react', version: '1.0.0', resolveOwner: () => null })).toBe(true);
    expect(cx.registerAdapter({ name: 'react', version: '0.9.0' })).toBe(false);
    expect(cx.registerAdapter({ name: 'react', version: '1.1.0', resolveOwner: () => ({ component: 'X' }) })).toBe(true);
    expect(cx.registerAdapter({ name: 'bad', resolveOwner: 'nope' as any })).toBe(false);
    expect((cx.snapshot().registries as any).adapters).toEqual([{ name: 'react', version: '1.1.0', resolveOwner: true, resolveFromDom: false, summarizeFirstError: false }]);
  });
});

describe('kill switch, circuit breaker and fault isolation (§2, §6)', () => {
  it('feat-0009:happy kill switch before boot: nothing installed', () => {
    const pristine = Storage.prototype.setItem;
    (window as any).__CROSSHAIRS_KILL__ = true;
    expect(killSwitchEngaged()).toBe('window.__CROSSHAIRS_KILL__');
    expect(boot({ env: 'sit', activate: true, console: false })).toBeNull();
    expect(Storage.prototype.setItem).toBe(pristine);
  });
  it('feat-0009:order kill() at runtime restores hooks, stops sinks and keeps status readable', () => {
    const pristine = Storage.prototype.setItem;
    cx = boot({ env: 'sit', activate: true, autoFlush: false, console: false, sinkUrl: '/__crosshairs' })!;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    cx.kill('platform incident 42');
    expect(Storage.prototype.setItem).toBe(pristine);
    const st = cx.status() as any;
    expect(st).toMatchObject({ active: false, bootStatus: 'killed' });
    expect(st.sinks[0].state).toBe('disabled');
    vi.restoreAllMocks();
  });
  it('feat-0009:happy,input remote kill flag (validated) disables after boot; anything but disabled:true is ignored', async () => {
    (window as any).fetch = vi.fn(async (u: string) => new Response(JSON.stringify(u.includes('on') ? { disabled: true, reason: 'bad release' } : { disabled: 'yes' })));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    cx = boot({ env: 'sit', activate: true, autoFlush: false, console: false, killSwitch: { url: '/flag-off' } })!;
    await tick(10);
    expect(cx.active).toBe(true);
    cx.reset();
    cx = boot({ env: 'sit', activate: true, autoFlush: false, console: false, killSwitch: { url: '/flag-on' } })!;
    await tick(10);
    expect(cx.active).toBe(false);
    expect(cx.health().bootStatus).toMatchObject({ status: 'killed', killedReason: 'remote flag: bad release' });
    delete (window as any).fetch; vi.restoreAllMocks();
  });
  it('feat-0009:fallback a seam family that keeps faulting is tripped (restored) while the app keeps working', () => {
    const pristine = Storage.prototype.setItem;
    cx = boot({ env: 'sit', activate: true, autoFlush: false, console: false })!;
    cx.__debug.injectHookFault('storage');
    for (let i = 0; i < 30; i++) localStorage.setItem('rr:f', String(i));
    expect(localStorage.getItem('rr:f')).toBe('29');
    expect(Storage.prototype.setItem).toBe(pristine);
    cx.__debug.clearFaults();
    const h = cx.health();
    expect(h.hookCoverage['Storage.setItem']).toBe('tripped');
    expect(h.hookCoverageChanges.tripped).toContain('Storage.setItem');
  });
  it('feat-0004:input recursion beyond maxStackDepth runs untracked instead of growing the stack', () => {
    cx = boot({ env: 'sit', activate: true, autoFlush: false, console: false, maxStackDepth: 16 })!;
    const rec: (n: number) => number = cx.wrapFn((n: number): number => (n <= 0 ? 0 : 1 + rec(n - 1)), meta('remote-react', 'rec'));
    expect(rec(40)).toBe(40);
    expect((cx.snapshot().registries as any).budgets.stackOverflowSkips).toBeGreaterThan(0);
  });
});

describe('logout drain and session rotation (§5)', () => {
  it('feat-0403:order,fallback feat-0012:order fix-0401:fallback drains, then rotates sessionId and clears session context; never blocks past maxWaitMs', async () => {
    (window as any).fetch = vi.fn(() => new Promise(() => undefined)); // a sink that never answers
    cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false, sinkUrl: '/__crosshairs', correlation: { rum: 'r1' } })!;
    localStorage.setItem('rr:a', '1');
    const before = cx.envelope().sessionId;
    const t0 = Date.now();
    const r = await cx.logout({ maxWaitMs: 100 });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r).toMatchObject({ drained: false, previousSessionId: before });
    expect(r.sessionId).not.toBe(before);
    const s = cx.snapshot();
    expect(s.envelope.correlation).toBeUndefined();
    expect(s.trail.some((e) => e.resource === 'storage::local::rr:a')).toBe(false);
    expect(JSON.parse(sessionStorage.getItem('crosshairs:session')!).sessionId).toBe(r.sessionId);
    delete (window as any).fetch;
  });
});

describe('transport and egress (§5, §8)', () => {
  const deps = (fetchImpl: any, env: any = 'sit') => ({ fetch: fetchImpl, setTimeout: (cb: () => void, ms: number) => setTimeout(cb, Math.min(ms, 5)), clearTimeout: (h: any) => clearTimeout(h), origin: 'http://localhost:4100', env });
  it('feat-0014:input external and UAT sinks need optIn plus a named approver; blocked sinks are never called', async () => {
    const f = vi.fn(async () => new Response('{}'));
    const t = new Transport(deps(f));
    expect(t.register({ name: 'apm', url: 'https://collector.example.com/x' }).state).toBe('blocked-egress');
    // Protocol-relative URLs resolve to another host, so they are external too (review feedback on 0.5.0).
    for (const url of ['//collector.example.com/path', '/\\collector.example.com/path']) {
      const s = t.register({ name: `pr-${url}`, url });
      expect(s).toMatchObject({ kind: 'external', state: 'blocked-egress' });
      expect(s.url).toBe('http://collector.example.com/path');
    }
    expect(t.register({ name: 'apm2', url: 'https://collector.example.com/y', optIn: true, approvedBy: 'Platform TL' }).state).toBe('enabled');
    expect(new Transport(deps(f, 'uat')).register({ name: 'dev', url: '/__crosshairs' }).state).toBe('blocked-egress');
    t.enqueue('flush', { a: 1 }, { id: '1', seq: 1, eventCount: 1 });
    await t.settle(500);
    expect(f.mock.calls.map((c: any) => c[0])).toEqual(['https://collector.example.com/y/flush']);
  });
  it('feat-0014:fallback classifies failures, retries transient ones, and counts undelivered payloads', async () => {
    let n = 0;
    const f = vi.fn(async () => { n++; if (n === 1) throw new TypeError('network down'); return new Response('{}', { status: 422 }); });
    const t = new Transport(deps(f));
    t.register({ name: 'dev', url: '/__crosshairs' });
    t.enqueue('incident', { a: 1 }, { id: 'i', seq: 1, eventCount: 3 });
    await t.settle(1000);
    expect(t.sinks[0]).toMatchObject({ failures: 2, undelivered: 1, lastErrorClass: 'schema-rejection' });
  });
  it('feat-0014:happy metadata-only sinks never receive value previews', async () => {
    const bodies: string[] = [];
    const t = new Transport(deps(vi.fn(async (_u: string, i: any) => { bodies.push(i.body); return new Response('{}'); })));
    t.register({ name: 'm', url: '/m', dataClass: 'metadata' });
    t.enqueue('flush', { trail: [{ seq: 1, resource: 'storage::local::x', before: 'old', after: 'new' }] }, { id: '1', seq: 1, eventCount: 1 });
    await t.settle(500);
    expect(bodies[0]).not.toContain('new');
    expect(JSON.parse(bodies[0]).trail[0]).toEqual({ resource: 'storage::local::x', seq: 1 });
  });
  it('feat-0014:happy,integration sends sink headers and credentials, refreshes the token each send, and keeps header values out of the registry', async () => {
    const inits: any[] = [];
    const t = new Transport(deps(vi.fn(async (_u: string, i: any) => { inits.push(i); return new Response('{}'); })));
    let n = 0;
    t.register({ name: 'gw', url: '/gw', credentials: 'include', headers: async () => ({ Authorization: `Bearer tok-${++n}`, 'Content-Type': 'text/plain', 'Bad Name': 'x', 'X-Evil': 'a\r\nb' }) });
    t.enqueue('flush', { a: 1 }, { id: '1', seq: 1, eventCount: 1 });
    t.enqueue('incident', { a: 2 }, { id: '2', seq: 2, eventCount: 1 });
    await t.settle(500);
    expect(inits.map((i) => i.headers.Authorization).sort()).toEqual(['Bearer tok-2', 'Bearer tok-3']); // tok-1 went to the registration call
    expect(inits[0].headers['content-type']).toBe('application/json');
    expect(Object.keys(inits[0].headers).sort()).toEqual(['Authorization', 'content-type']);
    expect(inits[0].credentials).toBe('include');
    expect(JSON.stringify(t.summary())).not.toContain('tok-');
  });
  it('feat-0014:fallback a header function that throws falls back to the last good headers', async () => {
    const inits: any[] = [];
    const t = new Transport(deps(vi.fn(async (_u: string, i: any) => { inits.push(i); return new Response('{}'); })));
    let fail = false;
    t.register({ name: 'gw', url: '/gw', headers: () => { if (fail) throw new Error('token service down'); return { Authorization: 'Bearer good' }; } });
    t.enqueue('flush', { a: 1 }, { id: '1', seq: 1, eventCount: 1 });
    await t.settle(500);
    fail = true;
    t.enqueue('flush', { a: 2 }, { id: '2', seq: 2, eventCount: 1 });
    await t.settle(500);
    expect(inits.map((i) => i.headers.Authorization)).toEqual(['Bearer good', 'Bearer good']);
  });
  it('feat-0403:order feat-0014:integration the final drain uses fetch keepalive with the headers when a sink has headers, because a beacon cannot carry them', () => {
    const calls: any[] = [];
    const beacon = vi.fn(() => true);
    const t = new Transport({ ...deps(vi.fn((u: string, i: any) => { calls.push([u, i]); return Promise.resolve(new Response('{}')); })), sendBeacon: beacon });
    t.register({ name: 'plain', url: '/plain' });
    t.register({ name: 'gw', url: '/gw', headers: () => ({ Authorization: 'Bearer tok' }) });
    t.finalDrain('flush', { a: 1 });
    expect(beacon).toHaveBeenCalledTimes(1);
    expect((beacon.mock.calls[0] as any)[0]).toBe('/plain/flush');
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('/gw/flush');
    expect(calls[0][1]).toMatchObject({ keepalive: true, headers: { Authorization: 'Bearer tok', 'content-type': 'application/json' } });
  });
  it('feat-0014:fallback,order a stuck header function times out after timeoutMs, so it never holds a delivery slot, and nothing is sent without a token', async () => {
    const f = vi.fn(async () => new Response('{}'));
    const t = new Transport(deps(f));
    t.register({ name: 'gw', url: '/gw', timeoutMs: 20, headers: () => new Promise<Record<string, string>>(() => undefined) });
    t.register({ name: 'plain', url: '/plain' });
    t.enqueue('flush', { a: 1 }, { id: '1', seq: 1, eventCount: 1 });
    expect(await t.settle(3000)).toBe(true);
    expect(f.mock.calls.map((c: any) => c[0])).toEqual(['/plain/flush']);
    expect(t.sinks[0]).toMatchObject({ undelivered: 1, lastErrorClass: 'auth' });
  });
  it('feat-0014:fallback a 401 or 403 is an auth error, retried only when the header function returns a different token', async () => {
    const seen: string[] = [];
    const f = vi.fn(async (_u: string, i: any) => { seen.push(i.headers.Authorization); return new Response('{}', { status: i.headers.Authorization === 'Bearer fresh' ? 200 : 401 }); });
    const fixed = new Transport(deps(f));
    fixed.register({ name: 'gw', url: '/gw', headers: { Authorization: 'Bearer old' } });
    fixed.enqueue('flush', { a: 1 }, { id: '1', seq: 1, eventCount: 1 });
    await fixed.settle(2000);
    expect(seen).toEqual(['Bearer old']);
    expect(fixed.sinks[0]).toMatchObject({ undelivered: 1, lastErrorClass: 'auth' });
    seen.length = 0;
    let calls = 0;
    const same = new Transport(deps(f));
    same.register({ name: 'gw', url: '/gw', headers: () => { calls++; return { Authorization: 'Bearer old' }; } });
    same.enqueue('flush', { a: 1 }, { id: '1', seq: 1, eventCount: 1 });
    await same.settle(2000);
    expect(seen).toEqual(['Bearer old']);
    expect(calls).toBeGreaterThan(1);
    expect(same.sinks[0]).toMatchObject({ sent: 0, undelivered: 1 });
    seen.length = 0;
    let n = 0;
    const refreshed = new Transport(deps(f));
    refreshed.register({ name: 'gw', url: '/gw', headers: () => ({ Authorization: ++n >= 3 ? 'Bearer fresh' : 'Bearer old' }) });
    refreshed.enqueue('flush', { a: 1 }, { id: '1', seq: 1, eventCount: 1 });
    await refreshed.settle(2000);
    expect(seen).toEqual(['Bearer old', 'Bearer fresh']);
    expect(refreshed.sinks[0]).toMatchObject({ sent: 1, undelivered: 0 });
  });
  it('feat-0014:integration never follows a redirect, so a gateway that sends an expired session to sign-in is an auth failure, not a send', async () => {
    const inits: any[] = [];
    const t = new Transport(deps(vi.fn(async (_u: string, i: any) => { inits.push(i); return { ok: false, status: 0, type: 'opaqueredirect' } as any; })));
    t.register({ name: 'gw', url: '/gw', headers: { Authorization: 'Bearer old' } });
    t.enqueue('flush', { a: 1 }, { id: '1', seq: 1, eventCount: 1 });
    await t.settle(2000);
    expect(inits[0].redirect).toBe('manual');
    expect(t.sinks[0]).toMatchObject({ sent: 0, undelivered: 1, lastErrorClass: 'auth' });
  });
  it('feat-0014:order feat-0403:order the final drain uses async headers cached at registration, and skips a sink that has no token yet', async () => {
    const calls: any[] = [];
    const t = new Transport({ ...deps(vi.fn((u: string, i: any) => { calls.push([u, i]); return Promise.resolve(new Response('{}')); })), sendBeacon: vi.fn(() => true) });
    t.register({ name: 'gw', url: '/gw', headers: async () => ({ Authorization: 'Bearer cached' }) });
    t.register({ name: 'down', url: '/down', headers: async () => { throw new Error('token service down'); } });
    await new Promise((r) => setTimeout(r, 0));
    t.finalDrain('flush', { a: 1 });
    expect(calls.map((c) => c[0])).toEqual(['/gw/flush']);
    expect(calls[0][1].headers.Authorization).toBe('Bearer cached');
    expect(t.sinks[1]).toMatchObject({ sent: 0, undelivered: 1, lastErrorClass: 'auth' });
  });
  it('feat-0014:input the final drain counts bytes, not characters, against one budget shared by all sinks', () => {
    const calls: string[] = [];
    const beacon = vi.fn((u: string) => { calls.push(u); return true; });
    const t = new Transport({ ...deps(vi.fn((u: string) => { calls.push(u); return Promise.resolve(new Response('{}')); })), sendBeacon: beacon });
    t.register({ name: 'wide', url: '/wide' });
    t.finalDrain('flush', { s: '\u00e9'.repeat(35_000) }); // 35k characters, 70k bytes
    expect(calls).toEqual([]);
    expect(t.sinks[0]).toMatchObject({ undelivered: 1, lastErrorClass: 'payload-too-large' });
    const u = new Transport({ ...deps(vi.fn((url: string) => { calls.push(url); return Promise.resolve(new Response('{}')); })), sendBeacon: beacon });
    u.register({ name: 'a', url: '/a', headers: { Authorization: 'Bearer a' } });
    u.register({ name: 'b', url: '/b', headers: { Authorization: 'Bearer b' } });
    u.finalDrain('flush', { s: 'x'.repeat(35_000) });
    expect(calls).toEqual(['/a/flush']);
    expect(u.sinks[1]).toMatchObject({ undelivered: 1, lastErrorClass: 'payload-too-large' });
  });
  it('feat-0014:fallback the final drain counts a refused keepalive request as undelivered', async () => {
    const t = new Transport({ ...deps(vi.fn(() => Promise.reject(new TypeError('keepalive quota')))) });
    t.register({ name: 'gw', url: '/gw', headers: { Authorization: 'Bearer a' } });
    t.finalDrain('flush', { a: 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(t.sinks[0]).toMatchObject({ sent: 0, undelivered: 1, lastErrorClass: 'network' });
  });
  it('feat-0014:input credentials omit skips the beacon at the final drain, because a beacon always sends cookies', () => {
    const calls: any[] = [];
    const beacon = vi.fn(() => true);
    const t = new Transport({ ...deps(vi.fn((u: string, i: any) => { calls.push([u, i]); return Promise.resolve(new Response('{}')); })), sendBeacon: beacon });
    t.register({ name: 'nocookie', url: '/nocookie', credentials: 'omit' });
    t.finalDrain('flush', { a: 1 });
    expect(beacon).not.toHaveBeenCalled();
    expect(calls[0][1]).toMatchObject({ keepalive: true, credentials: 'omit' });
  });
  it('feat-0014:input drops header values that fetch would refuse: line breaks and characters outside Latin-1', () => {
    expect(cleanSinkHeaders({ A: 'na\u00efve', B: '\u65e5\u672c', C: 'a\tb', D: 'a\x01b' })).toEqual({ A: 'na\u00efve', C: 'a\tb' });
  });
  it('feat-0014:fallback bounded queue: the oldest payload is dropped and counted', () => {
    const t = new Transport(deps(vi.fn(() => new Promise(() => undefined))));
    t.register({ name: 'dev', url: '/__crosshairs' });
    for (let i = 0; i < 20; i++) t.enqueue('incident', { i }, { id: String(i), seq: i, eventCount: 2 });
    expect(t.queueOverflow).toBeGreaterThan(0);
    expect(t.queueOverflowEvents).toBe(t.queueOverflow * 2);
  });
});

describe('redaction policy registry (§3)', () => {
  it('feat-0007:input extends but never weakens the built-in policy', () => {
    configureRedaction({ name: 'platform-2026', sensitiveTokens: ['iban'], sensitivePairs: [['card', 'number']], benignKeys: ['password', 'token_count'] });
    expect(isSensitiveKey('customer_iban')).toBe(true);
    expect(isSensitiveKey('cardNumber')).toBe(true);
    expect(isSensitiveKey('password')).toBe(true); // a built-in token can't be allowlisted
    expect(isSensitiveKey('token_count')).toBe(false);
    resetRedactionCounters();
    expect(previewValue('iban', 'DE89')).toBe('[REDACTED]');
    expect(redactionCounters().record.removed).toBe(1);
  });
});

describe('bridge wire protocol v2 (§7)', () => {
  it('feat-0019:happy,input accepts v1 and v2, reads newer versions for known fields, rejects malformed envelopes and counts non-allowlisted origins', () => {
    cx = boot({ env: 'sit', activate: true, autoFlush: false, console: false, bridgeOrigins: ['http://frame.test'] })!;
    const f = document.createElement('iframe'); document.body.appendChild(f);
    const src = f.contentWindow!;
    const post = (origin: string, data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, origin, source: src }));
    post('http://frame.test', { protocol: 'crosshairs:v1', mfe: 'fw', seq: 1, payload: { kind: 'seam', op: 'write', resource: 'storage::local::fw:a', value: 'x' } });
    post('http://frame.test', { protocol: 'crosshairs:v1', v: 2, mfe: 'fw', seq: 2, payload: { kind: 'seam', op: 'write', resource: 'storage::local::fw:b', value: 'y' } });
    post('http://frame.test', { protocol: 'crosshairs:v1', v: 7, mfe: 'fw', seq: 3, extra: 1, payload: { kind: 'seam', op: 'write', resource: 'storage::local::fw:c' } });
    post('http://frame.test', { protocol: 'crosshairs:v1', v: 'two', mfe: 'fw', seq: 4 });
    post('http://frame.test', { protocol: 'crosshairs:v1', mfe: 'fw', seq: 5, payload: { kind: 'evil', resource: 'x' } });
    for (let i = 0; i < 10; i++) post('http://evil.test', { protocol: 'crosshairs:v1', mfe: 'fw', seq: 100 + i });
    const s = cx.snapshot();
    const b = (s.registries as any).bridge;
    expect(b).toMatchObject({ accepted: 3, mixedVersion: 1, droppedBy: { schema: 2, origin: 10 } });
    expect(s.trail.filter((e) => e.kind === 'lifecycle' && e.op === 'bridge-drop' && /origin/.test(e.note ?? '')).length).toBe(3);
    expect(s.trail.find((e) => e.resource === 'storage::local::fw:b')).toMatchObject({ frameSeq: 2, isolatedFrame: true, unknownCause: 'bridge-frame' });
  });
});

describe('migration from 0.2.0 artifacts (§3)', () => {
  it('feat-0016:happy schemaVersion 1 -> 2 with a deterministic synthesized envelope and fingerprints', () => {
    const v1 = { schemaVersion: 1, env: 'sit', seq: 3, bootPhase: 'pre-mount', zoneDetectedAtSeq: null, frozen: false, mfes: {}, remotes: [], trail: [{ seq: 1, t: 1, kind: 'storage', op: 'write', resource: 'storage::local::a', mfe: 'm', attributionConfidence: 'exact' }],
      lastWriterByResource: {}, governanceViolationsByResource: { 'storage::local::a': [{ card: 'yellow', rule: 'undeclared-write', resource: 'storage::local::a', seq: 1, t: 1, mfe: 'm', ownerTeam: 't' }] },
      cards: { info: 0, yellow: 1, red: 0 }, redCards: [], incident: null, instrumentationErrors: [], hooks: [{ target: 'Storage.setItem', state: 'installed' }], coverage: {}, profiler: {},
      telemetry: { hookLatencyMs: { p50: 0.01, p95: 0.1, samples: 3 }, memoryBytes: 100, budgets: { p50Ms: 0.5, p95Ms: 3, memoryBytes: 1e6 }, hookCalls: 3 } };
    const a = migrateArtifact(v1); const b = migrateArtifact(v1);
    expect(a.from).toBe(1); expect(a.to).toBe(2);
    expect(a.artifact).toEqual(b.artifact);
    expect(a.artifact.envelope.sessionId).toMatch(/^s-[0-9a-f]{16}$/);
    expect(a.artifact.trailCapacity).toBe(150);
    expect(a.artifact.governanceViolationsByResource['storage::local::a'][0].fingerprint).toMatch(/^fp-/);
    expect(a.artifact.migratedFrom.schemaVersion).toBe(1);
    expect(v1.schemaVersion).toBe(1); // input not mutated
    expect(migrateArtifact({ ...v1, schemaVersion: 9 }).notes[0]).toMatch(/newer than this reader/);
  });
});

describe('CI gate (§12, §13)', () => {
  it('feat-0305:happy,fallback fails on Yellow/Red for one MFE, honours allowlists, and fails degraded evidence unless tolerated', () => {
    cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, console: false })!;
    cx.wrapFn(() => localStorage.setItem('wl:x', '1'), meta('remote-react', 'w'))();
    cx.wrapFn(() => localStorage.setItem('zz:x', '1'), meta('remote-angular', 'w'))();
    const s = cx.snapshot();
    const mine = crosshairsGate(s, { mfe: 'remote-react' });
    expect(mine.ok).toBe(false);
    expect(mine.findings.map((f) => f.resource)).toEqual(['storage::local::wl:x']);
    expect(crosshairsGate(s, { mfe: 'remote-react', allowFingerprints: [mine.findings[0].fingerprint!], tolerate: { budgetExceeded: true } }).ok).toBe(true);
    expect(sha1Hex('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
  });
});
