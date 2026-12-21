// @vitest-environment jsdom
/**
 * Stage 1 proof-matrix gates (implementation spec §4) and slice exit criteria, one describe block per gate.
 * ADR: docs/adr/0001-stage1-spec-alignment.md.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  boot, getCrosshairs, crosshairsCall, exportArtifacts, buildArtifact, fingerprintV1, normalizeUrl, normalizeFile, normalizeTarget, sha256Hex,
  HostPolicyRegistry, TRAIL_CAPACITY, HOST_KEY, findLeaks, serializeArtifact,
} from '../src/index.js';
import type { Crosshairs } from '../src/collector.js';
import type { FnMeta, Violation } from '../src/types.js';

const remote = (mfe: string, extra: Record<string, unknown> = {}) => ({ mfe, ownerTeam: `team-${mfe}`, approved: { write: [`storage::local::${mfe}:*`] }, ...extra });
const meta = (mfe: string, symbol: string, extra: Partial<FnMeta> = {}): FnMeta => ({ mfe, file: `src/${symbol}.ts`, line: 12, symbol, buildId: `${mfe}-b1`, ...extra });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const all = (cx: Crosshairs) => Object.values(cx.snapshot().governanceViolationsByResource).flat();
let cx: Crosshairs;

afterEach(() => {
  getCrosshairs()?.reset();
  sessionStorage.clear(); localStorage.clear();
  for (const k of ['__CROSSHAIRS__', '__appState', '__tmp', '__drop']) { try { delete (window as any)[k]; } catch { /* ignore */ } }
  document.body.innerHTML = '';
});

describe('Slice 1: host registration, pre-boot queue, kill switch, ring buffer', () => {
  it('binds Symbol.for("crosshairs.host.v1") and never overwrites an active collector', () => {
    cx = boot({ env: 'sit', enabled: true, console: false })!;
    expect((window as any)[HOST_KEY]).toBe(cx);
    expect(boot({ env: 'sit', enabled: true, console: false })).toBe(cx);
    expect(Symbol.for('crosshairs.host.v1')).toBe(HOST_KEY);
  });
  it('drains the window.__CROSSHAIRS__ pre-boot queue (bounded, unknown methods rejected, no self-approved policy)', () => {
    (window as any).__CROSSHAIRS__ = [];
    crosshairsCall('registerManifest', remote('mfe-early'));
    (window as any).__CROSSHAIRS__.push(['setHostPolicy', { allow: ['win::*'] }]); // an MFE can't publish host policy
    for (let i = 0; i < 300; i++) crosshairsCall('setJourney', `j-${i}`);
    cx = boot({ env: 'sit', enabled: true, console: false, preBootQueueLimit: 256 })!;
    const h = cx.health().stage1!;
    // The queue keeps the earliest 256 calls (the manifest survives) and counts the 46 it refused.
    expect(h.preBootQueue).toMatchObject({ drained: 255, rejected: 1, dropped: 46 });
    expect(cx.envelope().journeyId).toBe('j-253');
    expect((cx.registries() as any).contracts.manifests.map((m: any) => m.mfe)).toContain('mfe-early');
    expect(h.hostPolicy.configured).toBe(false);
    crosshairsCall('registerManifest', remote('mfe-late')); // after boot: direct call
    expect((cx.registries() as any).contracts.manifests.map((m: any) => m.mfe)).toContain('mfe-late');
  });
  it('ring buffer is N = 512, FIFO; a single-rule storm is coalesced and cannot starve a rare exact event', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('storm')] })!;
    expect(TRAIL_CAPACITY).toBe(512);
    cx.wrapFn(() => localStorage.setItem('storm:rare', 'x'), meta('storm', 'Rare', { kind: 'component' }))();
    const storm = cx.wrapFn(() => localStorage.setItem('storm:loop', '1'), meta('storm', 'resizeLoop'));
    for (let i = 0; i < 5000; i++) storm();
    const s = cx.snapshot();
    expect(s.trail.length).toBeLessThanOrEqual(512);
    expect(s.trail.find((e) => e.resource === 'storage::local::storm:rare')).toMatchObject({ attributionConfidence: 'exact' });
    const loop = s.trail.filter((e) => e.resource === 'storage::local::storm:loop');
    expect(loop.length).toBeLessThanOrEqual(32 * 2);
    expect(loop.reduce((n, e) => n + 1 + (e.coalesced ?? 0), 0)).toBe(5000);
    expect(s.health.latest.stage1!.coalescedEvents).toBeGreaterThan(4900);
  });
});

