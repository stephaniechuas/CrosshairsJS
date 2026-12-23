import { createUnplugin } from 'unplugin';
import { relative, isAbsolute } from 'node:path';
import { transformSource } from './transform.js';
import { ensureManifest, mfeFolder } from './scaffold.js';

export { transformSource, bodyHash, PLUGIN_VERSION, STAMP_FORMAT_VERSION } from './transform.js';
export { ensureManifest, manifestStub, MANIFEST_FILE } from './scaffold.js';

export interface CrosshairsBuildOptions {
  mfe: string;
  ownerTeam: string;
  buildId: string;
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
  /**
   * When enabled, write a starter crosshairs.manifest.json into `root` when the MFE has none, as the build
   * or dev server starts. Fills mfe, ownerTeam and the package.json repository; leaves the rest empty. Never overwrites.
   * Default true.
   */
  scaffoldManifest?: boolean;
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

export const crosshairsUnplugin = createUnplugin((o: CrosshairsBuildOptions) => {
  const enabled = o.enabled ?? isCrosshairsEnabled();
  const root = o.root ?? process.cwd();
  // Where the starter manifest goes: `root` when set, else the MFE folder above the bundler's own project
  // folder (webpack/Rspack context, esbuild absWorkingDir), so a build started from a monorepo root still
  // writes into the MFE and not the repo root.
  let projectDir: string | undefined;
  const include = o.include ?? /\.[cm]?[jt]sx?$/;
  const exclude = o.exclude ?? /node_modules|[\\/]dist[\\/]/;
  return {
    name: 'crosshairs',
    enforce: 'pre',
    // Runs on build and on dev/watch start, for every bundler unplugin supports.
    buildStart() {
      if (enabled && o.scaffoldManifest !== false) ensureManifest({ mfe: o.mfe, ownerTeam: o.ownerTeam, root: o.root ?? mfeFolder(projectDir ?? process.cwd()) });
    },
    transformInclude(id: string) {
      return enabled && include.test(id) && !exclude.test(id);
    },
    transform(code: string, id: string) {
      if (!enabled) return null;
      const rel = (isAbsolute(id) ? relative(root, id) : id).split('\\').join('/');
      return transformSource(code, { mfe: o.mfe, ownerTeam: o.ownerTeam, buildId: o.buildId, includeBodyHash: o.includeBodyHash, relPath: rel });
    },
    webpack(compiler: any) {
      projectDir = compiler.options?.context ?? compiler.context;
      const { DefinePlugin } = compiler.webpack ?? {};
      if (DefinePlugin) new DefinePlugin(crosshairsDefines({ enabled, env: o.env })).apply(compiler);
      compiler.options.resolve ??= {};
      const alias = compiler.options.resolve.alias ?? {};
      compiler.options.resolve.alias = Array.isArray(alias) ? alias : { ...alias, ...crosshairsAliases({ enabled, reactProfiling: o.reactProfiling }) };
    },
    // Rspack / Rsbuild (tools.rspack.plugins): same defines and no-op aliases as webpack.
    rspack(compiler: any) {
      projectDir = compiler.options?.context ?? compiler.context;
      const { DefinePlugin } = compiler.webpack ?? compiler.rspack ?? {};
      if (DefinePlugin) new DefinePlugin(crosshairsDefines({ enabled, env: o.env })).apply(compiler);
      compiler.options.resolve ??= {};
      const alias = compiler.options.resolve.alias ?? {};
      compiler.options.resolve.alias = Array.isArray(alias) ? alias : { ...alias, ...crosshairsAliases({ enabled, reactProfiling: o.reactProfiling }) };
    },
    esbuild: {
      // Angular CLI (application builder) and plain esbuild.
      setup(build: any) {
        projectDir = build.initialOptions.absWorkingDir;
        build.initialOptions.define = { ...(build.initialOptions.define ?? {}), ...crosshairsDefines({ enabled, env: o.env }) };
        if (!enabled) build.initialOptions.alias = { ...(build.initialOptions.alias ?? {}), '@crosshairsjs/react-adapter': '@crosshairsjs/react-adapter/noop', '@crosshairsjs/angular-adapter': '@crosshairsjs/angular-adapter/noop' };
      },
    },
  };
});

export const crosshairsWebpack = crosshairsUnplugin.webpack;
export const crosshairsRspack = crosshairsUnplugin.rspack;
export const crosshairsEsbuild = crosshairsUnplugin.esbuild;
export default crosshairsUnplugin;
