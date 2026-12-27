// @vitest-environment jsdom
// Regression tests for the third review's findings (P0 glob hang, P1s). Each test reproduces the reviewer's probe.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { boot, getCrosshairs, matchResource, crosshairsCall, changedSubKeys } from '../src/index.js';

const remote = (mfe: string, extra: Record<string, unknown> = {}) => ({ mfe, ownerTeam: `team-${mfe}`, approved: { write: [`storage::local::${mfe}:*`] }, ...extra });
const meta = (mfe: string, symbol: string, extra: Record<string, unknown> = {}) => ({ mfe, file: `src/${symbol}.ts`, line: 12, symbol, buildId: `${mfe}-b1`, ...extra });
const all = (cx: any) => Object.values(cx.snapshot().governanceViolationsByResource).flat() as any[];
afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* already gone */ }
  sessionStorage.clear(); localStorage.clear();
  try { delete (window as any).__CROSSHAIRS__; } catch { /* non-configurable */ }
  delete (window as any).__CROSSHAIRS_KILL__;
});

describe('review 3 P0: manifest globs run in linear time', () => {
  it('feat-0010:happy matches like a glob', () => {
    expect(matchResource('storage::local::rr:*', 'storage::local::rr:a')).toBe(true);
    expect(matchResource('*:b', 'a:b')).toBe(true);
    expect(matchResource('a*', 'b')).toBe(false);
    expect(matchResource('a**c', 'abbc')).toBe(true);
    expect(matchResource('a*b*c', 'acb')).toBe(false);
    expect(matchResource('*', '')).toBe(true);
    expect(matchResource('a.b*', 'aXb1')).toBe(false); // no regex meta-characters
  });
  it('feat-0010:input pathological patterns finish fast', () => {
    const t0 = performance.now();
    expect(matchResource('*a*a*a*a*a*a*a*a*a*a*a*a*b', 'storage::local::' + 'a'.repeat(60))).toBe(false);
    expect(matchResource('storage::local::*:*:*:*:*:*:v2', 'storage::local::' + 'k:'.repeat(500))).toBe(false);
    expect(performance.now() - t0).toBeLessThan(50);
  });
  it("feat-0010:order another remote's multiWriter pattern no longer stalls declared writes", () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('b')] })!;
    (window as any).__CROSSHAIRS__.registerManifest({ mfe: 'x', ownerTeam: 'tx', multiWriter: ['storage::local::*:*:*:*:*:*:v2'] });
    const w = cx.wrapFn(() => localStorage.setItem('b:' + 'k:'.repeat(60), '1'), meta('b', 'save'));
    const t0 = performance.now(); w();
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe('review 3 P1: storm folding keeps each event its own attribution', () => {
  it('feat-0008:fallback feat-0004:happy a rare write during a family storm carries its own symbol, file and line', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('st')] })!;
    const loop = cx.wrapFn((i: number) => localStorage.setItem(`st:loop:${i}`, '1'), meta('st', 'loop'));
    for (let i = 0; i < 200; i++) loop(i);
    cx.wrapFn(() => localStorage.setItem('undeclared-token-key', 'v'), meta('st', 'Leaky', { file: 'src/Leaky.tsx', line: 99 }))();
    const v = all(cx).filter((x) => x.resource === 'storage::local::undeclared-token-key');
    expect(v.length).toBeGreaterThan(0);
    for (const x of v) { expect(x.offendingSymbol).toBe('st::src/Leaky.tsx#Leaky'); expect(x.offendingLine).toBe(99); }
    const arts = cx.exportArtifacts({ limit: 512 }).artifacts.filter((a: any) => a.sink.target.includes('undeclared-token-key'));
    for (const a of arts) expect(a.fixLocation).toMatchObject({ file: 'src/Leaky.tsx', line: 99, symbol: 'Leaky' });
  });
  it('feat-0008:fallback feat-0201:happy a cross-MFE clobber during a storm is attributed to the writer that clobbered', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('a', { approved: { write: ['storage::local::a:*', 'storage::local::shared:carts'] } }), remote('b', { approved: { write: ['storage::local::b:*', 'storage::local::shared:carts'] } })] })!;
    cx.wrapFn(() => localStorage.setItem('shared:carts', '1'), meta('a', 'seed'))();
    const loop = cx.wrapFn((i: number) => localStorage.setItem(`b:loop:${i}`, '1'), meta('b', 'loop'));
    for (let i = 0; i < 200; i++) loop(i);
    cx.wrapFn(() => localStorage.setItem('shared:carts', '2'), meta('b', 'clobber', { line: 77 }))();
    const v = all(cx).filter((x) => x.resource === 'storage::local::shared:carts' && x.mfe === 'b');
    expect(v.length).toBeGreaterThan(0);
    for (const x of v) expect(x.offendingSymbol).toBe('b::src/clobber.ts#clobber');
  });
});