describe('Gate 1: happy path, exact -> inherited -> recovered -> unknown', () => {
  it('assigns each tier at the right seam', async () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('mfe-a')], teardownGraceMs: 20 })!;
    const epoch = cx.mount('mfe-a');
    cx.wrapFn(() => {
      localStorage.setItem('mfe-a:sync', '1'); // exact
      setTimeout(() => localStorage.setItem('mfe-a:timer', '1'), 0); // inherited (fires inside the mount)
      setTimeout(() => localStorage.setItem('mfe-a:late', '1'), 80); // fires after unmount + T_grace: recovered
    }, meta('mfe-a', 'Widget', { kind: 'component' }))();
    const afterAwait = cx.wrapFn(async () => { await Promise.resolve(); localStorage.setItem('mfe-a:await', '1'); }, meta('mfe-a', 'load'));
    await afterAwait();
    await wait(5);
    cx.unmount('mfe-a', epoch);
    await wait(120);
    const t = cx.snapshot().trail;
    const conf = (k: string) => t.find((e) => e.resource === `storage::local::mfe-a:${k}`)?.attributionConfidence;
    expect([conf('sync'), conf('timer'), conf('late'), conf('await')]).toEqual(['exact', 'inherited', 'recovered', 'unknown']);
    expect(all(cx).find((v) => v.rule === 'zombie-write' && v.resource.endsWith('mfe-a:late'))).toMatchObject({ seamReason: 'epoch-expired' });
  });
  it('a continuation from a previous route epoch is downgraded unless the manifest declares crossRouteRetention', async () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('shell', { crossRouteRetention: true }), remote('page')] })!;
    cx.mount('shell'); cx.mount('page');
    cx.wrapFn(() => setTimeout(() => localStorage.setItem('page:x', '1'), 30), meta('page', 'P', { kind: 'component' }))();
    cx.wrapFn(() => setTimeout(() => localStorage.setItem('shell:x', '1'), 30), meta('shell', 'S', { kind: 'component' }))();
    history.pushState({}, '', '/next/42?token=abc');
    await wait(60);
    const t = cx.snapshot().trail;
    expect(t.find((e) => e.resource === 'storage::local::page:x')?.attributionConfidence).toBe('recovered');
    expect(t.find((e) => e.resource === 'storage::local::shell:x')?.attributionConfidence).toBe('inherited');
    const route = t.find((e) => e.op === 'route');
    expect(route?.note).toContain('/next/:id');
    expect(route?.note).not.toContain('token');
    expect(cx.health().stage1!.routeEpoch).toBeGreaterThan(0);
  });
});

describe('Gate 2: fail-open and semantic neutrality under injected collector faults', () => {
  it('every hook throwing changes no return value, rejection, this binding or ordering, and raises no uncaught error', async () => {
    const run = async () => {
      const out: unknown[] = [];
      localStorage.setItem('k', 'v'); out.push(localStorage.getItem('k'));
      const set = Storage.prototype.setItem; out.push(set === Storage.prototype.setItem);
      const obj = { a: 1 }; (window as any).__tmp = obj; out.push(Object.is((window as any).__tmp, obj));
      const order: string[] = [];
      setTimeout(() => order.push('timeout'), 0); queueMicrotask(() => order.push('micro')); Promise.resolve().then(() => order.push('then'));
      await wait(5); out.push(order.join(','));
      out.push(await Promise.reject(new Error('boom')).catch((e) => e.message));
      const el = document.createElement('div'); const ret = document.body.appendChild(el); out.push(ret === el);
      const fn = () => 1; window.addEventListener('resize', fn); window.removeEventListener('resize', fn);
      document.body.dispatchEvent(new CustomEvent('x', { detail: 1 }));
      return out;
    };
    const baseline = await run();
    const uncaught: unknown[] = [];
    const onErr = (e: Event) => uncaught.push(e); window.addEventListener('error', onErr); window.addEventListener('unhandledrejection', onErr);
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('mfe-a')] })!;
    for (const h of ['storage', 'cache', 'event', 'async', 'message', 'css', 'retention', 'layout', 'win', 'stage1', 'singleton', 'route', 'lifecycle', 'policy', 'checkpoint']) cx.__debug.injectHookFault(h);
    cx.mount('mfe-a');
    const withFaults = await cx.wrapFn(run, meta('mfe-a', 'run'))();
    window.removeEventListener('error', onErr); window.removeEventListener('unhandledrejection', onErr);
    expect(withFaults).toEqual(baseline);
    expect(uncaught).toEqual([]);
    expect(cx.health().bootStatus.instrumentationErrors).toBeGreaterThan(0);
  });
  it('a sink that rejects asynchronously never surfaces as an unhandled rejection', async () => {
    const seen: unknown[] = []; const on = (e: Event) => seen.push(e);
    window.addEventListener('unhandledrejection', on);
    (window as any).fetch = vi.fn(() => Promise.reject(new TypeError('network down')));
    cx = boot({ env: 'sit', enabled: true, console: false, sinkUrl: '/__crosshairs' })!;
    localStorage.setItem('x', '1');
    expect(await cx.flush()).toBe(false);
    await wait(50);
    window.removeEventListener('unhandledrejection', on); delete (window as any).fetch;
    expect(seen).toEqual([]);
  });
});

