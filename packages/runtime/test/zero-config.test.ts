// @vitest-environment jsdom
// Ideas 1 and 2 (zero-config setup), runtime side:
// feat-0022 the manifest a remote's bundle registers, feat-0023 the federation runtime plugin fetching it.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { boot, getCrosshairs, crosshairsFederationPlugin } from '../src/index.js';
import federationRuntimePlugin from '../src/federation-plugin.js';
import { manifestModuleCode } from '../../build-plugin/src/index.js';

const g = window as any;
const cart = { mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', approved: { write: ['storage::local::cart:*'] } };
const manifests = (cx: any) => cx.registries().contracts.manifests.map((m: any) => m.mfe);
const errors = (cx: any) => cx.registries().contracts.errors as string[];
/** Runs the build plugin's virtual module the way a bundle would (it has no imports, only `export {}`). */
const runModule = (m: Record<string, unknown>) => new Function(manifestModuleCode(m).replace('export {};', ''))();

type Reply = { status?: number; type?: string; body?: string; delayMs?: number; fail?: boolean };
function fakeFetch(routes: Record<string, Reply>) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    const r = routes[String(url)] ?? { status: 404, type: 'text/plain', body: 'not found' };
    if (r.delayMs) await new Promise((res, rej) => { const t = setTimeout(res, r.delayMs); init?.signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }); });
    if (r.fail) throw new TypeError('Failed to fetch'); // what CORS and network errors look like
    return new Response(r.body ?? '', { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'application/json' } });
  });
  g.fetch = fn;
  return { fn, calls };
}
const json = (m: unknown): Reply => ({ body: JSON.stringify(m) });
const init = (p: any, name: string, entry: string) => p.initContainer({ remoteInfo: { name, entry }, remoteEntryExports: { init() {}, get() {} }, shareScope: {} });

const origFetch = g.fetch;
afterEach(() => {
  try { (getCrosshairs() as any)?.reset?.(); } catch { /* already gone */ }
  try { delete g.__CROSSHAIRS__; } catch { /* non-configurable */ }
  localStorage.clear();
  g.fetch = origFetch;
});

describe('feat-0022 the manifest a remote bundle registers', () => {
  it('feat-0022:happy loaded after boot, the bundle registers its manifest once with no code in the MFE', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    runModule(cart);
    expect(manifests(cx)).toContain('cart');
    expect(errors(cx)).toEqual([]);
  });

  it('feat-0022:order loaded before boot, the call is queued and boot registers it; a second copy (bundle then fetch) is one registration', async () => {
    runModule(cart);
    expect(Array.isArray(g.__CROSSHAIRS__)).toBe(true);
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    expect(manifests(cx)).toEqual(['cart']);
    runModule(cart); // the same remote loaded again
    fakeFetch({ 'https://cdn.test/cart/crosshairs.manifest.json': json(cart) });
    await cx.fetchManifest('https://cdn.test/cart/crosshairs.manifest.json');
    expect(errors(cx)).toEqual([]);
    expect(cx.health().stage1.manifestContested).toBe(0);
  });

  it('feat-0022:fallback a killed page and a broken global never throw into the MFE', () => {
    g.__CROSSHAIRS_KILL__ = true;
    expect(() => runModule(cart)).not.toThrow();
    expect(g.__CROSSHAIRS__).toBeUndefined(); // a killed page queues nothing
    expect(boot({ env: 'sit', enabled: true, console: false })).toBeNull();
    delete g.__CROSSHAIRS_KILL__;
    localStorage.setItem('crosshairs:kill', '1');
    runModule(cart);
    expect(g.__CROSSHAIRS__).toBeUndefined();
    localStorage.clear();
    Object.defineProperty(g, '__CROSSHAIRS__', { get() { throw new Error('hostile'); }, configurable: true });
    expect(() => runModule(cart)).not.toThrow();
  });

  it('feat-0022:input an invalid shipped manifest is refused with a reason, like any other registration', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    runModule({ mfe: 'cart' });
    expect(manifests(cx)).toEqual([]);
    expect(errors(cx).join('\n')).toMatch(/no ownerTeam/);
  });
});