describe('review 3 P1: a runtime registration cannot replace another build or squat silently (A3/A4)', () => {
  const page = () => (window as any).__CROSSHAIRS__;
  const victimTeam = (cx: any) => (cx.registries() as any).contracts.manifests.find((m: any) => m.mfe === 'victim')?.ownerTeam;
  it('feat-0010:input a new buildId that was never seen on the page is refused, and the boot manifest keeps working', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('victim', { buildId: 'v1' })] })!;
    expect(page().registerManifest({ mfe: 'victim', ownerTeam: 'attacker-team', buildId: 'evil', schemaVersion: '2.0.0', approved: { write: ['*'] } })).toBe(false);
    cx.wrapFn(() => localStorage.setItem('not-victims', '1'), meta('victim', 'w', { buildId: 'v1' }))();
    expect(all(cx).filter((x) => x.mfe === 'victim').length).toBeGreaterThan(0);
    expect(victimTeam(cx)).toBe('team-victim');
    expect(cx.health().stage1.skewSuppressed).toBe(0);
    expect(cx.registries().contracts.errors.join('\n')).toMatch(/buildId evil has not been seen/);
  });
  it('feat-0010:happy a canary for a seen build is kept per build: it never replaces the primary manifest, team or buildId', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('victim', { buildId: 'v1' })] })!;
    const canary = cx.wrapFn(() => localStorage.setItem('victim:new', '1'), meta('victim', 'c', { buildId: 'v2' }));
    expect(page().registerManifest({ mfe: 'victim', ownerTeam: 'team-victim', buildId: 'v2', schemaVersion: '2.0.0', approved: { write: ['storage::local::victim:new'] } })).toBe(true);
    expect(victimTeam(cx)).toBe('team-victim');
    expect(cx.snapshot().mfes.victim.buildId).toBe('v1');
    canary();
    // the skewed canary is noop; the primary build's findings are not suppressed by it
    cx.wrapFn(() => localStorage.setItem('not-victims', '1'), meta('victim', 'w', { buildId: 'v1' }))();
    expect(all(cx).filter((x) => x.mfe === 'victim' && x.resource === 'storage::local::not-victims').length).toBeGreaterThan(0);
    expect(cx.health().stage1.manifestSchemaSkew).toEqual([{ mfe: 'victim', buildId: 'v2', version: '2.0.0' }]);
  });
  it('feat-0010:input a manifest whose team disagrees with the build stamp is refused', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', sv: 1 });
    expect(page().registerManifest({ mfe: 'cart', ownerTeam: 'wrong-team', buildId: 'b1', approved: { write: ['*'] } })).toBe(false);
    expect(page().registerManifest({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', approved: { write: ['storage::local::cart:*'] } })).toBe(true);
  });
  it('feat-0010:input a second, different manifest for the same build is reported as contested', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest({ mfe: 'cart', ownerTeam: 'wrong-team', buildId: 'b1', approved: { write: ['*'] } });
    expect(page().registerManifest({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', approved: { write: ['storage::local::cart:*'] } })).toBe(false);
    expect(cx.health().stage1.manifestContested).toBe(1);
    expect(cx.registries().contracts.errors.join('\n')).toMatch(/manifest contested/);
  });
});

describe('review 3 P1: a second runtime copy', () => {
  const copy = async (tag: string) => { vi.resetModules(); return (await import(/* @vite-ignore */ `../src/index.js?${tag}`)) as typeof import('../src/index.js'); };
  it('feat-0001:fallback starts nothing, returns null instead of a facade cast as a collector, and records the ignored options', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c2 = await copy('copy2');
    expect(c2.boot({ env: 'sit', enabled: true, console: false, hostPolicy: { allow: ['win::x'] } } as any)).toBeNull();
    expect(warn.mock.calls.flat().join(' ')).toMatch(/boot options ignored: env, enabled, console, hostPolicy/);
    warn.mockRestore();
    const h = cx.health();
    expect(h.stage1.runtimeCopies.length).toBe(1);
    expect(cx.coverage().limitations.join('\n')).toMatch(/Boot options ignored: second runtime copy/);
    expect(h.stage1.hostPolicy.configured).toBe(false);
  });
  it('feat-0001:fallback feat-0009:happy honours enabled: false and a kill switch: registers nothing', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const c3 = await copy('copy3');
    expect(c3.boot({ env: 'sit', enabled: false, manifests: [remote('off')] })).toBeNull();
    expect(c3.boot({ env: 'sit', enabled: true, killSwitch: { disabled: true }, manifests: [remote('killed')] } as any)).toBeNull();
    const names = (cx.registries() as any).contracts.manifests.map((m: any) => m.mfe);
    expect(names).not.toContain('off'); expect(names).not.toContain('killed');
    expect(cx.health().stage1.runtimeCopies.length).toBe(0);
  });
});