describe('Gate 3: manifest schema skew and (mfeId, buildId) scoping', () => {
  it('a major-skewed manifest logs manifest_schema_skew, runs that MFE as noop, and never throws or blocks a mount', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('future', { schemaVersion: '2.0.0' }), remote('today', { schemaVersion: '1.3.0' })] })!;
    expect(() => cx.mount('future')).not.toThrow();
    cx.wrapFn(() => localStorage.setItem('elsewhere', '1'), meta('future', 'w'))();
    cx.wrapFn(() => localStorage.setItem('elsewhere2', '1'), meta('today', 'w'))();
    const h = cx.health().stage1!;
    expect(h.manifestSchemaSkew).toEqual([{ mfe: 'future', version: '2.0.0' }]);
    expect(h.skewSuppressed).toBeGreaterThan(0);
    expect(all(cx).filter((v) => v.mfe === 'future')).toEqual([]);
    expect(all(cx).filter((v) => v.mfe === 'today').length).toBeGreaterThan(0);
    expect(cx.snapshot().trail.some((e) => e.op === 'manifest_schema_skew')).toBe(true);
  });
  it('mfeId/team aliases are accepted; canary builds use their own manifest', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [
      { mfeId: 'cart', team: 'payments-ui', buildId: 'b1', approved: { write: ['storage::local::a:*'] } } as any,
      { mfeId: 'cart', team: 'payments-ui', buildId: 'b2', approved: { write: ['storage::local::b:*'] } } as any,
    ] })!;
    cx.registerStamp({ mfe: 'cart', buildId: 'b2', sv: 1, pv: '0.5.0' });
    cx.wrapFn(() => localStorage.setItem('b:x', '1'), meta('cart', 'w', { buildId: 'b2' }))();
    expect(all(cx).filter((v) => v.resource === 'storage::local::b:x')).toEqual([]);
  });
  it('host policy precedence is monotonic: a denial or revocation beats any approval, in any order', () => {
    const p = new HostPolicyRegistry();
    p.set({ policyVersion: 'pol_1', grants: [
      { mfe: 'm', resource: 'win::__a', access: 'write', state: 'approved', repoRef: 'org/repo@1a2b3c4d' },
      { mfe: 'm', resource: 'win::__a', access: 'write', state: 'revoked' },
      { mfe: 'm', resource: 'win::__b', access: 'write', state: 'approved' }, // no SHA-pinned repoRef: ignored
    ] });
    expect(p.decision('m', 'win::__a', 'write')).toBe('revoked');
    expect(p.decision('m', 'win::__b', 'write')).toBe(null);
  });
});

