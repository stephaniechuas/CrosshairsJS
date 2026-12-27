// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { boot, getCrosshairs, checkCrosshairsInvariants } from '../src/index.js';
import type { Crosshairs } from '../src/collector.js';
import type { FnMeta } from '../src/types.js';

const manifests = [
  { mfe: 'remote-react', ownerTeam: 'team-cart', buildId: 'rr-1', approved: { read: ['storage::local::shared:*'], write: ['storage::local::rr:*', 'storage::local::shared:prefs', 'storage::local::session_id'] }, css: { scopePrefix: '.rr-' } },
  { mfe: 'remote-angular', ownerTeam: 'team-checkout', buildId: 'ra-1', approved: { read: ['storage::local::shared:*'], write: ['storage::local::shared:prefs'] }, css: { scopePrefix: '.ra-' } },
];
const meta = (mfe: string, symbol: string, extra: Partial<FnMeta> = {}): FnMeta => ({ mfe, file: `src/${symbol}.ts`, line: 1, symbol, ...extra });
const tick = () => new Promise<void>((r) => window.setTimeout(r, 5));

let cx: Crosshairs;
const pristineSetItem = Storage.prototype.setItem;
beforeEach(() => { localStorage.clear(); cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false })!; });
afterEach(() => { getCrosshairs()?.reset(); document.head.innerHTML = ''; });

describe('pre-mount boot & transparency', () => {
  it('feat-0001:order is idempotent: second boot returns the same collector and does not double-wrap', () => {
    const hooked = Storage.prototype.setItem;
    expect(hooked).not.toBe(pristineSetItem);
    const again = boot({ env: 'sit', activate: true });
    expect(again).toBe(cx);
    expect(Storage.prototype.setItem).toBe(hooked);
    localStorage.setItem('rr:x', '1');
    expect(cx.snapshot().trail.filter((e) => e.resource === 'storage::local::rr:x')).toHaveLength(1);
    expect(cx.bootPhase).toBe('pre-mount');
  });
  it('feat-0002:happy preserves descriptors, names, lengths and return values', () => {
    for (const name of ['setItem', 'getItem', 'removeItem', 'clear'] as const) {
      const d = Object.getOwnPropertyDescriptor(Storage.prototype, name)!;
      const fn = d.value as Function;
      expect(fn.name).toBe(name);
      expect({ w: d.writable, e: d.enumerable, c: d.configurable }).toEqual({ w: true, e: true, c: true });
    }
    expect(Storage.prototype.getItem.length).toBe(1);
    localStorage.setItem('rr:y', 'v');
    expect(localStorage.getItem('rr:y')).toBe('v');
    expect(localStorage.setItem('rr:z', 'w')).toBeUndefined();
  });
  it('feat-0002:fallback contains collector faults: app write succeeds, error recorded, nothing thrown', () => {
    cx.__debug.injectHookFault('storage');
    expect(() => localStorage.setItem('rr:f', '1')).not.toThrow();
    expect(localStorage.getItem('rr:f')).toBe('1');
    cx.__debug.clearFaults();
    expect(cx.snapshot().instrumentationErrors.some((e) => /injected collector fault/.test(e.message))).toBe(true);
  });
  it('feat-0002:order reset() restores pristine prototypes', () => {
    cx.reset();
    expect(Storage.prototype.setItem).toBe(pristineSetItem);
    expect((window as any).__CROSSHAIRS__).toBeUndefined();
  });
});