describe('review 3 P1 (D3): SIT stores keys and types only unless previews are opted in', () => {
  const pii = () => localStorage.setItem('profile', JSON.stringify({ name: 'Tan Ah Kow', phone: '+6591234567' }));
  const raw = (cx: any) => JSON.stringify(cx.snapshot());
  it('feat-0402:happy SIT default: no values in the snapshot that a flush would send', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('p')] })!;
    cx.wrapFn(pii, meta('p', 'save'))();
    expect(raw(cx)).not.toMatch(/Tan Ah Kow|91234567/);
    expect(cx.health().stage1).toMatchObject({ payloadPolicy: 'keys-and-types-only', payloadPolicySource: 'default' });
  });
  it('feat-0402:input a SIT tab can opt back in to previews; the host boot option overrides both ways', () => {
    sessionStorage.setItem('crosshairs:previews', '1');
    let cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('p')] })!;
    expect(cx.health().stage1).toMatchObject({ payloadPolicy: 'previews', payloadPolicySource: 'tab-opt-in' });
    cx.wrapFn(pii, meta('p', 'save'))();
    expect(raw(cx)).toMatch(/Tan Ah Kow/);
    cx.reset();
    cx = boot({ env: 'sit', enabled: true, console: false, payloadPolicy: 'keys-and-types-only' })!;
    expect(cx.health().stage1).toMatchObject({ payloadPolicy: 'keys-and-types-only', payloadPolicySource: 'boot-option' });
    cx.reset();
    sessionStorage.removeItem('crosshairs:previews');
    cx = boot({ env: 'sit', enabled: true, console: false, payloadPolicy: 'previews' })!;
    expect(cx.health().stage1).toMatchObject({ payloadPolicy: 'previews', payloadPolicySource: 'boot-option' });
    cx.wrapFn(pii, meta('p', 'save'))();
    expect(raw(cx)).toMatch(/Tan Ah Kow/);
  });
  it('feat-0402:input local dev keeps previews; UAT stays keys and types only even with the tab opt-in', () => {
    let cx: any = boot({ env: 'dev', console: false })!;
    expect(cx.health().stage1.payloadPolicy).toBe('previews');
    cx.reset();
    sessionStorage.setItem('crosshairs:previews', '1');
    cx = boot({ env: 'uat', enabled: true, console: false })!;
    expect(cx.health().stage1.payloadPolicy).toBe('keys-and-types-only');
    cx.reset();
    sessionStorage.removeItem('crosshairs:previews');
    cx = boot({ env: 'uat', enabled: true, console: false, payloadPolicy: 'previews' })!;
    expect(cx.health().stage1).toMatchObject({ payloadPolicy: 'previews', payloadPolicySource: 'boot-option' });
    cx.wrapFn(pii, meta('p', 'save'))();
    expect(raw(cx)).toMatch(/Tan Ah Kow/);
  });
  it('feat-0402:order reads the tab policy at boot; a later opt-in applies only after the next boot', () => {
    const originalUrl = window.location.href;
    try {
      let cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('p')] })!;
      expect(cx.health().stage1).toMatchObject({ payloadPolicy: 'keys-and-types-only', payloadPolicySource: 'default' });
      history.replaceState({}, '', `${window.location.pathname}?crosshairs-previews=1`);
      cx.wrapFn(pii, meta('p', 'save'))();
      expect(raw(cx)).not.toMatch(/Tan Ah Kow|91234567/);
      expect(cx.health().stage1.payloadPolicy).toBe('keys-and-types-only');
      cx.reset();
      cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('p')] })!;
      expect(cx.health().stage1).toMatchObject({ payloadPolicy: 'previews', payloadPolicySource: 'tab-opt-in' });
      expect(sessionStorage.getItem('crosshairs:previews')).toBe('1');
      history.replaceState({}, '', window.location.pathname);
      cx.reset();
      cx = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('p')] })!;
      expect(cx.health().stage1).toMatchObject({ payloadPolicy: 'previews', payloadPolicySource: 'tab-opt-in' });
    } finally {
      history.replaceState({}, '', originalUrl);
    }
  });
});

