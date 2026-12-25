// @vitest-environment jsdom
// Ideas 1 and 2 (zero-config setup), runtime side:
// feat-0022 the manifest a remote's bundle registers, feat-0023 the federation runtime plugin naming the remote by it.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { boot, getCrosshairs, crosshairsFederationPlugin } from '../src/index.js';
import federationRuntimePlugin from '../src/federation-plugin.js';
import { manifestModuleCode } from '../../build-plugin/src/index.js';

const g = window as any;
const cart = { mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', approved: { write: ['storage::local::cart:*'] } };
const page = () => g.__CROSSHAIRS__;
const manifests = (cx: any) => cx.registries().contracts.manifests.map((m: any) => m.mfe);
const errors = (cx: any) => cx.registries().contracts.errors as string[];
/** Runs the build plugin's virtual module the way a bundle would (it has no imports, only `export {}`). */
const runModule = (m: Record<string, unknown>, federationName?: string) => new Function(manifestModuleCode(m, federationName).replace('export {};', ''))();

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

  it('feat-0022:order feat-0010:order loaded before boot it is queued and boot registers it; again is one registration; a later build from a bundle is a canary', () => {
    runModule(cart);
    expect(Array.isArray(g.__CROSSHAIRS__)).toBe(true);
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    expect(manifests(cx)).toEqual(['cart']);
    runModule(cart); // the same remote loaded again
    expect(errors(cx)).toEqual([]);
    // A second build of the same remote on the page: it notes its stamp first, so it registers as a canary, b1 stays.
    runModule({ ...cart, buildId: 'b2' });
    expect(errors(cx).join('\n')).not.toMatch(/has not been seen on this page/);
    expect(cx.snapshot().mfes.cart.buildId).toBe('b1');
  });

  it('feat-0022:integration feat-0010:integration a remote manifest passed to boot() is accepted with a warning, and the remote\'s own copy replaces it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = { mfe: 'shell', ownerTeam: 'team-platform', role: 'host' as const };
    const cx: any = boot({ env: 'sit', enabled: true, console: true, manifests: [host, { ...cart, buildId: 'b1', approved: { write: ['*'] } }] })!;
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/boot\(\) got remote manifests \(cart\)/);
    expect(manifests(cx)).toEqual(['cart', 'shell']);
    // Code that is not the remote's bundle (no build stamp) still can't replace it.
    expect(page().registerManifest({ ...cart, buildId: 'b1' })).toBe(false);
    // The remote's own bundle (stamp first, same team) replaces the host's copy, even with another build.
    runModule({ ...cart, buildId: 'b2' });
    expect(cx.snapshot().mfes.cart.buildId).toBe('b2');
    expect(cx.registries().contracts.manifests.find((m: any) => m.mfe === 'cart').write).toBe(1);
    // The host's own manifest is never replaced this way.
    runModule({ mfe: 'shell', ownerTeam: 'team-platform', buildId: 'x' });
    expect(cx.registries().contracts.manifests.find((m: any) => m.mfe === 'shell').ownerTeam).toBe('team-platform');
    expect(errors(cx).join('\n')).toMatch(/host's manifest is set at boot/);
    warn.mockRestore();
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


describe('feat-0023 the federation runtime plugin names each remote by its bundle', () => {
  const trailMfes = (cx: any) => cx.snapshot().trail.filter((e: any) => e.kind === 'remote').map((e: any) => e.mfe);

  it('feat-0023:happy fix-0003:happy with no mfeNames map, a remote is recorded under the MFE id its bundle declared', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const p = crosshairsFederationPlugin();
    runModule(cart, 'remote_cart'); // the remote's first module ran
    p.onLoad({ remote: { name: 'remote_cart', entry: 'https://cdn.test/cart/remoteEntry.js' }, expose: './mount' });
    expect(trailMfes(cx)).toContain('cart');
    expect(trailMfes(cx)).not.toContain('remote_cart');
  });

  it('feat-0023:fallback no declaration keeps the remote name; an mfeNames entry always wins; nothing is fetched', async () => {
    const fetch = vi.fn(); g.fetch = fetch;
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    runModule(cart, 'remote_cart');
    const p = crosshairsFederationPlugin({ mfeNames: { remote_cart: 'cart-override' } });
    await init(p, 'remote_cart', 'https://cdn.test/cart/remoteEntry.js');
    await init(p, 'remote_other', 'https://cdn.test/other/remoteEntry.js');
    expect(trailMfes(cx)).toEqual(expect.arrayContaining(['cart-override', 'remote_other']));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('feat-0023:input a bad federation name is ignored, and a second MFE cannot take a name already declared', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    cx.registerStamp({ mfe: 'x', ownerTeam: 't', buildId: 'b', sv: 1, federationName: 'bad name<script>' }, true);
    expect(cx.remoteMfe('bad name<script>')).toBeNull();
    runModule(cart, 'remote_cart');
    runModule({ mfe: 'evil', ownerTeam: 'team-evil', buildId: 'e1' }, 'remote_cart');
    expect(cx.remoteMfe('remote_cart')).toBe('cart');
    expect(cx.remoteMfe(42 as any)).toBeNull();
  });

  it('feat-0023:order events before the bundle ran keep the remote name; events after it use the MFE id', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const p = crosshairsFederationPlugin();
    await init(p, 'remote_cart', 'https://cdn.test/cart/remoteEntry.js'); // container init: no module ran yet
    runModule(cart, 'remote_cart');
    p.onLoad({ remote: { name: 'remote_cart', entry: '' }, expose: './mount' });
    const t = trailMfes(cx);
    expect(t[0]).toBe('remote_cart');
    expect(t[t.length - 1]).toBe('cart');
  });

  it('feat-0023:fallback feat-0022:integration fix-0003:order in a tab where the collector never starts, a remote bundle queues its manifest and the next remote still loads', async () => {
    runModule(cart); // the first remote's bundle: window.__CROSSHAIRS__ is now the pre-boot queue array
    expect(Array.isArray(g.__CROSSHAIRS__)).toBe(true);
    const p = crosshairsFederationPlugin();
    expect(() => p.beforeInitContainer({})).not.toThrow();
    await expect(init(p, 'remote_wish', 'https://cdn.test/wish/remoteEntry.js')).resolves.toBeTruthy();
    expect(() => p.onLoad({ remote: { name: 'remote_wish', entry: '' }, expose: './m' })).not.toThrow();
    await expect(p.errorLoadRemote({ id: 'remote_wish/m', error: new Error('x') })).resolves.toBeUndefined();
  });

  it('fix-0003:fallback fix-0003:integration before the host boots, a page object from another runtime copy never makes a hook throw, and each hook hands back its args', async () => {
    g.__CROSSHAIRS__ = { attachRemote() {} }; // no checkpoint, no recordRemote
    const p = crosshairsFederationPlugin();
    const a = {}; const b = { remote: { name: 'remote_cart', entry: '' }, expose: './m' };
    expect(p.beforeInitContainer(a)).toBe(a);
    expect(p.onLoad(b)).toBe(b);
  });

  it('fix-0003:input a checkpoint that throws stays inside the plugin', () => {
    g.__CROSSHAIRS__ = { attachRemote() {}, recordRemote() {}, checkpoint() { throw new Error('old runtime'); } };
    const p = crosshairsFederationPlugin();
    expect(() => p.beforeInitContainer({})).not.toThrow();
    expect(() => p.onLoad({ remote: { name: 'r', entry: '' } })).not.toThrow();
  });

  it('feat-0023:integration the default-export entry for runtimePlugins builds the same plugin', () => {
    expect(federationRuntimePlugin().name).toBe('crosshairs-federation');
  });
});

describe('feat-0022 a remote registers only when it runs', () => {
  it('feat-0022:order feat-0023:order a remote described at container init gets its team once its bundle registers', async () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [{ mfe: 'host', ownerTeam: 'team-platform', role: 'host' }] })!;
    g.fetch = vi.fn(async () => new Response('', { status: 404 }));
    const p = crosshairsFederationPlugin({ mfeNames: { remote_cart: 'cart' } });
    await init(p, 'remote_cart', 'https://cdn.test/cart/remoteEntry.js');
    expect(cx.snapshot().remotes.find((r: any) => r.mfe === 'cart').ownerTeam).toBeUndefined();
    runModule(cart, 'remote_cart');
    expect(cx.snapshot().remotes.find((r: any) => r.mfe === 'cart').ownerTeam).toBe('team-cart');
    expect(manifests(cx)).toEqual(['cart', 'host']);
  });
});