describe('prototype reinstatement (event-driven, no periodic clobbering)', () => {
  it('feat-0003:happy re-chains around a downstream patch at the next checkpoint and records exactly once', () => {
    const ours = Storage.prototype.setItem;
    const calls: string[] = [];
    // An MFE "polyfill" that captured our wrapper and replaces the prototype method after boot.
    Storage.prototype.setItem = function (this: Storage, k: string, v: string) { calls.push(k); return ours.call(this, k, v); };
    const downstream = Storage.prototype.setItem;
    cx.mount('remote-react'); // checkpoint
    expect(Storage.prototype.setItem).not.toBe(downstream);
    expect(cx.hookState('Storage.setItem')).toBe('rechained');
    localStorage.setItem('rr:chain', '1');
    expect(calls).toEqual(['rr:chain']);
    expect(cx.snapshot().trail.filter((e) => e.resource === 'storage::local::rr:chain' && e.op === 'write')).toHaveLength(1);
    cx.reset();
    expect(Storage.prototype.setItem).toBe(downstream); // teardown hands the slot back to the downstream patch
    Storage.prototype.setItem = pristineSetItem;
  });
  it('feat-0003:integration leaves a Zone-style delegating patch untouched', async () => {
    const ours = window.setTimeout;
    const zoneLike: any = function (this: unknown, cb: any, ms?: number) { return (ours as any).call(this, cb, ms); };
    zoneLike.__zone_symbol__OriginalDelegate = ours;
    (window as any).setTimeout = zoneLike;
    cx.checkpoint('test');
    expect(window.setTimeout).toBe(zoneLike);
    expect(cx.hookState('setTimeout')).toBe('zone-chained');
    (window as any).setTimeout = ours;
  });
});