describe('review 3 P1 (Q9): a listener leaked before a remount', () => {
  it('feat-0202:order is attributed to the ended epoch as recovered, with a zombie write; a listener added in the new epoch stays exact', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, teardownGraceMs: 0, manifests: [remote('w')] })!;
    const leaked = cx.wrapFn(() => localStorage.setItem('w:leaked', '1'), meta('w', 'onPing'));
    const fresh = cx.wrapFn(() => localStorage.setItem('w:fresh', '1'), meta('w', 'onPong'));
    const e1 = cx.mount('w');
    cx.wrapFn(() => document.addEventListener('ping', leaked), meta('w', 'setup'))();
    cx.unmount('w');
    await new Promise((r) => setTimeout(r, 20));
    const e2 = cx.mount('w');
    cx.wrapFn(() => document.addEventListener('pong', fresh), meta('w', 'setup2'))();
    document.dispatchEvent(new Event('ping'));
    document.dispatchEvent(new Event('pong'));
    const trail = cx.snapshot().trail;
    const l = trail.find((e: any) => e.resource === 'storage::local::w:leaked');
    const f = trail.find((e: any) => e.resource === 'storage::local::w:fresh');
    expect(l).toMatchObject({ epoch: e1, attributionConfidence: 'recovered', zombie: true });
    expect(f).toMatchObject({ epoch: e2, attributionConfidence: 'exact' });
    expect(all(cx).some((v) => v.rule === 'zombie-write' && v.resource === 'storage::local::w:leaked')).toBe(true);
    document.removeEventListener('ping', leaked); document.removeEventListener('pong', fresh);
  });
});