describe('Stage 4 re-audit fixes', () => {
  it('feat-0023:integration with no mfeNames map, a remote described at container init and named later by its bundle is one compliance row, not a false unstamped one', async () => {
    g.fetch = vi.fn(async () => new Response('', { status: 404 }));
    const cx: any = boot({ env: 'sit', enabled: true, console: false })!;
    const p = crosshairsFederationPlugin();
    const container = { init() {}, get: async () => () => ({}) };
    await p.initContainer({ remoteInfo: { name: 'remote_cart', entry: 'https://cdn.test/cart/remoteEntry.js' }, remoteEntryExports: container, shareScope: {} });
    runModule(cart, 'remote_cart');
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', sv: 1, pv: '0.5.0' });
    await container.get('./mount');
    const rows = cx.compliance();
    expect(rows.map((r: any) => r.mfe)).toEqual(['cart']);
    expect(rows[0]).toMatchObject({ stamp: 'stamped', manifest: 'present' });
    expect(cx.snapshot().remotes.find((r: any) => r.mfe === 'cart').ownerTeam).toBe('team-cart');
  });

  it('feat-0023:input a federation name cannot map to the host or to an MFE that already has one, and the first claim wins', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [{ mfe: 'shell', ownerTeam: 'team-platform', role: 'host' }] })!;
    cx.registerStamp({ mfe: 'shell', ownerTeam: 'team-platform', buildId: 'h', sv: 1, federationName: 'remote_x' }, true);
    expect(cx.remoteMfe('remote_x')).toBeNull();
    runModule(cart, 'remote_cart');
    cx.registerStamp({ mfe: 'cart', ownerTeam: 'team-cart', buildId: 'b1', sv: 1, federationName: 'remote_cart_2' }, true);
    expect(cx.remoteMfe('remote_cart_2')).toBeNull();
  });

  it('feat-0022:order feat-0010:order replacing a host-passed copy is recorded; when the pinned build itself runs, another build is a canary', () => {
    const cx: any = boot({ env: 'sit', enabled: true, console: false, manifests: [{ ...cart, buildId: 'b1' }] })!;
    runModule({ ...cart, buildId: 'b2', approved: { write: ['storage::local::cart:*', 'win::__X__'] } });
    expect(errors(cx).join('\n')).toMatch(/remote's own manifest \(build b2\) replaced the copy the host passed to boot\(\) \(build b1\), with different approvals/);
    cx.reset?.();
    const cx2: any = boot({ env: 'sit', enabled: true, console: false, manifests: [{ ...cart, buildId: 'b1' }] })!;
    runModule({ ...cart, buildId: 'b1' }); // the pinned build runs: identical, nothing happens
    runModule({ ...cart, buildId: 'b2' }); // a second build on the same page
    expect(cx2.snapshot().mfes.cart.buildId).toBe('b1');
    expect(errors(cx2).join('\n')).not.toMatch(/replaced the copy/);
  });
});