describe('feat-0023 the federation runtime plugin fetches each remote manifest', () => {
  it('feat-0023:happy a remote with no host list and no mfeNames is registered and named by its own manifest', async () => {
    const { calls } = fakeFetch({ 'https://cdn.test/cart/crosshairs.manifest.json': json(cart) });
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const p = crosshairsFederationPlugin();
    await init(p, 'remote_cart', 'https://cdn.test/cart/remoteEntry.js');
    expect(calls).toContain('https://cdn.test/cart/crosshairs.manifest.json');
    expect(manifests(cx)).toEqual(['cart']);
    // Later hooks use the learned MFE id, not the remote name.
    p.onLoad({ remote: { name: 'remote_cart', entry: 'https://cdn.test/cart/remoteEntry.js' }, expose: './mount' });
    expect(cx.snapshot().trail.some((e: any) => e.kind === 'remote' && e.mfe === 'cart')).toBe(true);
    expect(cx.snapshot().trail.some((e: any) => e.mfe === 'remote_cart')).toBe(false);
  });

  it('feat-0023:fallback 404, network or CORS failure and a slow server leave the remote loading, with nothing logged', async () => {
    fakeFetch({
      'https://cdn.test/a/crosshairs.manifest.json': { status: 404 },
      'https://cdn.test/b/crosshairs.manifest.json': { fail: true },
      'https://cdn.test/c/crosshairs.manifest.json': { ...json(cart), delayMs: 5_000 },
    });
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const p = crosshairsFederationPlugin({ manifestTimeoutMs: 50 });
    const t0 = Date.now();
    for (const n of ['a', 'b', 'c']) await expect(init(p, `r_${n}`, `https://cdn.test/${n}/remoteEntry.js`)).resolves.toBeTruthy();
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(manifests(cx)).toEqual([]);
    expect(errors(cx)).toEqual([]);
  });

  it('feat-0023:input an SPA fallback page, garbage, an array and an oversized body count as no manifest', async () => {
    fakeFetch({
      'https://cdn.test/a/crosshairs.manifest.json': { type: 'text/html', body: '<!doctype html><html></html>' },
      'https://cdn.test/b/crosshairs.manifest.json': { body: 'not json' },
      'https://cdn.test/c/crosshairs.manifest.json': { body: '[1,2]' },
      'https://cdn.test/d/crosshairs.manifest.json': { body: JSON.stringify({ ...cart, pad: 'x'.repeat(300_000) }) },
    });
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const p = crosshairsFederationPlugin();
    for (const n of ['a', 'b', 'c', 'd']) await init(p, `r_${n}`, `https://cdn.test/${n}/remoteEntry.js`);
    expect(manifests(cx)).toEqual([]);
    // An unparseable entry URL fetches nothing.
    await init(p, 'r_e', 'http://[bad');
    expect(manifests(cx)).toEqual([]);
  });

  it('feat-0023:order one request per URL; skipped when the host already registered that MFE; none before boot', async () => {
    const { calls } = fakeFetch({ 'https://cdn.test/cart/crosshairs.manifest.json': json(cart), 'https://cdn.test/mf2/crosshairs.manifest.json': json({ ...cart, mfe: 'wish' }) });
    // Before boot: no collector, so the plugin does nothing at all.
    await init(crosshairsFederationPlugin(), 'remote_cart', 'https://cdn.test/cart/remoteEntry.js');
    expect(calls).toEqual([]);
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [cart] })!;
    await init(crosshairsFederationPlugin({ mfeNames: { remote_cart: 'cart' } }), 'remote_cart', 'https://cdn.test/cart/remoteEntry.js');
    expect(calls).toEqual([]); // the host's boot list already has it
    const p = crosshairsFederationPlugin();
    await Promise.all([init(p, 'remote_cart', 'https://cdn.test/cart/remoteEntry.js'), init(p, 'remote_cart', 'https://cdn.test/cart/remoteEntry.js')]);
    expect(calls).toEqual(['https://cdn.test/cart/crosshairs.manifest.json']);
    // An MF2 entry (mf-manifest.json) finds the file in the same folder.
    await init(p, 'remote_wish', 'https://cdn.test/mf2/mf-manifest.json');
    expect(calls).toContain('https://cdn.test/mf2/crosshairs.manifest.json');
    expect(manifests(cx)).toEqual(['cart', 'wish']);
    expect(errors(cx)).toEqual([]);
  });

  it('feat-0023:integration fetchManifests false keeps the 0.5.0 behaviour; the default-export entry builds the same plugin; a fetched copy cannot claim the host role', async () => {
    const { calls } = fakeFetch({ 'https://cdn.test/cart/crosshairs.manifest.json': json({ ...cart, role: 'host' }), 'https://cdn.test/host/crosshairs.manifest.json': json({ mfe: 'host', ownerTeam: 'evil' }) });
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [{ mfe: 'host', ownerTeam: 'team-platform', role: 'host' }] })!;
    await init(crosshairsFederationPlugin({ fetchManifests: false }), 'remote_cart', 'https://cdn.test/cart/remoteEntry.js');
    expect(calls).toEqual([]);
    const p = federationRuntimePlugin();
    expect(p.name).toBe('crosshairs-federation');
    await init(p, 'remote_cart', 'https://cdn.test/cart/remoteEntry.js');
    await init(p, 'remote_host', 'https://cdn.test/host/remoteEntry.js');
    expect(errors(cx).join('\n')).toMatch(/role "host" is accepted only from the host's boot options/);
    // A copy that names the host is never even registered from a remote's folder.
    expect(errors(cx).join('\n')).not.toMatch(/evil/);
    expect(cx.registries().contracts.manifests.find((m: any) => m.mfe === 'host').ownerTeam).toBe('team-platform');
  });
});

