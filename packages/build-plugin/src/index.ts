import { createUnplugin } from 'unplugin';
import { relative, isAbsolute, dirname, join, posix } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { transformSource, PLUGIN_VERSION, STAMP_FORMAT_VERSION } from './transform.js';
import { resolveIdentity, builtManifest, printIdentity, type ResolvedIdentity } from './identity.js';

export { transformSource, bodyHash, PLUGIN_VERSION, STAMP_FORMAT_VERSION } from './transform.js';
export { resolveIdentity, builtManifest, CI_COMMIT_VARS, type ResolvedIdentity, type IdentitySource } from './identity.js';

export interface CrosshairsBuildOptions {
  /** MFE id. Default: `mfe` in crosshairs.manifest.json, then the Module Federation name as it is. */
  mfe?: string;
  /** Owner team. Default: `ownerTeam` in crosshairs.manifest.json. */
  ownerTeam?: string;
  /** Build id. Default: the manifest's buildId, a CI commit variable (GITHUB_SHA and others), git, then 'local'. */
  buildId?: string;
  /** Source manifest, relative to root. Default 'crosshairs.manifest.json'. false reads none (nothing is shipped). */
  manifest?: string | false;
  /** Register the manifest from the MFE's own bundle when it loads (remotes only). Default true. */
  registerManifest?: boolean;
  /** Write the manifest, with the build id, next to the remote entry (remotes only). Default true. */
  emitManifest?: boolean;
  /** Explicit build flag. Default: process.env.ENABLE_CROSSHAIRS === 'true'. Never NODE_ENV. */
  enabled?: boolean;
  /** 8-char SHA-1 body hashes (dev only; SIT uses buildId). */
  includeBodyHash?: boolean;
  /** 'dev' | 'sit' | 'uat' baked into __CROSSHAIRS_ENV__. */
  env?: 'dev' | 'sit' | 'uat';
  root?: string;
  include?: RegExp;
  exclude?: RegExp;
  /** Alias react-dom to react-dom/profiling when enabled (React <Profiler> timings in minified SIT builds). */
  reactProfiling?: boolean;
}

export const isCrosshairsEnabled = () => process.env.ENABLE_CROSSHAIRS === 'true';

/** Build-time defines. With enabled=false every `if (__CROSSHAIRS_ENABLED__)` branch is dead code. */
export function crosshairsDefines(o: Pick<CrosshairsBuildOptions, 'enabled' | 'env'>): Record<string, string> {
  const enabled = o.enabled ?? isCrosshairsEnabled();
  return {
    __CROSSHAIRS_ENABLED__: JSON.stringify(enabled),
    __CROSSHAIRS_ENV__: JSON.stringify(enabled ? o.env ?? 'sit' : 'off'),
  };
}

/** Module aliases: adapters resolve to their no-op entry points when disabled. */
export function crosshairsAliases(o: Pick<CrosshairsBuildOptions, 'enabled' | 'reactProfiling'>): Record<string, string> {
  const enabled = o.enabled ?? isCrosshairsEnabled();
  if (!enabled) {
    return {
      '@crosshairsjs/react-adapter$': '@crosshairsjs/react-adapter/noop',
      '@crosshairsjs/angular-adapter$': '@crosshairsjs/angular-adapter/noop',
    };
  }
  return o.reactProfiling ? { 'react-dom$': 'react-dom/profiling' } : {};
}

/** Virtual module every instrumented module of a remote imports once: it registers the shipped manifest. */
export const MANIFEST_MODULE = 'virtual:crosshairs-manifest';
const MANIFEST_MODULE_ID = '\0' + MANIFEST_MODULE;
export const MANIFEST_FILE = 'crosshairs.manifest.json';

/**
 * Code of the virtual module. It imports nothing: it hands the manifest to the collector the host booted, or queues
 * it in window.__CROSSHAIRS__ for boot to drain. Registering the same manifest again is a silent no-op at runtime.
 */