describe('Gate 4: rapid mount/unmount, T_grace tombstones, epochRace', () => {
  it('50 clean mount/unmount cycles leave no retained handles and nothing tracked', async () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('mfe-a')], teardownGraceMs: 5 })!;
    for (let i = 0; i < 50; i++) {
      const ep = cx.mount('mfe-a');
      const off = cx.wrapFn(() => { const fn = () => undefined; document.addEventListener('scroll', fn); const id = setInterval(() => undefined, 1000); return () => { document.removeEventListener('scroll', fn); clearInterval(id); }; }, meta('mfe-a', 'Effect'))();
      off();
      cx.unmount('mfe-a', ep);
    }
    await wait(40);
    expect(all(cx).filter((v) => v.rule === 'retained-handle')).toEqual([]);
    expect(cx.health().stage1!.retention).toMatchObject({ tracked: 0, checks: 50 });
  });
  // vitest's jsdom exposes window.addEventListener as its own accessor, so the leak is planted on document,
  // which inherits EventTarget.prototype like window does in a browser (the Playwright Slice 4 spec covers window).
  it('a document listener and an interval left after unmount + T_grace are class 1 retention, confidence recovered', async () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('leaky')], teardownGraceMs: 10 })!;
    const ep = cx.mount('leaky');
    let id: unknown;
    cx.wrapFn(() => {
      document.addEventListener('visibilitychange', () => undefined);
      id = setInterval(() => undefined, 10_000);
      const detached = document.createElement('div'); detached.addEventListener('click', () => undefined); // dies with the node
      window.addEventListener('scroll', () => undefined, { once: true }); // platform-disposed
    }, meta('leaky', 'useLeak'))();
    cx.unmount('leaky', ep);
    await wait(40);
    clearInterval(id as number);
    const r = all(cx).filter((v) => v.rule === 'retained-handle');
    expect(r.map((v) => v.resource).sort()).toEqual(['interval::leaky::setInterval', 'listener::document::visibilitychange']);
    expect(r[0]).toMatchObject({ mfe: 'leaky', attributionConfidence: 'recovered', card: 'yellow', offendingSymbol: 'leaky::src/useLeak.ts#useLeak' });
    const art = exportArtifacts(cx.snapshot(), { mfeId: 'leaky' }).artifacts;
    expect(art.map((a) => a.incidentClass)).toEqual(['unbounded-retention', 'unbounded-retention']);
  });
  it('maxRetainedHandles and allowedPersistentSubscriptions are honoured', async () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('shell', { lifecycle: { maxRetainedHandles: 1, teardownGraceMs: 5, allowedPersistentSubscriptions: ['auth*'] } })] })!;
    const ep = cx.mount('shell');
    cx.trackSubscription('shell', 'auth.session');
    cx.wrapFn(() => window.addEventListener('online', () => undefined), meta('shell', 'net'))();
    cx.unmount('shell', ep);
    await wait(30);
    expect(all(cx).filter((v) => v.rule === 'retained-handle')).toEqual([]);
  });
  it('an overlapping mount (StrictMode) sets epochRace on findings in the window', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('strict')] })!;
    cx.mount('strict'); cx.mount('strict');
    cx.wrapFn(() => localStorage.setItem('undeclared', '1'), meta('strict', 'w'))();
    expect(all(cx).find((v) => v.mfe === 'strict')).toMatchObject({ epochRace: true });
  });
  it('the 0.5.0 collector installs each hook once: a second boot adds no duplicate listeners or wrappers', () => {
    cx = boot({ env: 'sit', enabled: true, console: false })!;
    const add = EventTarget.prototype.addEventListener;
    boot({ env: 'sit', enabled: true, console: false });
    expect(EventTarget.prototype.addEventListener).toBe(add);
  });
});

describe('Gate 5: kill switch and enabled flag', () => {
  it('enabled: false before boot installs nothing', () => {
    const native = Storage.prototype.setItem;
    expect(boot({ env: 'dev', enabled: false })).toBeNull();
    expect(Storage.prototype.setItem).toBe(native);
    expect((window as any)[HOST_KEY]).toBeUndefined();
  });
  it('setEnabled(false) mid-session: zero ring-buffer writes and zero sink exports until re-enabled', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    (window as any).fetch = fetchMock;
    cx = boot({ env: 'sit', enabled: true, console: false, sinkUrl: '/__crosshairs' })!;
    localStorage.setItem('before', '1');
    const seq = cx.snapshot().seq;
    cx.setEnabled(false);
    for (let i = 0; i < 100; i++) localStorage.setItem('during', String(i));
    expect(await cx.flush()).toBe(false);
    cx.endSession('pagehide');
    expect(fetchMock).not.toHaveBeenCalled();
    cx.setEnabled(true);
    expect(cx.snapshot().seq).toBe(seq);
    localStorage.setItem('after', '1');
    expect(cx.snapshot().trail.some((e) => e.resource === 'storage::local::after')).toBe(true);
    delete (window as any).fetch;
  });
  it('kill() mid-session is permanent: hooks restored, setEnabled(true) refused', () => {
    const native = Storage.prototype.setItem;
    cx = boot({ env: 'sit', enabled: true, console: false })!;
    cx.kill('test');
    expect(cx.setEnabled(true)).toBe(false);
    expect(Storage.prototype.setItem).toBe(native);
  });
});

