// @vitest-environment jsdom
// fix-0401: logout() reports drained only when every batch reached every enabled sink.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { boot, getCrosshairs } from '../src/index.js';

const W = window as any;
const origFetch = W.fetch;
const sink = (status: number) => vi.fn(async () => new Response('{}', { status }));
const start = (fetch: any, extra: Record<string, unknown> = {}) => {
  W.fetch = fetch;
  const cx: any = boot({ env: 'sit', activate: true, autoFlush: false, console: false, sinkUrl: '/__crosshairs', ...extra })!;
  localStorage.setItem('rr:a', '1');
  return cx;
};
afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* gone */ }
  W.fetch = origFetch;
  localStorage.clear(); sessionStorage.clear();
  try { delete W.__CROSSHAIRS__; } catch { /* non-configurable */ }
});

describe('fix-0401 logout() drained', () => {
  it('fix-0401:happy a sink that accepts the batch gives drained true, and the session rotates', async () => {
    const cx = start(sink(200));
    const before = cx.envelope().sessionId;
    const r = await cx.logout({ maxWaitMs: 1000 });
    expect(r).toMatchObject({ drained: true, previousSessionId: before });
    expect(r.sessionId).not.toBe(before);
  });

  it('fix-0401:fallback a sink that refuses the batch gives drained false, and logout still rotates', async () => {
    const cx = start(sink(403));
    const before = cx.envelope().sessionId;
    const r = await cx.logout({ maxWaitMs: 1000 });
    expect(r.drained).toBe(false);
    expect(r.sessionId).not.toBe(before);
  });

  it('fix-0401:input no sink, or an odd maxWaitMs, gives drained false and never throws', async () => {
    const f = sink(200);
    W.fetch = f;
    const cx: any = boot({ env: 'sit', activate: true, autoFlush: false, console: false })!;
    expect((await cx.logout()).drained).toBe(false); // nothing left the tab
    for (const maxWaitMs of [-5, Number.NaN, 1e9]) await expect(cx.logout({ maxWaitMs })).resolves.toHaveProperty('drained');
    expect(f).not.toHaveBeenCalled();
  });

  it('fix-0401:order a batch refused before logout does not count against a logout whose own batch got through', async () => {
    let status = 403;
    const cx = start(vi.fn(async () => new Response('{}', { status })));
    expect(await cx.flush('manual')).toBe(false);
    status = 200;
    expect((await cx.logout({ maxWaitMs: 1000 })).drained).toBe(true);
  });

  it('fix-0401:integration drained false matches the end health report: the sink status counts the refused batch as a failure', async () => {
    const cx = start(sink(403));
    const r = await cx.logout({ maxWaitMs: 1000 });
    expect(r.drained).toBe(false);
    expect(cx.status().sinks[0]).toMatchObject({ sent: 0, failures: 1 });
  });

  it('fix-0401:fallback a kill while a batch waits to be retried gives drained false', async () => {
    const cx = start(vi.fn(async () => new Response('{}', { status: 500 })));
    const p = cx.logout({ maxWaitMs: 3000 });
    await new Promise((r) => setTimeout(r, 50));
    cx.kill('remote');
    expect((await p).drained).toBe(false);
  });

  it('fix-0401:order a logout batch pushed out of a full queue gives drained false', async () => {
    const pending: Array<() => void> = [];
    const cx = start(vi.fn(() => new Promise((r) => pending.push(() => r(new Response('{}', { status: 200 }))))));
    void cx.flush(); void cx.flush();
    const p = cx.logout({ maxWaitMs: 3000 });
    for (let i = 0; i < 8; i++) void cx.flush('route');
    const pump = setInterval(() => pending.splice(0).forEach((f) => f()), 5);
    try {
      const t0 = Date.now();
      const r = await p;
      expect(Date.now() - t0).toBeLessThan(2500); // it ended on delivery, not on the wait
      expect(r.drained).toBe(false);
    } finally { clearInterval(pump); }
  });

  it('fix-0401:input maxWaitMs NaN falls back to the default wait, and the wait timer is cleared once logout ends', async () => {
    const handles: unknown[] = []; const cleared: unknown[] = [];
    const st = W.setTimeout, ct = W.clearTimeout;
    W.setTimeout = (fn: any, ms: number, ...a: any[]) => { const h = st(fn, ms, ...a); if (ms === 1500) handles.push(h); return h; };
    W.clearTimeout = (h: any) => { cleared.push(h); return ct(h); };
    try {
      const cx = start(sink(200));
      expect((await cx.logout({ maxWaitMs: Number.NaN })).drained).toBe(true);
      expect(handles).toHaveLength(1);
      expect(cleared).toContain(handles[0]);
    } finally { W.setTimeout = st; W.clearTimeout = ct; }
  });
});
