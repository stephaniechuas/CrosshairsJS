// Ideas 1 and 2 (zero-config setup), build side: feat-0021 identity, feat-0022 the registration a remote bundle
// carries, feat-0206 the shipped manifest, feat-0024 the host's runtime plugin, feat-0108 the dev sink.
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveIdentity, builtManifest, crosshairsUnplugin, transformSource, manifestModuleCode, manifestAssetName, federationOf, MANIFEST_MODULE } from '../src/index.js';
import { pluginCrosshairs, withFederationRuntimePlugin, lazyDevSink, FEDERATION_RUNTIME_PLUGIN, MF_RSBUILD_PLUGIN } from '../src/rsbuild.js';

const app = (manifest?: unknown, raw?: string) => {
  const root = mkdtempSync(join(tmpdir(), 'cx-zc-'));
  if (raw !== undefined) writeFileSync(join(root, 'crosshairs.manifest.json'), raw);
  else if (manifest !== undefined) writeFileSync(join(root, 'crosshairs.manifest.json'), JSON.stringify(manifest));
  return root;
};
const noGit = () => null;
const SRC = `import { x } from './x';\nexport function save() { return x; }\n`;
const CJS = `const x = require('./x');\nfunction save() { return x; }\nmodule.exports = { save };\n`;
const sandboxRoot = resolve(__dirname, '../../../examples/mf-sandbox');

/** The plugin's hooks with a fake webpack/Rspack compiler that records emitted assets. */
function harness(opts: Record<string, unknown>, fed?: Record<string, unknown>, existing: string[] = []) {
  const raw: any = (crosshairsUnplugin as any).raw(opts, { framework: 'rspack' });
  const assets = new Map<string, string>(existing.map((n) => [n, 'theirs']));
  let processAssets: () => void = () => {};
  class ModuleFederationPlugin { _options = fed; }
  const compiler: any = {
    options: { plugins: fed ? [new ModuleFederationPlugin()] : [], resolve: {} },
    webpack: {
      DefinePlugin: class { apply() {} },
      Compilation: { PROCESS_ASSETS_STAGE_REPORT: 5000 },
      sources: { RawSource: class { constructor(public s: string) {} } },
    },
    hooks: { thisCompilation: { tap: (_n: string, f: any) => f({ getAsset: (n: string) => assets.get(n), emitAsset: (n: string, s: any) => assets.set(n, s.s), hooks: { processAssets: { tap: (_o: any, cb: any) => { processAssets = cb; } } } }) } },
  };
  raw.rspack(compiler);
  return { raw, assets, emit: () => processAssets() };
}

