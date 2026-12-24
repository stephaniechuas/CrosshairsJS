// Real Rsbuild + Module Federation builds of test/fixtures/zero-config with pluginCrosshairs() and no options.
// Rsbuild and Module Federation come from the sandbox's dependencies, so this package needs no new ones.
// Needs `pnpm build` first (the host resolves @crosshairsjs/runtime/federation-plugin from its dist).
import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, mkdtempSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pluginCrosshairs } from '../src/rsbuild.js';

const sandbox = resolve(__dirname, '../../../examples/mf-sandbox');
const fixtures = resolve(__dirname, 'fixtures/zero-config');
const req = createRequire(join(sandbox, 'package.json'));
const out = mkdtempSync(join(tmpdir(), 'cx-rsbuild-'));
const logs: string[] = [];

async function build(app: 'host' | 'remote', mf: Record<string, unknown>, enabled = true) {
  const { createRsbuild } = req('@rsbuild/core');
  const { pluginModuleFederation } = req('@module-federation/rsbuild-plugin');
  const dist = join(out, `${app}-${enabled ? 'on' : 'off'}`);
  const log = console.log;
  console.log = (...a: unknown[]) => { const s = a.map(String).join(' '); if (s.startsWith('[crosshairs]')) logs.push(s); };
  try {
    const rsbuild = await createRsbuild({
      cwd: join(fixtures, app),
      loadEnv: false,
      rsbuildConfig: {
        mode: 'production',
        logLevel: 'error',
        source: { entry: { index: './src/index.ts' } },
        output: { distPath: { root: dist }, sourceMap: false, cleanDistPath: true },
        html: undefined,
        resolve: { alias: {} },
        tools: { htmlPlugin: false, rspack: { resolve: { modules: ['node_modules', join(sandbox, 'node_modules')] } } },
        plugins: [pluginModuleFederation({ dts: false, ...mf }), pluginCrosshairs({ enabled, env: 'sit' })],
      },
    });
    await rsbuild.build();
  } finally { console.log = log; }
  return dist;
}
const text = (dist: string) => (readdirSync(dist, { recursive: true }) as string[]).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(dist, f), 'utf8')).join('\n');

let remoteOn = '', remoteOff = '', hostOn = '', hostOff = '';
beforeAll(async () => {
  if (!existsSync(resolve(__dirname, '../../runtime/dist/federation-plugin.js'))) throw new Error('run pnpm build first');
  // The host app depends on @crosshairsjs/runtime (it boots it): link it the way a package manager would. Git-ignored.
  for (const pkg of ['runtime', 'dev-middleware']) {
    const link = join(fixtures, `host/node_modules/@crosshairsjs/${pkg}`);
    if (!existsSync(link)) { mkdirSync(join(fixtures, 'host/node_modules/@crosshairsjs'), { recursive: true }); symlinkSync(resolve(__dirname, `../../${pkg}`), link, 'dir'); }
  }
  remoteOn = await build('remote', { name: 'zc_remote', filename: 'remoteEntry.js', exposes: { './mount': './src/mount.ts' } });
  remoteOff = await build('remote', { name: 'zc_remote', filename: 'remoteEntry.js', exposes: { './mount': './src/mount.ts' } }, false);
  hostOn = await build('host', { name: 'zc_host', remotes: {} });
  hostOff = await build('host', { name: 'zc_host', remotes: {} }, false);
}, 120_000);

describe('zero-config Rsbuild builds', () => {
  it('feat-0021:integration feat-0206:integration a remote with only ownerTeam in its manifest: mfe from the federation name, build id from CI or git, manifest shipped beside remoteEntry.js', () => {
    const shipped = JSON.parse(readFileSync(join(remoteOn, 'crosshairs.manifest.json'), 'utf8'));
    expect(shipped).toMatchObject({ mfe: 'zc_remote', ownerTeam: 'team-zero-config', approved: { write: ['storage::local::zc:*'] } });
    expect(shipped.buildId).toMatch(/\S/);
    expect(existsSync(join(remoteOn, 'remoteEntry.js'))).toBe(true);
    expect(logs.find((l) => l.includes('mfe=zc_remote'))).toMatch(/mfe=zc_remote \(federation\) ownerTeam=team-zero-config \(manifest\) buildId=\S+ \((ci|git|default)\)/);
    expect(JSON.parse(readFileSync(join(fixtures, 'remote/crosshairs.manifest.json'), 'utf8')).mfe).toBeUndefined();
  });

  it('feat-0022:integration the remote bundle registers the manifest itself, even under "sideEffects": false; the disabled build carries none of it', () => {
    expect(text(remoteOn)).toContain('"registerManifest"');
    expect(text(remoteOn)).toContain('crosshairs.host.v1');
    expect(text(remoteOff)).not.toContain('registerManifest');
    expect(existsSync(join(remoteOff, 'crosshairs.manifest.json'))).toBe(false);
  });

  it('feat-0024:integration the host build gets the federation runtime plugin with no runtimePlugins entry; the disabled host does not', () => {
    expect(text(hostOn)).toContain('crosshairs-federation');
    expect(text(hostOn)).toContain('crosshairs.manifest.json');
    expect(text(hostOff)).not.toContain('crosshairs-federation');
    expect(existsSync(join(hostOn, 'crosshairs.manifest.json'))).toBe(false); // a host passes its own manifest to boot()
    expect(text(hostOn)).not.toContain('"registerManifest",{');
  });
});

describe('zero-config Rsbuild dev server', () => {
  it('feat-0108:integration rsbuild dev serves the sink routes from the app; rsbuild preview of the same app does not', async () => {
    const { createRsbuild } = req('@rsbuild/core');
    const { pluginModuleFederation } = req('@module-federation/rsbuild-plugin');
    const make = async () => createRsbuild({
      cwd: join(fixtures, 'host'), loadEnv: false,
      rsbuildConfig: {
        mode: 'development', logLevel: 'error',
        source: { entry: { index: './src/index.ts' } },
        output: { distPath: { root: hostOn } },
        server: { port: 4197, strictPort: false, printUrls: false },
        dev: { hmr: false, liveReload: false },
        tools: { rspack: { resolve: { modules: ['node_modules', join(sandbox, 'node_modules')] } } },
        plugins: [pluginModuleFederation({ dts: false, name: 'zc_host', remotes: {} }), pluginCrosshairs({ enabled: true, env: 'dev', buildId: 'dev' })],
      },
    });
    const at = (r: any) => `http://127.0.0.1:${r.port ?? new URL(r.urls?.[0] ?? 'http://x:0').port}`;
    const log = console.log; console.log = () => {};
    try {
      const dev = await (await make()).startDevServer({ getPortSilently: true });
      const devRes = await fetch(`${at(dev)}/__crosshairs/nothing-here`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
      expect(devRes.status).toBe(404);
      expect(await devRes.json()).toEqual({ error: 'not found' }); // the sink's own answer
      await dev.server.close();
      const preview = await (await make()).preview({ getPortSilently: true });
      const pRes = await fetch(`${at(preview)}/__crosshairs/nothing-here`, { method: 'POST', body: '{}' });
      expect(await pRes.text()).not.toContain('"error":"not found"');
      await preview.server.close();
    } finally { console.log = log; }
  }, 60_000);
});