describe('review 3 P2s', () => {
  it('feat-0007:input JSON object keys are scrubbed before they become subKeys (phone numbers, UUIDs)', () => {
    const ks = changedSubKeys('{}', JSON.stringify({ '+6591234567': 1, 'a1b2c3d4-0000-4000-8000-0123456789ab': 2, theme: 'dark' }));
    expect(ks).toContain('theme');
    expect(ks.join(' ')).not.toMatch(/91234567|a1b2c3d4-0000/);
  });
  it('feat-0009:order after a kill nothing is wrapped, stamped or queued', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const warn = console.warn; console.warn = () => {};
    cx.kill('test');
    console.warn = warn;
    expect((window as any).__CROSSHAIRS_WRAP__).toBeUndefined();
    const f = () => 1;
    expect(cx.wrapFn(f, meta('late', 'f'))).toBe(f);
    expect(cx.registries().attribution.entries.some((e: any) => e.mfe === 'late')).toBe(false);
    (window as any).__CROSSHAIRS_KILL__ = true;
    try { delete (window as any).__CROSSHAIRS__; } catch { /* accessor */ }
    crosshairsCall('setJourney', 'x');
    expect(Array.isArray((window as any).__CROSSHAIRS__)).toBe(false);
  });
  it('feat-0001:fallback a failed install puts the pre-boot queue back', () => {
    (window as any).__CROSSHAIRS__ = [];
    crosshairsCall('setJourney', 'q1');
    const q = (window as any).__CROSSHAIRS__;
    Object.defineProperty(window, 'History', { configurable: true, get() { throw new Error('host getter'); } });
    const warn = console.warn; console.warn = () => {};
    try { expect(boot({ env: 'sit', enabled: true, console: false })).toBeNull(); }
    finally { console.warn = warn; delete (window as any).History; }
    expect((window as any).__CROSSHAIRS__).toBe(q);
    expect(q).toEqual([['setJourney', 'q1']]);
    delete (window as any).__CROSSHAIRS__;
  });
  it('feat-0002:input the facade never throws into page code and never replaces accessor or read-only globals', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    let set = 0;
    Object.defineProperty(window, '__lazy', { configurable: true, get() { throw new Error('not ready'); }, set() { set++; } });
    expect(() => (window as any).__CROSSHAIRS__.watchGlobal('__lazy')).not.toThrow();
    (window as any).__lazy = 5;
    expect(set).toBe(1);
    Object.defineProperty(window, '__ro', { configurable: true, writable: false, value: 1 });
    (window as any).__CROSSHAIRS__.watchGlobal('__ro');
    expect(Object.getOwnPropertyDescriptor(window, '__ro')).toMatchObject({ writable: false, value: 1 });
    expect(cx.coverage().limitations.join('\n')).toMatch(/__lazy is an accessor or read-only global/);
    delete (window as any).__lazy; delete (window as any).__ro;
  });
  it('feat-0002:input recordProfile is capped and ignores inherited names', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    for (let i = 0; i < 400; i++) cx.recordProfile(`m${i}`, 1);
    cx.recordProfile('toString', 1);
    expect(Object.keys(cx.snapshot().profiler).length).toBeLessThanOrEqual(256);
  });
});

describe('review 3 re-test follow-up', () => {
  it('feat-0007:input keys-and-types-only shapes scrub key names too (no phone number or UUID used as a key)', () => {
    const cx: any = boot({ env: 'uat', enabled: true, console: false, manifests: [remote('a'), remote('b')] })!;
    const v = (n: number) => JSON.stringify({ '+14155550101': n, 'user-550e8400-e29b-41d4-a716-446655440000': n });
    cx.wrapFn(() => localStorage.setItem('shared:carts', v(1)), meta('a', 'w'))();
    cx.wrapFn(() => localStorage.setItem('shared:carts', v(2)), meta('b', 'w'))();
    const out = JSON.stringify(cx.snapshot()) + JSON.stringify(cx.exportArtifacts({ limit: 512 }));
    expect(out).not.toMatch(/14155550101|550e8400/);
  });
});
