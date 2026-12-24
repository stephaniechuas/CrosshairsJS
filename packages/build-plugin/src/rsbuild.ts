import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crosshairsRspack, crosshairsDefines, crosshairsAliases, isCrosshairsEnabled, type CrosshairsBuildOptions } from './index.js';
import { resolveIdentity, printIdentity } from './identity.js';

/** Name under which @module-federation/rsbuild-plugin exposes its options to other Rsbuild plugins. */
export const MF_RSBUILD_PLUGIN = 'rsbuild:module-federation-enhanced';
/** Module Federation runtime plugin added to hosts (resolved from the app, which has @crosshairsjs/runtime to boot). */
export const FEDERATION_RUNTIME_PLUGIN = '@crosshairsjs/runtime/federation-plugin';

export interface PluginCrosshairsOptions extends CrosshairsBuildOptions {
  /** Tag injected styles with data-crosshairs-mfe. Default true. */
  styleAttribute?: boolean;
  /**
   * Add the Crosshairs runtime plugin to Module Federation's runtimePlugins on a host (a build whose manifest has
   * role "host", or that exposes nothing). Skipped when a Crosshairs runtime plugin is already listed. Default true.
   */
  federationPlugin?: boolean;
  /**
   * Mount @crosshairsjs/dev-middleware on `rsbuild dev` (never on build or preview), storing in <root>/.crosshairs.
   * Pass middleware options to change them, or false when you mount it yourself. Default true.
   */
  devSink?: boolean | Record<string, unknown>;
}

const listed = (p: unknown) => /@crosshairsjs\/runtime|crosshairs[-_.]?federation/i.test(String(Array.isArray(p) ? p[0] : p));
const exposesSomething = (e: unknown) => (Array.isArray(e) ? e.length > 0 : !!e && typeof e === 'object' && Object.keys(e).length > 0);

/** Adds the runtime plugin to a Module Federation options object unless a Crosshairs one is already there. */
export function withFederationRuntimePlugin<T extends { runtimePlugins?: unknown[] }>(mf: T): T {
  const list = Array.isArray(mf?.runtimePlugins) ? mf.runtimePlugins : [];
  return list.some(listed) ? mf : { ...mf, runtimePlugins: [...list, FEDERATION_RUNTIME_PLUGIN] };
}

/** The ES module entry of a package as the app would import it (node_modules walk; packages here are ESM-only). */
export function resolveFromApp(root: string, pkg: string): string | null {
  for (let dir = root; ; dir = dirname(dir)) {
    const pj = join(dir, 'node_modules', pkg, 'package.json');
    if (existsSync(pj)) {
      const j = JSON.parse(readFileSync(pj, 'utf8'));
      const e = j.exports?.['.'] ?? j.exports;
      const rel = typeof e === 'string' ? e : e?.import ?? e?.default ?? j.module ?? j.main ?? 'index.js';
      return join(dirname(pj), rel);
    }
    if (dirname(dir) === dir) return null;
  }
}

/**
 * Connect middleware that loads @crosshairsjs/dev-middleware from the app on first use. When the package isn't
 * installed it warns once and passes every request on, so the dev server still starts.
 */
export function lazyDevSink(root: string, options: Record<string, unknown> = {}, log: (s: string) => void = (s) => console.log(s)) {
  let loading: Promise<((req: any, res: any, next: () => void) => void) | null> | null = null;
  const load = () => (loading ??= (async () => {
    try {
      const path = resolveFromApp(root, '@crosshairsjs/dev-middleware');
      if (!path) throw new Error('not installed');
      const mod: any = await import(pathToFileURL(path).href);
      return mod.crosshairsDevMiddleware({ dir: join(root, '.crosshairs'), ...options });
    } catch {
      log('[crosshairs] warning: dev sink not mounted: install @crosshairsjs/dev-middleware, or set devSink: false');
      return null;
    }
  })());
  const mw = (req: any, res: any, next: () => void) => {
    load().then((m) => (m ? m(req, res, next) : next()), () => next());
  };
  return Object.assign(mw, { preload: load });
}

/**
 * Rsbuild plugin: `plugins: [pluginCrosshairs()]` in rsbuild.config.ts.
 * Works out mfe, ownerTeam and buildId (options, then crosshairs.manifest.json, then the federation name and
 * CI or git), adds the fnMeta transform, the __CROSSHAIRS_ENABLED__ / __CROSSHAIRS_ENV__ defines, the adapter no-op
 * aliases (disabled) or react-dom/profiling (enabled), tags injected styles with the MFE id, ships a remote's
 * manifest next to its entry, adds the federation runtime plugin on hosts and mounts the dev sink on rsbuild dev.
 */
export function pluginCrosshairs(o: PluginCrosshairsOptions = {}) {
  const enabled = o.enabled ?? isCrosshairsEnabled();
  return {
    name: 'crosshairs',
    setup(api: any) {
      api.modifyRsbuildConfig((config: any, { mergeRsbuildConfig }: any) => {
        const root = o.root ?? api.context?.rootPath ?? process.cwd();
        let mf: any = null;
        try { mf = api.useExposed?.(MF_RSBUILD_PLUGIN) ?? null; } catch { /* no federation */ }
        let mfOptions: any = null;
        try { mfOptions = mf?.getOptions?.() ?? null; } catch { /* ignore */ }
        // A disabled build does no identity work at all (no file reads, no git).
        const identity = enabled ? resolveIdentity({ mfe: o.mfe, ownerTeam: o.ownerTeam, buildId: o.buildId, root, manifest: o.manifest, federationName: mfOptions?.name }) : null;
        if (identity) printIdentity(identity, root);
        const host = !!identity && (identity.role === 'host' || (!!mfOptions && !exposesSomething(mfOptions.exposes)));
        if (enabled && o.federationPlugin !== false && host && typeof mf?.registerOptionsTransformer === 'function') {
          // Only when the app can import it: a host that boots through another package may not depend on the runtime.
          if (resolveFromApp(root, '@crosshairsjs/runtime')) {
            try { mf.registerOptionsTransformer((opts: any) => withFederationRuntimePlugin(opts)); } catch { /* fail-open */ }
          } else console.log('[crosshairs] warning: federation runtime plugin not added: @crosshairsjs/runtime is not installed in this app; add it, or list a runtime plugin yourself');
        }
        const tag = enabled && o.styleAttribute !== false && !!identity?.mfe;
        const sink = enabled && o.devSink !== false ? lazyDevSink(root, typeof o.devSink === 'object' ? o.devSink : {}) : null;
        return mergeRsbuildConfig(config, {
          source: { define: crosshairsDefines({ enabled, env: o.env }) },
          resolve: { alias: crosshairsAliases({ enabled, reactProfiling: o.reactProfiling }) },
          ...(tag ? { output: { injectStyles: true } } : {}),
          // setupMiddlewares runs for `rsbuild dev` only: build and preview never get the sink.
          ...(sink ? { dev: { setupMiddlewares: [(middlewares: any) => { void sink.preload(); middlewares.unshift(sink); }] } } : {}),
          tools: {
            rspack: { plugins: [crosshairsRspack({ ...o, enabled, root, ...(identity ? { identity } : {}) } as CrosshairsBuildOptions)] },
            ...(tag ? { styleLoader: { attributes: { 'data-crosshairs-mfe': identity!.mfe } } } : {}),
          },
        });
      });
    },
  };
}
