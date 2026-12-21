// @vitest-environment jsdom
// Regression tests for the third review's findings (P0 glob hang, P1s). Each test reproduces the reviewer's probe.
import { describe, it, expect, afterEach } from 'vitest';
import { boot, getCrosshairs, matchResource } from '../src/index.js';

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
  it('matches like a glob', () => {
    expect(matchResource('storage::local::rr:*', 'storage::local::rr:a')).toBe(true);
    expect(matchResource('*:b', 'a:b')).toBe(true);
    expect(matchResource('a*', 'b')).toBe(false);
    expect(matchResource('a**c', 'abbc')).toBe(true);
    expect(matchResource('a*b*c', 'acb')).toBe(false);
    expect(matchResource('*', '')).toBe(true);
    expect(matchResource('a.b*', 'aXb1')).toBe(false); // no regex meta-characters
  });
  it('pathological patterns finish fast', () => {
    const t0 = performance.now();
    expect(matchResource('*a*a*a*a*a*a*a*a*a*a*a*a*b', 'storage::local::' + 'a'.repeat(60))).toBe(false);
    expect(matchResource('storage::local::*:*:*:*:*:*:v2', 'storage::local::' + 'k:'.repeat(500))).toBe(false);
    expect(performance.now() - t0).toBeLessThan(50);
  });
  it("another remote's multiWriter pattern no longer stalls declared writes", () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [remote('b')] })!;
    (window as any).__CROSSHAIRS__.registerManifest({ mfe: 'x', ownerTeam: 'tx', multiWriter: ['storage::local::*:*:*:*:*:*:v2'] });
    const w = cx.wrapFn(() => localStorage.setItem('b:' + 'k:'.repeat(60), '1'), meta('b', 'save'));
    const t0 = performance.now(); w();
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe('review 3 P1: storm folding keeps each event its own attribution', () => {
  it('a rare write during a family storm carries its own symbol, file and line', () => {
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
  it('a cross-MFE clobber during a storm is attributed to the writer that clobbered', () => {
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