describe('governance cards & attribution', () => {
  it('feat-0201:happy feat-0004:happy Info card for undeclared read with exact attribution from fnMeta', () => {
    const readCart = cx.wrapFn(() => localStorage.getItem('host:secret-sauce'), meta('remote-angular', 'readCart', { enclosingComponent: 'CheckoutComponent', kind: 'method' }));
    readCart();
    const ev = cx.snapshot().trail.find((e) => e.resource === 'storage::local::host:secret-sauce')!;
    expect(ev).toMatchObject({ card: 'info', mfe: 'remote-angular', callingComponent: 'CheckoutComponent', attributionSource: 'fn-meta-enclosing', attributionConfidence: 'exact' });
  });
  it('feat-0201:happy Yellow cross-MFE clobber on a declared shared sub-key, with before/after previews', () => {
    cx.reset(); cx = boot({ env: 'sit', activate: true, manifests, autoFlush: false, payloadPolicy: 'previews' })!; // SIT stores keys and types unless previews are opted in
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: { code: 'SGD' }, locale: 'en-SG' })), meta('remote-angular', 'initPrefs'))();
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: 'USD', locale: 'en-SG' })), meta('remote-react', 'savePrefs', { kind: 'component' }))();
    const s = cx.snapshot();
    const v = s.governanceViolationsByResource['storage::local::shared:prefs'].find((x) => x.rule === 'cross-mfe-clobber')!;
    expect(v).toMatchObject({ card: 'yellow', mfe: 'remote-react', previousWriter: 'remote-angular', subKey: 'currency', ownerTeam: 'team-cart', buildId: 'rr-1', callingComponent: 'savePrefs', attributionConfidence: 'exact' });
    expect(v.before).toContain('SGD');
    expect(s.lastWriterByResource['storage::local::shared:prefs'].map((w) => w.mfe)).toEqual(['remote-angular', 'remote-react']);
  });
  it('feat-0201:happy feat-0007:happy Red card for a secret written to shared storage, value never recorded', () => {
    const secret = 'CANARY-sess-7f3a9c';
    cx.wrapFn(() => localStorage.setItem('session_id', secret), meta('remote-react', 'login'))();
    const s = cx.snapshot();
    expect(s.cards.red).toBe(1);
    expect(s.governanceViolationsByResource['storage::local::session_id'][0]).toMatchObject({ card: 'red', rule: 'secret-write' });
    expect(JSON.stringify(s)).not.toContain(secret);
  });
  it('feat-0202:happy Yellow zombie write when a timer fires after unmount (epoch mismatch)', async () => {
    const epoch = cx.mount('remote-react');
    // The timer fires after the teardown grace (T_grace, 250 ms); a write inside the grace is not a zombie.
    cx.wrapFn(() => { window.setTimeout(cx.wrapFn(() => localStorage.setItem('rr:lastSeen', '1'), meta('remote-react', 'Cart.persist', { enclosingComponent: 'Cart' })), 300); }, meta('remote-react', 'Cart', { kind: 'component' }))();
    cx.unmount('remote-react', epoch);
    await new Promise((r) => setTimeout(r, 340));
    const ev = cx.snapshot().trail.find((e) => e.resource === 'storage::local::rr:lastSeen')!;
    expect(ev).toMatchObject({ zombie: true, card: 'yellow', rule: 'zombie-write', epoch });
  });
  it('feat-0004:happy,fallback async-parent inheritance through setTimeout is "inherited"; native async/await is "unknown"', async () => {
    cx.mount('remote-react');
    cx.wrapFn(() => { window.setTimeout(() => localStorage.setItem('rr:timer', '1'), 0); }, meta('remote-react', 'Cart', { kind: 'component' }))();
    const sync = cx.wrapFn(async () => { await Promise.resolve(); localStorage.setItem('rr:afterAwait', '1'); }, meta('remote-react', 'syncPrefs'));
    await sync();
    await tick();
    const t = cx.snapshot().trail;
    expect(t.find((e) => e.resource === 'storage::local::rr:timer')).toMatchObject({ mfe: 'remote-react', callingComponent: 'Cart', attributionSource: 'async-parent', attributionConfidence: 'inherited' });
    expect(t.find((e) => e.resource === 'storage::local::rr:afterAwait')).toMatchObject({ mfe: null, callingComponent: null, attributionConfidence: 'unknown', offendingSymbol: null });
  });
  it('feat-0201:happy CustomEvent cycles are carded with causal depth and source chain', () => {
    let hops = 0;
    const bus = document.createElement('div'); // jsdom's global window object is a proxy in vitest; use a node as the bus
    bus.addEventListener('ping', () => { if (hops++ < 2) bus.dispatchEvent(new CustomEvent('pong')); });
    bus.addEventListener('pong', () => { bus.dispatchEvent(new CustomEvent('ping')); });
    bus.dispatchEvent(new CustomEvent('ping', { detail: { authToken: 'zzz', n: 1 } }));
    const s = cx.snapshot();
    const cyc = s.governanceViolationsByResource['custom-event::ping'].find((v) => v.rule === 'event-cycle');
    expect(cyc).toBeTruthy();
    const first = s.trail.find((e) => e.resource === 'custom-event::ping')!;
    expect(first.after).toContain('[REDACTED]');
    expect(Math.max(...s.trail.filter((e) => e.kind === 'event').map((e) => e.causalDepth ?? 0))).toBeGreaterThan(2);
  });
  it('feat-0201:happy CSS custom property collisions and selector bleed', () => {
    const add = (mfe: string, css: string) => { const st = document.createElement('style'); st.setAttribute('data-crosshairs-mfe', mfe); st.textContent = css; document.head.appendChild(st); };
    add('remote-react', ':root { --brand-color: #e11; } .rr-card { color: var(--brand-color); }');
    add('remote-angular', ':root { --brand-color: #06c; } button { border-radius: 0; } .rr-card .x { margin: 0 }');
    const s = cx.snapshot();
    expect(s.governanceViolationsByResource['css-var::--brand-color'].some((v) => v.rule === 'css-var-collision' && v.previousWriter === 'remote-react')).toBe(true);
    expect(s.governanceViolationsByResource['css-rule::remote-angular::button'][0].rule).toBe('css-selector-bleed');
    expect(s.governanceViolationsByResource['css-rule::remote-angular::.rr-card .x'][0].rule).toBe('css-selector-bleed');
  });

  it('feat-0201:happy same class name styled by two MFEs: Yellow only where a value is overridden, and no self-recorded CSS reads', () => {
    const add = (mfe: string, css: string) => { const st = document.createElement('style'); st.setAttribute('data-crosshairs-mfe', mfe); st.textContent = css; document.head.appendChild(st); };
    add('remote-react', '.promo-badge { color: red; padding: 2px; }');
    add('remote-angular', '.promo-badge { color: blue; padding: 2px; }');
    const s = cx.snapshot();
    const v = s.governanceViolationsByResource['css-class::.promo-badge::color'][0];
    expect(v).toMatchObject({ card: 'yellow', rule: 'css-class-collision', mfe: 'remote-angular', previousWriter: 'remote-react' });
    expect(s.governanceViolationsByResource['css-class::.promo-badge::padding']).toBeUndefined();
    expect(s.trail.filter((e) => e.kind === 'css' && e.op === 'read')).toEqual([]);
  });
});

