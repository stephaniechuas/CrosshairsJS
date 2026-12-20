import { crosshairsRspack, crosshairsDefines, crosshairsAliases, isCrosshairsEnabled, type CrosshairsBuildOptions } from './index.js';

/**
 * Rsbuild plugin: `plugins: [pluginCrosshairs({ mfe, ownerTeam, buildId })]` in rsbuild.config.ts.
 * Adds the fnMeta transform, the __CROSSHAIRS_ENABLED__ / __CROSSHAIRS_ENV__ defines, the adapter
 * no-op aliases (disabled) or react-dom/profiling (enabled), and tags injected styles with the MFE id.
 */
export function pluginCrosshairs(o: CrosshairsBuildOptions & { styleAttribute?: boolean }) {
  const enabled = o.enabled ?? isCrosshairsEnabled();
  return {
    name: 'crosshairs',
    setup(api: any) {
      api.modifyRsbuildConfig((config: any, { mergeRsbuildConfig }: any) => {
        const tag = enabled && o.styleAttribute !== false;
        return mergeRsbuildConfig(config, {
          source: { define: crosshairsDefines({ enabled, env: o.env }) },
          resolve: { alias: crosshairsAliases({ enabled, reactProfiling: o.reactProfiling }) },
          ...(tag ? { output: { injectStyles: true } } : {}),
          tools: {
            rspack: { plugins: [crosshairsRspack({ ...o, enabled })] },
            ...(tag ? { styleLoader: { attributes: { 'data-crosshairs-mfe': o.mfe } } } : {}),
          },
        });
      });
    },
  };
}