describe('feat-0021 resolve mfe, ownerTeam and buildId', () => {
  it('feat-0021:happy the manifest names the MFE and team, git gives the build, and one line says where each came from', () => {
    const root = app({ mfe: 'remote-search', ownerTeam: 'team-search' });
    const id = resolveIdentity({ root, gitCommit: () => 'abc123def456', env: {} });
    expect(id).toMatchObject({ mfe: 'remote-search', ownerTeam: 'team-search', buildId: 'abc123def456', sources: { mfe: 'manifest', ownerTeam: 'manifest', buildId: 'git' }, role: 'remote', warnings: [] });
    const log = vi.fn();
    const raw: any = (crosshairsUnplugin as any).raw({ enabled: true, root, log, buildId: 'b1' }, { framework: 'rspack' });
    raw.transform(SRC, join(root, 'src/a.ts'));
    raw.transform(SRC, join(root, 'src/b.ts'));
    expect(log.mock.calls.map((c) => c[0])).toEqual(['[crosshairs] mfe=remote-search (manifest) ownerTeam=team-search (manifest) buildId=b1 (option)']);
  });

  it('feat-0021:fallback no git and no CI give "local"; no manifest falls back to the federation name; nothing at all leaves the build uninstrumented', () => {
    const root = app();
    expect(resolveIdentity({ root, gitCommit: noGit, env: {}, federationName: 'remote_search', ownerTeam: 't' })).toMatchObject({ mfe: 'remote_search', buildId: 'local', sources: { mfe: 'federation', buildId: 'default' } });
    const bare = resolveIdentity({ root, gitCommit: noGit, env: {} });
    expect(bare.mfe).toBeNull();
    expect(bare.warnings.join('\n')).toMatch(/not instrumented/);
    const log = vi.fn();
    const raw: any = (crosshairsUnplugin as any).raw({ enabled: true, root, log }, { framework: 'rspack' });
    expect(raw.transform(SRC, join(root, 'src/a.ts'))).toBeNull();
    expect(log.mock.calls.map((c) => c[0]).join('\n')).toMatch(/warning: no MFE id/);
  });

  it('feat-0021:input the federation name is used as it is; blank options count as unset; a full commit is shortened; bad JSON is reported', () => {
    const root = app({ ownerTeam: 'team-search' });
    const id = resolveIdentity({ root, mfe: '  ', buildId: '', federationName: 'remote_search', env: { GITHUB_SHA: 'a'.repeat(40) } });
    expect(id).toMatchObject({ mfe: 'remote_search', buildId: 'a'.repeat(12), sources: { mfe: 'federation', buildId: 'ci' } });
    expect(resolveIdentity({ root: app(undefined, '{ nope'), gitCommit: noGit, env: {} }).warnings.join('\n')).toMatch(/not valid JSON; ignored/);
    expect(resolveIdentity({ root: app(undefined, '[1]'), gitCommit: noGit, env: {} }).warnings.join('\n')).toMatch(/not a JSON object/);
    expect(resolveIdentity({ root: app({ mfeId: 'old', team: 'team-old' }), gitCommit: noGit, env: {} })).toMatchObject({ mfe: 'old', ownerTeam: 'team-old' });
  });

  it('feat-0021:order options beat the manifest, the manifest beats CI, CI beats git; a disagreement is reported', () => {
    const root = app({ mfe: 'm', ownerTeam: 'tm', buildId: 'from-manifest' });
    const git = vi.fn(() => 'gitsha');
    expect(resolveIdentity({ root, mfe: 'o', ownerTeam: 'to', buildId: 'from-option', env: { CI_COMMIT_SHA: 'ci' }, gitCommit: git })).toMatchObject({ mfe: 'o', ownerTeam: 'to', buildId: 'from-option' });
    const r = resolveIdentity({ root, env: { CI_COMMIT_SHA: 'ci' }, gitCommit: git });
    expect(r.buildId).toBe('from-manifest');
    expect(resolveIdentity({ root: app({ mfe: 'm', ownerTeam: 't' }), env: { CI_COMMIT_SHA: 'ci' }, gitCommit: git }).buildId).toBe('ci');
    expect(git).not.toHaveBeenCalled();
    const w = resolveIdentity({ root, mfe: 'o', ownerTeam: 'to', env: {}, gitCommit: noGit }).warnings.join('\n');
    expect(w).toMatch(/option mfe "o" differs from the manifest's "m"/);
    expect(w).toMatch(/option ownerTeam "to" differs/);
  });
});

describe('feat-0022 the registration a remote bundle carries', () => {
  it('feat-0022:happy each instrumented ES module imports the one virtual module, which carries the stamped manifest', () => {
    const root = app({ $schema: 's', mfe: 'cart', ownerTeam: 'team-cart', approved: { write: ['storage::local::cart:*'] } });
    const { raw } = harness({ enabled: true, root, buildId: 'b7', log: () => {} });
    expect(raw.transform(SRC, join(root, 'src/a.ts')).code.startsWith(`import "${MANIFEST_MODULE}";`)).toBe(true);
    const resolved = raw.resolveId(MANIFEST_MODULE);
    expect(raw.loadInclude(resolved)).toBe(true);
    const code = raw.load(resolved);
    expect(code).toContain('"buildId":"b7"');
    expect(code).not.toContain('$schema');
    expect(code).not.toMatch(/\bimport\b/); // no runtime is bundled into the remote
  });

  it('feat-0022:fallback no source manifest, registerManifest false, a host or a disabled build: nothing is injected', () => {
    const none = harness({ enabled: true, root: app(), mfe: 'cart', ownerTeam: 't', log: () => {} }).raw;
    expect(none.transform(SRC, 'src/a.ts').code).not.toContain(MANIFEST_MODULE);
    expect(none.load(none.resolveId(MANIFEST_MODULE))).toBe('export {};\n');
    const root = app({ mfe: 'cart', ownerTeam: 't' });
    expect(harness({ enabled: true, root, registerManifest: false, log: () => {} }).raw.transform(SRC, 'src/a.ts').code).not.toContain(MANIFEST_MODULE);
    expect(harness({ enabled: true, root: app({ mfe: 'host', ownerTeam: 't', role: 'host' }), log: () => {} }).raw.transform(SRC, 'src/a.ts').code).not.toContain(MANIFEST_MODULE);
    const off = harness({ enabled: false, root }).raw;
    expect(off.resolveId(MANIFEST_MODULE)).toBeNull();
    expect(off.transformInclude(join(root, 'src/a.ts'))).toBe(false);
  });

  it('feat-0022:input feat-0005:input a CommonJS file never gets the import, so module.exports keeps working', () => {
    expect(transformSource(CJS, { mfe: 'cart', ownerTeam: 't', buildId: 'b', relPath: 'a.js', manifestModule: MANIFEST_MODULE })!.code).not.toContain(MANIFEST_MODULE);
    expect(transformSource(SRC, { mfe: 'cart', ownerTeam: 't', buildId: 'b', relPath: 'a.ts', manifestModule: MANIFEST_MODULE })!.code).toContain(MANIFEST_MODULE);
  });

  it('feat-0022:order feat-0005:order the import comes first, so the manifest is registered before any function of the module runs', () => {
    const out = transformSource(SRC, { mfe: 'cart', ownerTeam: 't', buildId: 'b', relPath: 'a.ts', manifestModule: MANIFEST_MODULE })!.code;
    expect(out.indexOf(MANIFEST_MODULE)).toBeLessThan(out.indexOf('__cxBase'));
    expect(manifestModuleCode({ mfe: 'a', ownerTeam: 't' })).toMatch(/^const m = \{"mfe":"a","ownerTeam":"t"\};/);
  });
});

describe('feat-0206 the manifest ships next to the remote entry', () => {
  it('feat-0206:happy a remote build writes crosshairs.manifest.json with the build id beside remoteEntry.js; the source is untouched', () => {
    const source = { mfe: 'cart', ownerTeam: 'team-cart', approved: { read: ['win::__X__'] } };
    const root = app(source);
    const h = harness({ enabled: true, root, buildId: 'b9', log: () => {} }, { name: 'remote_cart', filename: 'remoteEntry.js', exposes: { './mount': './src/mount' } });
    h.emit();
    expect(JSON.parse(h.assets.get('crosshairs.manifest.json')!)).toEqual({ ...source, buildId: 'b9' });
    expect(JSON.parse(readFileSync(join(root, 'crosshairs.manifest.json'), 'utf8'))).toEqual(source);
  });

  it('feat-0206:fallback no source, an emitManifest false, a host or a disabled build: no file', () => {
    const fed = { name: 'r', filename: 'remoteEntry.js' };
    for (const opts of [{ root: app(), mfe: 'c', ownerTeam: 't' }, { root: app({ mfe: 'c', ownerTeam: 't' }), emitManifest: false }, { root: app({ mfe: 'h', ownerTeam: 't', role: 'host' }) }]) {
      const h = harness({ enabled: true, log: () => {}, ...opts }, fed);
      h.emit();
      expect(h.assets.size).toBe(0);
    }
    const off = harness({ enabled: false, root: app({ mfe: 'c', ownerTeam: 't' }) }, fed);
    off.emit();
    expect(off.assets.size).toBe(0);
  });

  it('feat-0206:input an entry in a subfolder puts the file in that folder; a team copy already in the output is kept', () => {
    expect(manifestAssetName('static/js/remoteEntry.js')).toBe('static/js/crosshairs.manifest.json');
    expect(manifestAssetName('/remoteEntry.js')).toBe('crosshairs.manifest.json');
    expect(manifestAssetName(undefined)).toBe('crosshairs.manifest.json');
    const log = vi.fn();
    const h = harness({ enabled: true, root: app({ mfe: 'c', ownerTeam: 't' }), log }, { name: 'r', filename: 'remoteEntry.js' }, ['crosshairs.manifest.json']);
    h.emit(); h.emit();
    expect(h.assets.get('crosshairs.manifest.json')).toBe('theirs');
    expect(log.mock.calls.filter((c) => /already in the build output/.test(c[0]))).toHaveLength(1);
  });

  it('feat-0206:order the federation plugin is found on the compiler whatever its place in the plugin list, and builtManifest never edits the source object', () => {
    class ModuleFederationPluginV1 { _options = { name: 'r1', filename: 'remoteEntry.js' }; }
    expect(federationOf({ options: { plugins: [{}, null, new ModuleFederationPluginV1()] } })).toMatchObject({ name: 'r1' });
    expect(federationOf({ options: { plugins: [{ _options: { name: 'x' } }] } })).toBeNull();
    const id = resolveIdentity({ root: app({ mfe: 'c', ownerTeam: 't' }), buildId: 'b', env: {} });
    const before = JSON.stringify(id.manifest);
    builtManifest(id);
    expect(JSON.stringify(id.manifest)).toBe(before);
  });
});

/** A fake Rsbuild api with the Module Federation plugin's exposed options. */
function rsbuild(mfOptions: Record<string, unknown> | null, root: string) {
  let options = mfOptions;
  let merged: any = null;
  const mf = mfOptions ? { getOptions: () => options, registerOptionsTransformer: (t: any) => { options = t(options); } } : undefined;
  const api = {
    context: { rootPath: root },
    useExposed: (name: string) => (name === MF_RSBUILD_PLUGIN ? mf : undefined),
    modifyRsbuildConfig: (fn: any) => { merged = fn({}, { mergeRsbuildConfig: (_a: any, b: any) => b }); },
  };
  return { api, options: () => options, merged: () => merged };
}

describe('feat-0024 the Rsbuild plugin adds the federation runtime plugin on hosts', () => {
  it('feat-0024:happy a host gets the runtime plugin; the remote name map is not needed', () => {
    // The sandbox root: an app that has @crosshairsjs/runtime installed (its host manifest has role "host").
    const r = rsbuild({ name: 'shell', remotes: {} }, sandboxRoot + '/host');
    pluginCrosshairs({ enabled: true, buildId: 'h1' }).setup(r.api);
    expect(r.options()!.runtimePlugins).toEqual([FEDERATION_RUNTIME_PLUGIN]);
  });

  it('feat-0024:fallback no federation plugin, federationPlugin false or a disabled build: nothing is added and the build goes on', () => {
    const none = rsbuild(null, app({ mfe: 'host', ownerTeam: 't', role: 'host' }));
    expect(() => pluginCrosshairs({ enabled: true }).setup(none.api)).not.toThrow();
    for (const o of [{ enabled: true, federationPlugin: false }, { enabled: false }]) {
      const r = rsbuild({ name: 'shell' }, app({ mfe: 'host', ownerTeam: 't', role: 'host' }));
      pluginCrosshairs(o).setup(r.api);
      expect(r.options()!.runtimePlugins).toBeUndefined();
    }
  });

  it('feat-0024:input a remote that exposes modules is left alone; one already listed (path or tuple) is not added twice', () => {
    const remote = rsbuild({ name: 'remote_cart', exposes: { './mount': './src/mount' } }, app({ mfe: 'cart', ownerTeam: 't' }));
    pluginCrosshairs({ enabled: true }).setup(remote.api);
    expect(remote.options()!.runtimePlugins).toBeUndefined();
    expect(withFederationRuntimePlugin({ runtimePlugins: ['./src/crosshairs-federation.ts'] }).runtimePlugins).toHaveLength(1);
    expect(withFederationRuntimePlugin({ runtimePlugins: [['@crosshairsjs/runtime/federation-plugin', {}]] }).runtimePlugins).toHaveLength(1);
    expect(withFederationRuntimePlugin({ runtimePlugins: ['other'] }).runtimePlugins).toEqual(['other', FEDERATION_RUNTIME_PLUGIN]);
  });

  it('feat-0024:order the federation name feeds the identity when the manifest names no MFE', () => {
    const r = rsbuild({ name: 'remote_search', exposes: { './a': './a' } }, app({ ownerTeam: 'team-search' }));
    pluginCrosshairs({ enabled: true, buildId: 'b' }).setup(r.api);
    expect(r.merged().tools.styleLoader.attributes['data-crosshairs-mfe']).toBe('remote_search');
  });
});

describe('feat-0108 the dev sink on rsbuild dev', () => {
  const call = (mw: any, url: string) => new Promise<{ next: boolean; status?: number }>((done) => {
    const res: any = { statusCode: 200, setHeader() {}, writeHead(s: number) { this.statusCode = s; return this; }, end() { done({ next: false, status: this.statusCode }); } };
    mw({ url, method: 'GET', headers: {}, on() {} }, res, () => done({ next: true }));
  });

  it('feat-0108:happy it is mounted through setupMiddlewares (dev only) and serves the sink routes from the app root', async () => {
    const r = rsbuild({ name: 'shell' }, sandboxRoot);
    pluginCrosshairs({ enabled: true, buildId: 'b' }).setup(r.api);
    const setups = r.merged().dev.setupMiddlewares;
    const mws: any[] = [];
    setups[0]({ unshift: (m: any) => mws.unshift(m), push: (m: any) => mws.push(m) });
    expect(mws).toHaveLength(1);
    expect(await call(mws[0], '/somewhere-else')).toEqual({ next: true });
    expect((await call(mws[0], '/__crosshairs/nothing-here')).next).toBe(false);
    expect(r.merged().server).toBeUndefined(); // nothing for build or preview
  });

  it('feat-0108:fallback the package not installed: one warning, every request passes through', async () => {
    const log = vi.fn();
    const mw = lazyDevSink(app(), {}, log);
    expect(await call(mw, '/__crosshairs/flush')).toEqual({ next: true });
    expect(await call(mw, '/__crosshairs/flush')).toEqual({ next: true });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/dev sink not mounted/);
  });

  it('feat-0108:input devSink false, a disabled build, or middleware options passed through', () => {
    for (const o of [{ enabled: true, devSink: false }, { enabled: false }]) {
      const r = rsbuild({ name: 'shell' }, sandboxRoot);
      pluginCrosshairs(o).setup(r.api);
      expect(r.merged().dev).toBeUndefined();
    }
    const r = rsbuild({ name: 'shell' }, sandboxRoot);
    pluginCrosshairs({ enabled: true, devSink: { base: '/__sink' } }).setup(r.api);
    expect(r.merged().dev.setupMiddlewares).toHaveLength(1);
  });

  it('feat-0108:order the first request waits for the sink to load instead of missing it', async () => {
    const mw = lazyDevSink(sandboxRoot, { base: '/__sink' });
    const first = call(mw, '/__sink/x'); // before preload finished
    expect((await first).next).toBe(false);
  });
});