describe('Gate 6: overflow, coalescing and redaction before the buffer', () => {
  it('no tokens, cookies or query secrets reach the buffer or the artifacts', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('mfe-a')] })!;
    const secrets = ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln', 'sess-cookie-99', 'qs-secret-123'];
    cx.wrapFn(() => {
      localStorage.setItem('auth_token', secrets[0]);
      localStorage.setItem('mfe-a:prefs', JSON.stringify({ cookie: secrets[1], theme: 'dark' }));
      (window as any).__appState = { sessionId: secrets[1] };
    }, meta('mfe-a', 'w'))();
    history.pushState({}, '', `/p?token=${secrets[2]}#/x?code=${secrets[2]}`);
    cx.checkpoint('test');
    const text = serializeArtifact(cx.snapshot()) + serializeArtifact(cx.exportArtifacts({ limit: 512 }));
    expect(findLeaks(text, secrets)).toEqual([]);
  });
  it('keys-and-types-only payload policy keeps shapes, never values', () => {
    cx = boot({ env: 'uat', enabled: true, console: false, manifests: [remote('mfe-a')] })!;
    cx.wrapFn(() => localStorage.setItem('mfe-a:prefs', JSON.stringify({ currency: { code: 'SGD' }, locale: 'en-SG' })), meta('mfe-a', 'w'))();
    const e = cx.snapshot().trail.find((x) => x.resource === 'storage::local::mfe-a:prefs')!;
    expect(e.after).toBe('{"currency":{"code":"string"},"locale":"string"}');
    expect(JSON.stringify(cx.snapshot())).not.toContain('SGD');
  });
  it('URLs are parameterized paths: no query, no hash parameters, dynamic ids as :id', () => {
    expect(normalizeUrl('/orders/123456/items/9f8e7d6c5b4a39281716?x=1#y')).toBe('/orders/:id/items/:id');
    expect(normalizeUrl('/u/550e8400-e29b-41d4-a716-446655440000/edit')).toBe('/u/:id/edit');
    expect(normalizeFile('webpack:///./src/state/draftSync.a8f3c1d2.ts?v=3')).toBe('src/state/draftSync.ts');
    expect(normalizeTarget('css-rule::m::[data-user="bob"] > .x')).toBe('m::[data-user] > .x');
  });
});

describe('Gate 7: fingerprint determinism', () => {
  const v: Violation = {
    card: 'yellow', rule: 'undeclared-write', resource: 'win::__checkoutDraft', seq: 7, t: 1, mfe: 'checkout-cart', ownerTeam: 'payments-ui', buildId: '2026.12.21-a8f3',
    offendingSymbol: 'checkout-cart::src/state/draftSync.ts#syncDraftToWindow', enclosingComponent: null, callingComponent: null, attributionConfidence: 'exact',
    offendingFile: 'src/state/draftSync.ts', offendingLine: 48, sinkKind: 'window.set', routeEpoch: 4, epoch: 2, rootKind: 'document', approvalState: 'pending-review', policyVersion: 'pol_a', manifestVersion: '1.0.0',
  };
  const env = (sid: string, corr: Record<string, string>) => ({ sessionId: sid, journeyId: 'j', seq: 1, instance: {} as any, correlation: corr }) as any;
  it('is byte-identical across session, tab, run, scenario, buildId, policyVersion and approval changes', () => {
    const a = buildArtifact(v, env('s-1', { runId: 'r1', scenarioId: 'sc1' }))!;
    const b = buildArtifact({ ...v, buildId: '2026.12.22-ffff', approvalState: 'approved-partial', policyVersion: 'pol_b', seq: 99 }, env('s-2', { runId: 'r2', scenarioId: 'sc2' }))!;
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(a.meta).toMatchObject({ sessionId: 's-1', tabId: 's-1', runId: 'r1', scenarioId: 'sc1', policyVersion: 'pol_a' });
    expect(a.violatedContract.ruleId).toBe('globals.writes.undeclared');
    expect(JSON.stringify(a.violatedContract)).not.toContain('pending');
  });
  it('drops the line bucket when the source location is degraded, and a moved line in the same bucket keeps the fingerprint', () => {
    const a = buildArtifact(v, null)!;
    expect(buildArtifact({ ...v, offendingLine: 41 }, null)!.fingerprint).toBe(a.fingerprint); // bucket 40
    expect(buildArtifact({ ...v, offendingLine: 61 }, null)!.fingerprint).not.toBe(a.fingerprint);
    const degraded = buildArtifact({ ...v, sourceMapStatus: 'partial-fleet', offendingLine: 999 }, null)!;
    expect(degraded.fixLocation.line).toBeNull();
    expect(buildArtifact({ ...v, sourceMapStatus: 'partial-fleet', offendingLine: 1 }, null)!.fingerprint).toBe(degraded.fingerprint);
    expect(degraded.fingerprint).not.toBe(a.fingerprint); // never collides with the resolved one
  });
  it('matches an independent sha256 over the documented canonical fields', () => {
    const fp = fingerprintV1({ incidentClass: 'shared-global-pollution', ruleId: 'globals.writes.undeclared', mfeId: 'm', sinkKind: 'window.set', normalizedTarget: 'window.__a', sourceAnchor: { originalFile: 'a.ts', originalLineBucket: 10, symbolName: 's' }, confidenceTier: 'exact' }, 'resolved');
    const canonical = '{"confidenceTier":"exact","incidentClass":2,"mfeId":"m","normalizedTarget":"window.__a","ruleId":"globals.writes.undeclared","schemaVersion":"1.0.0","sinkKind":"window.set","sourceAnchor":{"originalFile":"a.ts","originalLineBucket":10,"symbolName":"s"}}';
    expect(fp).toBe('sha256:' + sha256Hex(canonical));
  });
});

