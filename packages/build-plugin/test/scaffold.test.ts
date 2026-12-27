import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateManifest } from '../../runtime/src/index.js';
import { ensureManifest, crosshairsUnplugin } from '../src/index.js';
import { pluginCrosshairs } from '../src/rsbuild.js';

const dir = () => mkdtempSync(join(tmpdir(), 'cx-scaffold-'));
const read = (d: string) => JSON.parse(readFileSync(join(d, 'crosshairs.manifest.json'), 'utf8'));

describe('starter manifest', () => {
  it('fills what the plugin knows, leaves the rest empty, and is a valid manifest', () => {
    const d = dir();
    writeFileSync(join(d, 'package.json'), JSON.stringify({ repository: { type: 'git', url: 'git+https://github.com/acme/web.git', directory: 'apps/cart' } }));
    expect(ensureManifest({ mfe: 'remote-cart', ownerTeam: 'team-cart', root: d })).toBe(join(d, 'crosshairs.manifest.json'));
    const m = read(d);
    expect(m).toMatchObject({ mfe: 'remote-cart', ownerTeam: 'team-cart', repository: { url: 'git+https://github.com/acme/web.git', directory: 'apps/cart' }, approved: { read: [], write: [] }, css: { scopePrefix: '' }, multiWriter: [] });
    const errs: string[] = [];
    expect(validateManifest(m, (e) => errs.push(e))).toMatchObject({ mfe: 'remote-cart', repository: { url: 'git+https://github.com/acme/web.git' } });
    expect(errs).toEqual([]);
  });

  it('without a package.json repository, leaves repository empty without a manifest error', () => {
    const d = dir();
    ensureManifest({ mfe: 'm', ownerTeam: 't', root: d });
    expect(read(d).repository).toBe('');
    const errs: string[] = [];
    expect(validateManifest(read(d), (e) => errs.push(e))?.repository).toBeUndefined();
    expect(errs).toEqual([]);
  });

  it('never overwrites a manifest that exists', () => {
    const d = dir();
    writeFileSync(join(d, 'crosshairs.manifest.json'), '{"mfe":"mine","ownerTeam":"t"}');
    expect(ensureManifest({ mfe: 'other', ownerTeam: 'x', root: d })).toBeNull();
    expect(read(d)).toEqual({ mfe: 'mine', ownerTeam: 't' });
  });

  it('the unplugin writes it as the build or watch starts, only when enabled and not opted out', async () => {
    const on = dir(); const off = dir(); const out = dir();
    const p = (root: string, extra = {}) => crosshairsUnplugin.raw({ mfe: 'm', ownerTeam: 't', buildId: 'b', enabled: true, root, ...extra }, { framework: 'esbuild' } as any) as any;
    await p(on).buildStart();
    await p(off, { enabled: false }).buildStart();
    await p(out, { scaffoldManifest: false }).buildStart();
    expect([existsSync(join(on, 'crosshairs.manifest.json')), existsSync(join(off, 'crosshairs.manifest.json')), existsSync(join(out, 'crosshairs.manifest.json'))]).toEqual([true, false, false]);
  });

  it('without root, it writes into the MFE folder above the bundler context, not the monorepo root', async () => {
    const mono = dir();
    writeFileSync(join(mono, 'package.json'), '{"private":true}');
    const app = join(mono, 'apps', 'cart'); mkdirSync(join(app, 'src'), { recursive: true });
    writeFileSync(join(app, 'package.json'), '{"name":"cart","repository":"github:acme/web"}');
    const cwd = process.cwd();
    try {
      process.chdir(mono);
      for (const [fw, apply] of [
        ['webpack', (p: any) => p.webpack({ options: { context: join(app, 'src'), resolve: {} }, webpack: {} })],
        ['esbuild', (p: any) => p.esbuild.setup({ initialOptions: { absWorkingDir: app } })],
      ] as const) {
        const p = crosshairsUnplugin.raw({ mfe: 'cart', ownerTeam: 't', buildId: 'b', enabled: true }, { framework: fw } as any) as any;
        apply(p);
        await p.buildStart();
        expect(existsSync(join(mono, 'crosshairs.manifest.json'))).toBe(false);
        expect(read(app)).toMatchObject({ mfe: 'cart', repository: 'github:acme/web' });
      }
    } finally { process.chdir(cwd); }
  });

  it('the Rsbuild plugin writes it before the dev server starts (npm start) and before a build', () => {
    const d = dir();
    const hooks: Record<string, () => void> = {};
    pluginCrosshairs({ mfe: 'm', ownerTeam: 't', buildId: 'b', enabled: true }).setup({
      context: { rootPath: d }, modifyRsbuildConfig: () => undefined,
      onBeforeStartDevServer: (f: () => void) => (hooks.dev = f), onBeforeBuild: (f: () => void) => (hooks.build = f),
    });
    hooks.dev();
    expect(read(d)).toMatchObject({ mfe: 'm', ownerTeam: 't' });
    writeFileSync(join(d, 'crosshairs.manifest.json'), '{"mfe":"m","ownerTeam":"t","approved":{"write":["x"]}}');
    hooks.build();
    expect(read(d).approved.write).toEqual(['x']);
  });
});