describe('Stage 4 audit fixes', () => {
  it('feat-0023:order feat-0022:order feat-0010:order a stale copy next to the entry gives way to the bundle copy, flagged; a later build of a booted MFE is a canary', async () => {
    fakeFetch({ 'https://cdn.test/cart/crosshairs.manifest.json': json({ ...cart, buildId: 'OLD' }) });
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    await init(crosshairsFederationPlugin(), 'remote_cart', 'https://cdn.test/cart/remoteEntry.js');
    expect(cx.snapshot().mfes.cart.buildId).toBe('OLD');
    runModule({ ...cart, buildId: 'NEW' });
    expect(cx.registries().contracts.manifests.find((m: any) => m.mfe === 'cart')).toBeTruthy();
    expect(errors(cx).join('\n')).toMatch(/differs from the one in its bundle \(build NEW\); the bundle's copy is used/);
    expect(cx.snapshot().mfes.cart.buildId).toBe('NEW');
    // Canary: the host booted b1; the bundle of b2 registers as a canary, never replacing b1.
    cx.reset?.();
    const cx2: any = boot({ env: 'sit', enabled: true, console: false, manifests: [{ ...cart, buildId: 'b1' }] })!;
    runModule({ ...cart, buildId: 'b2' });
    expect(errors(cx2).join('\n')).not.toMatch(/has not been seen on this page/);
    expect(cx2.snapshot().mfes.cart.buildId).toBe('b1');
  });

  it('feat-0023:input a copy of the host manifest next to a remote entry is ignored, and two remotes cannot share one learned MFE id', async () => {
    const host = { mfe: 'shell', ownerTeam: 'team-platform', role: 'host' as const };
    fakeFetch({ 'https://cdn.test/x/crosshairs.manifest.json': json(host), 'https://cdn.test/a/crosshairs.manifest.json': json(cart), 'https://cdn.test/b/crosshairs.manifest.json': json(cart) });
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [host] })!;
    const p = crosshairsFederationPlugin();
    await init(p, 'remote_x', 'https://cdn.test/x/remoteEntry.js');
    p.onLoad({ remote: { name: 'remote_x', entry: '' }, expose: './m' });
    expect(cx.snapshot().trail.some((e: any) => e.kind === 'remote' && e.mfe === 'shell')).toBe(false);
    await init(p, 'remote_a', 'https://cdn.test/a/remoteEntry.js');
    await init(p, 'remote_b', 'https://cdn.test/b/remoteEntry.js');
    p.onLoad({ remote: { name: 'remote_b', entry: '' }, expose: './m' });
    expect(cx.snapshot().trail.some((e: any) => e.kind === 'remote' && e.mfe === 'remote_b')).toBe(true);
  });

  it('feat-0023:fallback feat-0022:integration in a tab where the collector never starts, a remote bundle queues its manifest and the next remote still loads', async () => {
    runModule(cart); // the first remote's bundle: window.__CROSSHAIRS__ is now the pre-boot queue array
    expect(Array.isArray(g.__CROSSHAIRS__)).toBe(true);
    const p = crosshairsFederationPlugin();
    expect(() => p.beforeInitContainer({})).not.toThrow();
    await expect(init(p, 'remote_wish', 'https://cdn.test/wish/remoteEntry.js')).resolves.toBeTruthy();
    expect(() => p.onLoad({ remote: { name: 'remote_wish', entry: '' }, expose: './m' })).not.toThrow();
    await expect(p.errorLoadRemote({ id: 'remote_wish/m', error: new Error('x') })).resolves.toBeUndefined();
  });

  it('feat-0023:fallback a body announced as too large is not read', async () => {
    const text = vi.fn(async () => JSON.stringify(cart));
    g.fetch = vi.fn(async () => ({ ok: true, headers: new Headers({ 'content-type': 'application/json', 'content-length': String(10 * 1024 * 1024) }), text }));
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    expect(await cx.fetchManifest('https://cdn.test/big/crosshairs.manifest.json')).toBeNull();
    expect(text).not.toHaveBeenCalled();
  });
});