describe('Journey 5: ExportFilter', () => {
  it('returns a deterministic, filtered, capped slice; empty filters give [] with truncated false', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('mfe-a'), remote('mfe-b')] })!;
    const ea = cx.mount('mfe-a'); cx.mount('mfe-b');
    for (let i = 0; i < 6; i++) cx.wrapFn(() => localStorage.setItem(`other:${i}`, '1'), meta('mfe-a', `w${i}`))();
    cx.wrapFn(() => localStorage.setItem('other:b', '1'), meta('mfe-b', 'wb'))();
    const s = cx.snapshot();
    const one = exportArtifacts(s, { mfeId: 'mfe-a', limit: 4 });
    expect(one).toMatchObject({ matched: 6, truncated: true });
    expect(one.artifacts).toHaveLength(4);
    expect(exportArtifacts(s, { mfeId: 'mfe-a', limit: 4 })).toEqual(one);
    expect([...one.artifacts].map((a) => a.fingerprint)).toEqual([...one.artifacts].map((a) => a.fingerprint).sort());
    expect(exportArtifacts(s, { sinceEpoch: ea + 1 }).artifacts.every((a) => a.owner.mfeId === 'mfe-b')).toBe(true);
    expect(exportArtifacts(s, { fingerprint: one.artifacts[0].fingerprint }).artifacts).toHaveLength(1);
    expect(exportArtifacts(s, { routeEpoch: 999 })).toEqual({ schemaVersion: '1.0.0', artifacts: [], matched: 0, truncated: false });
    expect(exportArtifacts(s, { mfeId: 'nope' }).artifacts).toEqual([]);
    expect(cx.exportArtifacts({ limit: 0 })).toMatchObject({ artifacts: [], truncated: true });
  });
});