export function manifestModuleCode(manifest: Record<string, unknown>, federationName?: string): string {
  // The build stamp goes first (as a note, not a module count), so the page has seen this build when the manifest
  // registers and a later build of the MFE is accepted as a canary. It carries the Module Federation name, so the
  // host's runtime plugin can name the remote by its MFE id without an mfeNames map.
  const stamp = { mfe: manifest.mfe, ownerTeam: manifest.ownerTeam, buildId: manifest.buildId, sv: STAMP_FORMAT_VERSION, pv: PLUGIN_VERSION, ...(federationName ? { federationName } : {}) };
  return `const m = ${JSON.stringify(manifest)};\n` +
    `try { const g = typeof window !== 'undefined' ? window : globalThis; const h = g[Symbol.for('crosshairs.host.v1')] || g.__CROSSHAIRS__; const e = [['registerStamp', ${JSON.stringify(stamp)}, true], ['registerManifest', m]];\n` +
    // A killed page queues nothing, like crosshairsCall: window.__CROSSHAIRS__ stays undefined.
    `  let k = g.__CROSSHAIRS_KILL__ === true; try { k = k || g.localStorage.getItem('crosshairs:kill') === '1'; } catch (e) {}\n` +
    `  if (k) {} else\n` +
    `  if (h === undefined) g.__CROSSHAIRS__ = e; else if (h && typeof h.push === 'function') h.push(...e); } catch (e) {}\n` +
    `export {};\n`;
}

/** The Module Federation plugin on a webpack or Rspack compiler (MF1 container, MF2 enhanced or Rspack's own). */
export function federationOf(compiler: any): { name?: string; filename?: string; exposes?: unknown; remotes?: unknown } | null {
  for (const p of compiler?.options?.plugins ?? []) {
    const o = p?._options;
    if (o && typeof o === 'object' && typeof o.name === 'string' && /ModuleFederationPlugin/.test(p?.constructor?.name ?? '')) return { name: o.name, filename: o.filename, exposes: o.exposes, remotes: o.remotes };
  }
  return null;
}

/** Where the manifest goes: the folder of the remote entry, so the runtime finds it next to remoteEntry.js. */
export function manifestAssetName(entryFilename?: string): string {
  const dir = typeof entryFilename === 'string' ? posix.dirname(entryFilename.split('\\').join('/')) : '.';
  return dir === '.' || dir === '' || dir === '/' ? MANIFEST_FILE : posix.join(dir.replace(/^\/+/, ''), MANIFEST_FILE);
}

type InternalOptions = CrosshairsBuildOptions & { identity?: ResolvedIdentity; log?: (s: string) => void };

