// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest';
import { boot, type Crosshairs } from '@crosshairsjs/runtime';
import { CrosshairsErrorHandler, createAngularAdapter, registerOverlayContainer } from '../src/index.js';

const W = window as any;
const tick = (ms = 5) => new Promise<void>((r) => W.setTimeout(r, ms));
let cx: Crosshairs;
let oursSetTimeout: Function;
let oursThen: Function;

beforeAll(async () => {
  cx = boot({ env: 'sit', activate: true, autoFlush: false, manifests: [{ mfe: 'remote-angular', ownerTeam: 'team-checkout', approved: { write: ['storage::local::ra:*'] } }] })!;
  oursSetTimeout = W.setTimeout;
  oursThen = Promise.prototype.then;
  await import('zone.js'); // Zone loads AFTER pre-mount boot, exactly like a lazily loaded Angular remote
});

describe('Zone.js loaded after pre-mount boot', () => {
  it('feat-0003:integration Zone patches on top of Crosshairs and keeps Crosshairs as its delegate', () => {
    expect(W.Zone).toBeTruthy();
    expect(W.setTimeout).not.toBe(oursSetTimeout);
    expect(W.setTimeout.__zone_symbol__OriginalDelegate).toBe(oursSetTimeout);
  });
  it('feat-0003:order checkpoint marks hooks zone-chained and never clobbers Zone (identity stable across checkpoints)', async () => {
    const zoneSetTimeout = W.setTimeout;
    const zoneThen = Promise.prototype.then;
    for (let i = 0; i < 3; i++) { cx.checkpoint('test-' + i); await tick(10); }
    expect(W.setTimeout).toBe(zoneSetTimeout);
    expect(cx.hookState('setTimeout')).toBe('zone-chained');
    const snap = cx.snapshot();
    expect(snap.zoneDetectedAtSeq).toBeGreaterThan(0);
    expect(snap.bootPhase).toBe('pre-mount');
    expect(snap.trail.some((e) => e.op === 'hook-rechained' && e.note === 'setTimeout')).toBe(false);
    // Zone's private microtask drain no longer runs through the then-hook.
    expect((Object.getPrototypeOf(Promise.resolve()) as any).__zone_symbol__then === oursThen).toBe(false);
    void zoneThen;
  });
  it('feat-0003:integration Zone propagation is preserved through the chained hooks', async () => {
    const Zone = W.Zone;
    let seen = '';
    Zone.current.fork({ name: 'probe' }).run(() => { W.setTimeout(() => { seen = Zone.current.name; }, 0); });
    await tick(20);
    expect(seen).toBe('probe');
  });
  it('feat-0004:integration feat-0003:integration Crosshairs still inherits async-parent context through Zone and records exactly once', async () => {
    const meta = { mfe: 'remote-angular', file: 'src/checkout.component.ts', line: 9, symbol: 'CheckoutComponent.later', enclosingComponent: 'CheckoutComponent', kind: 'method' as const };
    cx.wrapFn(() => { W.setTimeout(() => localStorage.setItem('ra:later', '1'), 0); }, meta)();
    await tick(20);
    const evs = cx.snapshot().trail.filter((e) => e.resource === 'storage::local::ra:later');
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ mfe: 'remote-angular', callingComponent: 'CheckoutComponent', attributionSource: 'async-parent', attributionConfidence: 'inherited' });
  });
});

describe('Angular adapter', () => {
  it('feat-0018:happy feat-0101:integration ErrorHandler reports into the collector with the MFE and freezes the first incident', () => {
    const errSpy = console.error; console.error = () => {};
    new CrosshairsErrorHandler('remote-angular').handleError(new Error('checkout exploded'));
    console.error = errSpy;
    const inc = cx.incidentArtifact()!;
    expect(inc.error).toMatchObject({ mfe: 'remote-angular', source: 'angular.ErrorHandler', message: 'checkout exploded' });
  });
  it('feat-0018:happy resolves overlay containers and component hosts from the DOM', () => {
    const overlay = document.createElement('div');
    const host = document.createElement('ra-dialog') as any;
    host.__ngContext__ = 1;
    const btn = document.createElement('button');
    host.appendChild(btn); overlay.appendChild(host); document.body.appendChild(overlay);
    registerOverlayContainer(overlay, 'remote-angular');
    expect(createAngularAdapter().resolveFromDom!(btn)).toEqual({ component: 'ra-dialog', mfe: 'remote-angular' });
  });
});
