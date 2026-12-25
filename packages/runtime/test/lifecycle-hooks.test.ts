// @vitest-environment jsdom
// feat-0026: onMfeRegistered, the second lifecycle hook a plugin can hang off. feat-0403: what the two hooks share.
import { describe, it, expect, afterEach } from 'vitest';
import { boot, crosshairsCall, getCrosshairs, MAX_PLUGIN_HOOKS, type MfeRegistration } from '../src/index.js';

const page = () => (window as any).__CROSSHAIRS__;
const host = { mfe: 'host', ownerTeam: 'team-platform', role: 'host' as const, buildId: 'h1' };
const cart = { mfe: 'cart', ownerTeam: 'team-cart', buildId: 'c1', approved: { write: ['storage::local::cart:*'] } };
const search = { mfe: 'search', ownerTeam: 'team-search', buildId: 's1' };
const reg = (m: { mfe: string; ownerTeam: string; buildId?: string }, extra: Partial<MfeRegistration> = {}): MfeRegistration =>
  ({ mfe: m.mfe, ownerTeam: m.ownerTeam, buildId: m.buildId ?? null, role: 'remote', canary: false, ...extra });
const errors = (cx: any): string[] => cx.registries().contracts.errors;
const team = (cx: any, mfe: string) => cx.registries().contracts.manifests.find((m: any) => m.mfe === mfe)?.ownerTeam;

afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* gone */ }
  localStorage.clear(); sessionStorage.clear();
  try { delete (window as any).__CROSSHAIRS__; } catch { /* non-configurable */ }
});