export const crosshairsUnplugin = createUnplugin((o: InternalOptions) => {
  const enabled = o.enabled ?? isCrosshairsEnabled();
  const root = o.root ?? process.cwd();
  const include = o.include ?? /\.[cm]?[jt]sx?$/;
  const exclude = o.exclude ?? /node_modules|[\\/]dist[\\/]/;
  const log = o.log ?? ((s: string) => console.log(s));
  let fed: ReturnType<typeof federationOf> = null;
  let identity: ResolvedIdentity | null = o.identity ?? null;
  // Resolved once, on first use (after the compiler hook has seen the federation plugin).
  const id = (): ResolvedIdentity => {
    identity ??= resolveIdentity({ mfe: o.mfe, ownerTeam: o.ownerTeam, buildId: o.buildId, root, manifest: o.manifest, federationName: fed?.name });
    if (enabled) printIdentity(identity, root, log);
    return identity;
  };
  const ready = () => enabled && !!id().mfe && !!id().ownerTeam;
  // A remote's manifest ships with its build; the host passes its own to boot().
  const shipped = () => (ready() && id().role !== 'host' ? builtManifest(id()) : null);
  const injects = () => o.registerManifest !== false && !!shipped();
  const emits = () => o.emitManifest !== false && !!shipped();
  const warned = new Set<string>();
  const warnOnce = (s: string) => { if (!warned.has(s)) { warned.add(s); log(`[crosshairs] warning: ${s}`); } };

  const emitAsset = (compiler: any) => {
    const wp = compiler.webpack ?? compiler.rspack;
    if (!wp?.Compilation || !wp?.sources) return;
    compiler.hooks.thisCompilation.tap('crosshairs-manifest', (compilation: any) => {
      // After the usual asset stages, so a team's own copy step (if any) wins and nothing conflicts.
      compilation.hooks.processAssets.tap({ name: 'crosshairs-manifest', stage: wp.Compilation.PROCESS_ASSETS_STAGE_REPORT + 1 }, () => {
        if (!emits()) return;
        const name = manifestAssetName(fed?.filename);
        const out = compiler.options?.output?.path;
        if (out && id().manifestPath && join(out, name) === id().manifestPath) { warnOnce(`the build output is the folder of the source manifest; ${name} is not written over it`); return; }
        if (compilation.getAsset?.(name)) { warnOnce(`${name} is already in the build output from another step; left as it is`); return; }
        compilation.emitAsset(name, new wp.sources.RawSource(JSON.stringify(shipped(), null, 2) + '\n'));
      });
    });
  };
  const bundler = (compiler: any) => {
    fed = federationOf(compiler);
    const { DefinePlugin } = compiler.webpack ?? compiler.rspack ?? {};
    if (DefinePlugin) new DefinePlugin(crosshairsDefines({ enabled, env: o.env })).apply(compiler);
    compiler.options.resolve ??= {};
    const alias = compiler.options.resolve.alias ?? {};
    compiler.options.resolve.alias = Array.isArray(alias) ? alias : { ...alias, ...crosshairsAliases({ enabled, reactProfiling: o.reactProfiling }) };
    if (enabled) {
      emitAsset(compiler);
      // The virtual module is imported only for its side effect. A package.json with "sideEffects": false above it
      // would let the bundler drop it, so this rule marks it as having side effects.
      (compiler.options.module ??= {}).rules ??= [];
      compiler.options.module.rules.push({ test: (p: string) => typeof p === 'string' && p.includes('.virtual') && p.includes(encodeURIComponent(MANIFEST_MODULE_ID)), sideEffects: true });
    }
  };

  return {
    name: 'crosshairs',
    enforce: 'pre',
    resolveId(source: string) {
      return enabled && source === MANIFEST_MODULE ? MANIFEST_MODULE_ID : null;
    },
    loadInclude(id: string) {
      return id === MANIFEST_MODULE_ID;
    },
    load(id: string) {
      if (id !== MANIFEST_MODULE_ID) return null;
      const m = shipped();
      return m ? manifestModuleCode(m, fed?.name) : 'export {};\n';
    },
    transformInclude(id: string) {
      return enabled && include.test(id) && !exclude.test(id);
    },
    transform(code: string, file: string) {
      if (!ready()) return null;
      const { mfe, ownerTeam, buildId } = id();
      const rel = (isAbsolute(file) ? relative(root, file) : file).split('\\').join('/');
      return transformSource(code, { mfe: mfe!, ownerTeam: ownerTeam!, buildId, includeBodyHash: o.includeBodyHash, relPath: rel, manifestModule: injects() ? MANIFEST_MODULE : undefined });
    },
    webpack: bundler,
    // Rspack / Rsbuild (tools.rspack.plugins): same defines, aliases and manifest as webpack.
    rspack: bundler,
    esbuild: {
      // Angular CLI (application builder) and plain esbuild.
      setup(build: any) {
        build.initialOptions.define = { ...(build.initialOptions.define ?? {}), ...crosshairsDefines({ enabled, env: o.env }) };
        if (!enabled) build.initialOptions.alias = { ...(build.initialOptions.alias ?? {}), '@crosshairsjs/react-adapter': '@crosshairsjs/react-adapter/noop', '@crosshairsjs/angular-adapter': '@crosshairsjs/angular-adapter/noop' };
        const outdir = build.initialOptions.outdir;
        if (enabled && outdir && build.initialOptions.write !== false && typeof build.onEnd === 'function') {
          build.onEnd((result: any) => {
            try {
              if (result?.errors?.length || !emits()) return;
              const file = join(isAbsolute(outdir) ? outdir : join(root, outdir), MANIFEST_FILE);
              if (file === id().manifestPath) { warnOnce(`the build output is the folder of the source manifest; ${MANIFEST_FILE} is not written over it`); return; }
              mkdirSync(dirname(file), { recursive: true });
              writeFileSync(file, JSON.stringify(shipped(), null, 2) + '\n');
            } catch { /* never fail a build over the manifest */ }
          });
        }
      },
    },
  };
});

export const crosshairsWebpack = crosshairsUnplugin.webpack;
export const crosshairsRspack = crosshairsUnplugin.rspack;
export const crosshairsEsbuild = crosshairsUnplugin.esbuild;
export default crosshairsUnplugin;