describe('causality discrimination', () => {
  const clobber = () => {
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: { code: 'SGD', symbol: 'S$' } })), meta('remote-angular', 'initPrefs'))();
    cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: 'USD' })), meta('remote-react', 'savePrefs'))();
  };
  it('feat-0101:happy confirmed: victim consumed the clobbered value in the same causal chain', () => {
    clobber();
    const checkout = cx.wrapFn(() => {
      const p = JSON.parse(localStorage.getItem('shared:prefs')!);
      return p.currency.symbol.toUpperCase();
    }, meta('remote-angular', 'CheckoutComponent.total', { enclosingComponent: 'CheckoutComponent', kind: 'method' }));
    let err: unknown;
    try { checkout(); } catch (e) { err = e; }
    const inc = cx.reportError(err, { source: 'angular.ErrorHandler', mfe: 'remote-angular' })!;
    expect(inc.causalityStatus).toBe('confirmed');
    expect(inc.enforceable).toBe(true);
    expect(inc.causalRecord).toMatchObject({ resource: 'storage::local::shared:prefs', relation: 'consumed', writer: { mfe: 'remote-react', rule: 'cross-mfe-clobber' }, victim: { mfe: 'remote-angular', journey: 'CheckoutComponent' } });
    expect(cx.snapshot().cards.red).toBe(1);
  });
  it('feat-0101:fallback correlated: an unrelated error after a Yellow mutation is not promoted to confirmed', async () => {
    clobber();
    await tick(); // new task / chain
    const inc = cx.reportError(new TypeError('unrelated render bug'), { source: 'test', mfe: 'host' })!;
    expect(inc.causalityStatus).toBe('correlated');
    expect(inc.enforceable).toBe(false);
    expect(inc.causalRecord?.relation).toBe('temporal');
    const s = cx.snapshot();
    expect(s.cards.red).toBe(0);
    expect(s.redCards[0]).toMatchObject({ rule: 'causal-chain', causalityStatus: 'correlated', enforceable: false });
  });
  it('feat-0101:fallback,order unknown: nothing to relate; first-error freeze keeps the first incident', () => {
    const a = cx.reportError(new Error('first'), { source: 'test' })!;
    expect(a.causalityStatus).toBe('unknown');
    const b = cx.reportError(new Error('second'), { source: 'test' })!;
    expect(b.incidentId).toBe(a.incidentId);
    expect(cx.snapshot().frozen).toBe(true);
  });
});

describe('invariants', () => {
  it('feat-0502:happy,input pass on a healthy session and fail on a doctored snapshot', () => {
    localStorage.setItem('rr:a', '1');
    cx.wrapFn(() => localStorage.setItem('session_id', 'CANARY-xyz'), meta('remote-react', 'login'))();
    const s = cx.snapshot();
    const r = checkCrosshairsInvariants(s, { secrets: ['CANARY-xyz'] });
    expect(r.failures).toEqual([]);
    const bad = structuredClone(s);
    bad.trail.reverse();
    bad.trail[0].after = 'CANARY-xyz';
    const r2 = checkCrosshairsInvariants(bad, { secrets: ['CANARY-xyz'] });
    expect(r2.ok).toBe(false);
    expect(r2.failures.join('\n')).toMatch(/sequence not strictly increasing/);
    expect(r2.failures.join('\n')).toMatch(/raw secret leaked/);
  });
});