describe('Slice 4: incident classes 2, 3 and 4', () => {
  it('class 2: a remote cannot self-authorize a global; host grants clear it; deletes are seen', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [
      { mfe: 'host', ownerTeam: 'platform', role: 'host', approved: { write: ['win::__HOST_THEME__'] } },
      remote('cart', { globals: { writes: ['__CART_COUNT__'], requestedPermissions: [{ key: '__CART_TOTAL__', access: 'write', reason: 'badge', repoRef: 'org/cart@abc1234' }] }, watchGlobals: ['__CART_COUNT__', '__CART_TOTAL__', '__OTHER__'] }),
    ], hostPolicy: { policyVersion: 'pol_7', grants: [{ mfe: 'cart', resource: 'win::__CART_TOTAL__', access: 'write', state: 'approved', repoRef: 'org/cart@abc1234' }] } })!;
    const w = cx.wrapFn((k: string) => { (window as any)[k] = 1; }, meta('cart', 'sync'));
    w('__CART_COUNT__'); w('__CART_TOTAL__'); w('__OTHER__');
    const vs = all(cx).filter((v) => v.rule === 'undeclared-write');
    expect(vs.find((v) => v.resource === 'win::__CART_COUNT__')).toMatchObject({ card: 'info', approvalState: 'pending-review', policyVersion: 'pol_7' });
    expect(vs.find((v) => v.resource === 'win::__CART_TOTAL__')).toBeUndefined();
    expect(vs.find((v) => v.resource === 'win::__OTHER__')).toMatchObject({ card: 'yellow', approvalState: 'host-default' });
    (window as any).__drop = 1; cx.checkpoint('t'); delete (window as any).__drop; cx.checkpoint('t');
    expect(all(cx).find((v) => v.rule === 'global-delete' && v.resource === 'win::__drop')).toBeTruthy();
  });
  it('class 3: a module singleton that keeps state into the next route is a bleed; allowed keys and resets are honoured', async () => {
    cx = boot({ env: 'sit', enabled: true, console: false, teardownGraceMs: 5, manifests: [remote('catalog', { state: { esmSingletons: [{ name: 'filters', resetOnUnmount: true, allowedCrossRouteKeys: ['locale'] }] } })] })!;
    const store = { query: '', locale: 'en', page: 1 };
    const ep = cx.mount('catalog');
    expect(cx.registerSingleton({ mfe: 'catalog', name: 'filters', read: () => store })).toBe(true);
    store.query = 'shoes'; store.locale = 'fr';
    history.pushState({}, '', '/route-b');
    let b = all(cx).filter((v) => v.rule === 'esm-singleton-bleed');
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ resource: 'esm::catalog::filters', subKey: 'query', mfe: 'catalog', attributionConfidence: 'recovered' });
    cx.unmount('catalog', ep);
    await wait(30);
    expect(all(cx).find((v) => v.rule === 'esm-singleton-not-reset')).toMatchObject({ subKey: expect.stringContaining('query') });
    expect(cx.registerSingleton({ mfe: 'catalog', name: 'filters', read: () => ({}) })).toBe(false); // second module instance
    expect(cx.health().stage1!.dualInstance).toEqual(['catalog']);
  });
  it('class 4: an element appended to document.body outside declared portals, and z-index over budget', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [
      { mfe: 'host', ownerTeam: 'platform', role: 'host', layout: { allowedPortalSelectors: ['#modal-root', '.host-portal'] } },
      remote('wishlist', { layout: { maxZIndex: 100, allowedPortalSelectors: ['.wl-toast'] } }),
    ] })!;
    cx.mount('wishlist');
    const add = cx.wrapFn((cls: string, z?: number) => { const d = document.createElement('div'); d.className = cls; if (z) d.style.zIndex = String(z); document.body.appendChild(d); }, meta('wishlist', 'Popover.open'));
    add('wl-toast'); add('host-portal'); add('wl-popover', 9999);
    document.body.appendChild(document.createElement('dialog'));
    const vs = all(cx);
    expect(vs.filter((v) => v.rule === 'layout-portal-escape').map((v) => v.resource)).toEqual(['layout::body::div.wl-popover']);
    expect(vs.find((v) => v.rule === 'layout-zindex-budget')).toMatchObject({ mfe: 'wishlist', rootKind: 'document' });
    const arts = cx.exportArtifacts({ mfeId: 'wishlist' }).artifacts;
    expect(new Set(arts.map((a) => a.incidentClass))).toEqual(new Set(['layout-interference']));
    expect(arts[0].fixLocation).toMatchObject({ sourceMapStatus: 'resolved', mapOrigin: 'remote-artifact', file: 'src/Popover.open.ts', line: 12 });
  });
  it('no violation carries a value: artifacts are keys-and-types only', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('mfe-a')] })!;
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ secretish: 'VALUE-123' })), meta('mfe-a', 'w'))();
    expect(JSON.stringify(cx.exportArtifacts())).not.toContain('VALUE-123');
  });
});