describe('Stage 4 audit fixes (build side)', () => {
  it('feat-0206:input an output folder that is the source folder never gets the manifest written over the source', () => {
    const root = app({ mfe: 'c', ownerTeam: 't' });
    const log = vi.fn();
    const raw: any = (crosshairsUnplugin as any).raw({ enabled: true, root, log }, { framework: 'rspack' });
    const assets = new Map<string, string>(); let cb: () => void = () => {};
    raw.rspack({ options: { plugins: [], resolve: {}, output: { path: root } }, webpack: { DefinePlugin: class { apply() {} }, Compilation: { PROCESS_ASSETS_STAGE_REPORT: 1 }, sources: { RawSource: class { constructor(public s: string) {} } } }, hooks: { thisCompilation: { tap: (_n: string, f: any) => f({ getAsset: () => undefined, emitAsset: (n: string, x: any) => assets.set(n, x.s), hooks: { processAssets: { tap: (_o: any, c: any) => { cb = c; } } } }) } } });
    cb();
    expect(assets.size).toBe(0);
    expect(log.mock.calls.map((c) => c[0]).join('\n')).toMatch(/not written over it/);
    expect(JSON.parse(readFileSync(join(root, 'crosshairs.manifest.json'), 'utf8'))).toEqual({ mfe: 'c', ownerTeam: 't' });
  });

  it('feat-0024:fallback a host that cannot import @crosshairsjs/runtime gets a warning, not a failed build', () => {
    const r = rsbuild({ name: 'shell' }, app({ mfe: 'host', ownerTeam: 't', role: 'host' }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    pluginCrosshairs({ enabled: true, buildId: 'b' }).setup(r.api);
    expect(r.options()!.runtimePlugins).toBeUndefined();
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/runtime plugin not added/);
    log.mockRestore();
  });

  it('feat-0021:fallback a disabled Rsbuild build reads no manifest and runs no git', () => {
    const r = rsbuild({ name: 'shell' }, '/nonexistent-root');
    pluginCrosshairs({ enabled: false }).setup(r.api);
    expect(r.merged().tools.rspack.plugins).toHaveLength(1);
    expect(r.merged().tools.styleLoader).toBeUndefined();
  });
});

describe('feat-0023 the bundle declares its federation name', () => {
  it('feat-0023:integration the virtual module sends the Module Federation name with the stamp; a build with no federation plugin sends none', () => {
    const root = app({ mfe: 'cart', ownerTeam: 'team-cart' });
    const withFed = harness({ enabled: true, root, buildId: 'b', log: () => {} }, { name: 'remote_cart', filename: 'remoteEntry.js' }).raw;
    expect(withFed.load(withFed.resolveId(MANIFEST_MODULE))).toContain('"federationName":"remote_cart"');
    const noFed = harness({ enabled: true, root, buildId: 'b', log: () => {} }).raw;
    expect(noFed.load(noFed.resolveId(MANIFEST_MODULE))).not.toContain('federationName');
  });
});