describe('feat-0026 onMfeRegistered', () => {
  it('feat-0026:happy a plugin is told when a remote registers its own manifest, once, with who owns it', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const seen: MfeRegistration[] = [];
    expect(cx.onMfeRegistered((r: MfeRegistration) => seen.push(r))).toBe(true);
    expect(page().registerManifest(cart)).toBe(true); // the remote's bundle, when it runs
    expect(seen).toEqual([reg(cart)]);
    expect(team(cx, 'cart')).toBe('team-cart'); // core still registered it
  });

  it('feat-0026:fallback a repeat or a rejected manifest signals nothing', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    page().registerManifest(cart);
    const seen: MfeRegistration[] = [];
    cx.onMfeRegistered((r: MfeRegistration) => seen.push(r));
    seen.length = 0; // drop the replay
    expect(page().registerManifest({ ...cart })).toBe(true); // build plugin and runtime plugin both registering
    expect(page().registerManifest({ mfe: 'x' })).toBe(false); // no ownerTeam
    expect(page().registerManifest({ ...cart, ownerTeam: 'team-other' })).toBe(false); // contested outside dev
    expect(seen).toEqual([]);
  });

  it('feat-0026:fallback feat-0403:fallback a hook that throws is ignored: the manifest is in force, later hooks still run, the error is noted', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const seen: string[] = [];
    cx.onMfeRegistered(() => { throw new Error('plugin bug'); });
    cx.onMfeRegistered((r: MfeRegistration) => seen.push(r.mfe));
    expect(page().registerManifest(cart)).toBe(true);
    expect(seen).toEqual(['cart']);
    expect(cx.snapshot().instrumentationErrors).toContainEqual(expect.objectContaining({ hook: 'plugin.mfeRegistered', message: 'plugin bug' }));
  });

  it('feat-0026:fallback a page with no plugin keeps no registration queue, and a chain of signals leaves none behind', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [host] })!;
    expect(page().registerManifest(cart)).toBe(true);
    expect(cx.registrationQueue).toEqual([]); // nothing queued with no hook
    cx.onMfeRegistered((r: MfeRegistration) => { if (r.mfe === 'search') throw Object.create(null); });
    expect(page().registerManifest(search)).toBe(true);
    expect(cx.registrationQueue).toEqual([]);
    expect(team(cx, 'cart')).toBe('team-cart');
  });

  it('feat-0026:fallback feat-0403:fallback a hook that throws a value with no text still leaves core as it was', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const odd = () => { throw Object.create(null); };
    const later: string[] = [];
    expect(cx.onMfeRegistered(odd)).toBe(true);
    cx.onMfeRegistered((r: MfeRegistration) => later.push(r.mfe));
    expect(page().registerManifest(cart)).toBe(true);
    expect(later).toEqual(['cart']);
    expect(() => cx.onMfeRegistered(odd)).not.toThrow(); // its replay of cart throws inside the hook
    cx.onBeforeLogout(odd);
    const old = cx.envelope().sessionId;
    expect((await cx.logout({ maxWaitMs: 0 })).sessionId).not.toBe(old);
    expect(cx.snapshot().instrumentationErrors).toContainEqual(expect.objectContaining({ hook: 'plugin.beforeLogout', message: 'unprintable error' }));
  });

  it('feat-0026:fallback feat-0403:fallback a killed collector signals no plugin', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const seen: string[] = [];
    cx.onMfeRegistered((r: MfeRegistration) => seen.push(r.mfe));
    cx.onBeforeLogout(() => seen.push('logout'));
    cx.kill('test');
    cx.registerManifest(cart);
    await cx.logout({ maxWaitMs: 0 });
    expect(seen).toEqual([]);
  });

  it('feat-0026:input a non-function or a ninth hook is refused', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    expect(cx.onMfeRegistered('nope')).toBe(false);
    expect(cx.onMfeRegistered(null)).toBe(false);
    for (let n = 1; n <= MAX_PLUGIN_HOOKS; n++) expect(cx.onMfeRegistered(() => undefined)).toBe(true);
    expect(cx.onMfeRegistered(() => undefined)).toBe(false);
  });

  it('feat-0026:input what a hook gets is read-only: changing it changes nothing in core', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    let got: any;
    cx.onMfeRegistered((r: any) => { got = r; r.ownerTeam = 'team-evil'; });
    page().registerManifest(cart);
    expect(Object.isFrozen(got)).toBe(true);
    expect(got.ownerTeam).toBe('team-cart');
    expect(team(cx, 'cart')).toBe('team-cart');
  });

  it('feat-0026:input a hook that keeps registering new manifests stops at the cap and the page goes on', () => {
    const cx: any = boot({ env: 'dev', console: false })!;
    let n = 0;
    cx.onMfeRegistered(() => { page().registerManifest({ ...search, buildId: undefined, css: { tokens: [`--t${n++}`] } }); });
    expect(page().registerManifest(cart)).toBe(true);
    expect(n).toBe(256); // 256 signals, then the chain is dropped
    expect(errors(cx).some((e) => /kept registering manifests/.test(e))).toBe(true);
    expect(page().registerManifest({ ...cart, buildId: 'c2' })).toBe(false); // unrelated: unseen build, as before
  });

  it('feat-0026:order a plugin added late is replayed what is already in force: the host, remotes and canaries', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [host] })!;
    page().registerManifest(cart);
    page().registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'c2', sv: 1, pv: '0.5.0' });
    expect(page().registerManifest({ ...cart, buildId: 'c2' })).toBe(true); // a canary build seen on this page
    const seen: MfeRegistration[] = [];
    cx.onMfeRegistered((r: MfeRegistration) => seen.push(r));
    expect(seen).toEqual([reg(host, { role: 'host' }), reg(cart), reg(cart, { buildId: 'c2', canary: true })]);
  });

  it('feat-0026:order queued before boot, the hook still hears about a manifest queued ahead of it', () => {
    const seen: string[] = [];
    crosshairsCall('registerManifest', cart);
    crosshairsCall('onMfeRegistered', (r: MfeRegistration) => seen.push(r.mfe));
    crosshairsCall('registerManifest', search);
    boot({ env: 'sit', enabled: true, console: false });
    expect(seen).toEqual(['cart', 'search']);
  });

  it('feat-0026:order a hook that registers another manifest: every hook hears about it after the current one, once', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const a: string[] = []; const b: string[] = []; const late: string[] = [];
    cx.onMfeRegistered((r: MfeRegistration) => { a.push(r.mfe); if (r.mfe === 'cart') { page().registerManifest(search); cx.onMfeRegistered((x: MfeRegistration) => late.push(x.mfe)); } });
    cx.onMfeRegistered((r: MfeRegistration) => b.push(r.mfe));
    page().registerManifest(cart);
    expect(a).toEqual(['cart', 'search']);
    expect(b).toEqual(['cart', 'search']);
    expect(late).toEqual(['cart', 'search']); // replay of cart, then search from the queue: no duplicate
  });

  it("feat-0026:integration the remote's own copy replacing the one the host passed to boot() is signalled as the new registration", () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [host, cart] })!;
    const seen: MfeRegistration[] = [];
    cx.onMfeRegistered((r: MfeRegistration) => seen.push(r));
    seen.length = 0;
    page().registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'c3', sv: 1, pv: '0.5.0' });
    expect(page().registerManifest({ ...cart, buildId: 'c3' })).toBe(true);
    expect(seen).toEqual([reg(cart, { buildId: 'c3' })]);
    const late: MfeRegistration[] = [];
    cx.onMfeRegistered((r: MfeRegistration) => late.push(r));
    expect(late).toEqual([reg(host, { buildId: 'h1', role: 'host' }), reg(cart, { buildId: 'c3' })]); // the host's copy is gone, not a canary
  });

  it('feat-0026:integration feat-0403:integration plugin hooks are on the page facade, and plugin time is not counted as collector overhead', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const busy = () => { const t = Date.now(); while (Date.now() - t < 5) { /* a slow plugin */ } };
    expect(page().onMfeRegistered(busy)).toBe(true);
    expect(page().onBeforeLogout(busy)).toBe(true);
    page().registerManifest(cart);
    await cx.logout({ maxWaitMs: 0 });
    expect(cx.snapshot().telemetry.hookLatencyMs.p95).toBeLessThan(4); // each plugin call took 5ms
  });
});

describe('feat-0403 onBeforeLogout, shared with onMfeRegistered', () => {
  it('feat-0403:input a before-logout hook that throws is noted under plugin.beforeLogout', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    cx.onBeforeLogout(() => { throw new Error('plugin bug'); });
    await cx.logout({ maxWaitMs: 0 });
    expect(cx.snapshot().instrumentationErrors).toContainEqual(expect.objectContaining({ hook: 'plugin.beforeLogout' }));
  });
});