describe('Earlier BLOCK review: each finding re-checked against the current code', () => {
  it('P0 transport.ts: a throw inside delivery cleanup never becomes an unhandled rejection', async () => {
    const seen: unknown[] = []; const on = (e: Event) => seen.push(e);
    window.addEventListener('unhandledrejection', on);
    (window as any).fetch = vi.fn(async () => { throw new TypeError('down'); });
    cx = boot({ env: 'sit', enabled: true, console: false, sinkUrl: '/__crosshairs' })!;
    const t = (cx as any).transport; const d = t.d;
    const realSet = d.setTimeout; let n = 0;
    d.setTimeout = (...a: any[]) => { if (++n > 1) throw new Error('timer exploded'); return realSet(...a); };
    d.clearTimeout = () => { throw new Error('clear exploded'); };
    t.payloadFor = () => { throw new Error('serializer exploded'); };
    await cx.flush();
    await wait(50);
    window.removeEventListener('unhandledrejection', on); delete (window as any).fetch;
    expect(seen).toEqual([]);
  });
  it('P1 storage keys: a hostile key object is not converted by Crosshairs, and the page sees the native outcome', () => {
    cx = boot({ env: 'sit', enabled: true, console: false })!;
    let conversions = 0;
    const key = { [Symbol.toPrimitive]() { conversions++; return 'k'; } };
    localStorage.setItem(key as any, 'v');
    expect(conversions).toBe(1); // native only
    expect(localStorage.getItem('k')).toBe('v');
    const boom = { [Symbol.toPrimitive]() { throw new RangeError('page error'); } };
    expect(() => localStorage.setItem(boom as any, 'v')).toThrow(RangeError);
  });
  it('P1 a collector bug inside a guarded hook is swallowed; the native call still happens once', () => {
    cx = boot({ env: 'sit', enabled: true, console: false })!;
    (cx as any).storageArea = () => { throw new Error('collector bug'); };
    expect(() => localStorage.setItem('x', '1')).not.toThrow();
    expect(localStorage.getItem('x')).toBe('1');
  });
  it('P1 ledgers: 10 000 distinct keys keep every per-resource map bounded', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, coalesce: { perSecond: 0 }, manifests: [remote('noisy')] })!;
    const w = cx.wrapFn((i: number) => localStorage.setItem(`other:${i}`, '1'), meta('noisy', 'w'));
    for (let i = 0; i < 10_000; i++) w(i);
    const h = cx.health().stage1!.ledger;
    expect(h.resources).toBeLessThanOrEqual(2048);
    expect(h.evicted).toBeGreaterThan(0);
    expect(Object.keys(cx.snapshot().governanceViolationsByResource).length).toBeLessThanOrEqual(1024);
    expect(h.violationResourcesDropped).toBeGreaterThan(0);
  });
  it('P1 self-authorization: MFE code cannot claim the host role or replace the host manifest after boot', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [{ mfe: 'shell', ownerTeam: 'platform', role: 'host' } as any, remote('cart')] })!;
    expect(cx.registerManifest({ mfe: 'shell', ownerTeam: 'evil', approved: { write: ['*'] } } as any)).toBe(false);
    cx.registerManifest({ mfe: 'cart', ownerTeam: 'team-cart', role: 'host', globals: { writes: ['__X__'] }, watchGlobals: ['__X__'] } as any);
    cx.wrapFn(() => { (window as any).__X__ = 1; }, meta('cart', 'w'))();
    expect(all(cx).find((v) => v.resource === 'win::__X__')).toMatchObject({ card: 'info', approvalState: 'pending-review' });
    delete (window as any).__X__;
  });
  it('P1 dualInstance: two builds of one MFE in the page are reported, not silently merged', () => {
    cx = boot({ env: 'sit', enabled: true, console: false })!;
    cx.registerStamp({ mfe: 'cart', buildId: 'b1', sv: 1, pv: '0.5.0' });
    cx.registerStamp({ mfe: 'cart', buildId: 'b2', sv: 1, pv: '0.5.0' });
    expect(cx.health().stage1!.dualInstance).toEqual(['cart']);
  });
  it('P2 partial fleet: a remote without stamps gets no invented peer symbol', () => {
    cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('host-only')] })!;
    localStorage.setItem('unattributed', '1');
    const e = cx.snapshot().trail.find((x) => x.resource === 'storage::local::unattributed')!;
    expect(e).toMatchObject({ mfe: null, offendingSymbol: null, attributionConfidence: 'unknown' });
    const v: Violation = { ...(all(cx)[0] ?? {}), rule: 'undeclared-write', resource: 'storage::local::x', mfe: 'm', card: 'yellow', seq: 1, t: 1, ownerTeam: null, buildId: null, offendingSymbol: null, enclosingComponent: null, callingComponent: null, attributionConfidence: 'unknown' } as Violation;
    expect(buildArtifact(v, null)!.fixLocation).toMatchObject({ sourceMapStatus: 'unavailable', mapOrigin: 'none', file: null, line: null, symbol: null });
  });
});
