import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRsbuild } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';

const here = dirname(fileURLToPath(import.meta.url));

export const URLS = {
  host: 'http://localhost:4100',
  remoteReact: 'http://localhost:4101',
  remoteAngular: 'http://localhost:4102',
  frame: 'http://localhost:4103',
  frameEvil: 'http://localhost:4104',
  remoteWishlist: 'http://localhost:4105',
  remoteLegacy: 'http://localhost:4106',
};

export const reactShared = {
  react: { singleton: true, requiredVersion: '18.3.1' },
  'react-dom': { singleton: true, requiredVersion: '18.3.1' },
  'react-dom/client': { singleton: true, requiredVersion: '18.3.1' },
};

/** Emits a JSON asset (crosshairs.manifest.json, or a build manifest classified later by shape). */
class EmitJson {
  constructor(files) { this.files = files; }
  apply(compiler) {
    const { Compilation, sources } = compiler.webpack;
    compiler.hooks.thisCompilation.tap('EmitJson', (compilation) => {
      compilation.hooks.processAssets.tap({ name: 'EmitJson', stage: Compilation.PROCESS_ASSETS_STAGE_REPORT }, () => {
        for (const [name, content] of this.files) compilation.emitAsset(name, new sources.RawSource(content));
      });
    });
  }
}

/**
 * kind: 'host'  - React 18 shell, Module Federation 2 (@module-federation/rsbuild-plugin), loads all remotes via the MF2 runtime
 *       'mf1'   - classic Module Federation 1 container (rspack.container.ModuleFederationPluginV1), remoteEntry.js only
 *       'mf2'   - Module Federation 2 remote, emits mf-manifest.json
 */
export async function buildApp({ app, mfe, ownerTeam, buildId, urlKey, kind, react = true, federationName, exposes, extraJson = [], outDir, crosshairs = true }) {
  const enabled = process.env.ENABLE_CROSSHAIRS === 'true' && crosshairs;
  const env = process.env.CROSSHAIRS_ENV === 'dev' ? 'dev' : 'sit';
  console.log("env", env)
  const appDir = resolve(here, app);
  // crosshairs.manifest.json is shipped by the build plugin (with the build id) next to remoteEntry.js.
  const emit = extraJson;

  const mfOptions = {
    name: federationName,
    shared: reactShared,
    dts: false,
    ...(kind === 'host'
      ? { remotes: {}, runtimePlugins: enabled ? [resolve(appDir, 'src/crosshairs-federation.ts')] : [] }
      : { exposes, filename: 'remoteEntry.js', manifest: { fileName: 'mf-manifest.json' } }),
  };

  const rsbuild = await createRsbuild({
    cwd: appDir,
    rsbuildConfig: {
      mode: process.env.SANDBOX_MODE ?? 'production',
      source: {
        entry: { index: './src/index.ts' },
        define: { __SANDBOX_URLS__: JSON.stringify(URLS) },
        decorators: { version: 'legacy' },
      },
      output: {
        distPath: { root: resolve(here, outDir, app) },
        assetPrefix: `${URLS[urlKey]}/`,
        cleanDistPath: true,
        sourceMap: false,
      },
      html: kind === 'host' ? { template: './index.html' } : undefined,
      performance: kind === 'mf1' ? { chunkSplit: { strategy: 'all-in-one' } } : undefined,
      tools: {
        htmlPlugin: kind === 'host',
        rspack: (config, { rspack, appendPlugins }) => {
          config.output ??= {};
          config.output.uniqueName = federationName;
          if (kind === 'mf1') {
            config.optimization ??= {};
            config.optimization.runtimeChunk = false;
            appendPlugins(new rspack.container.ModuleFederationPluginV1({ name: federationName, filename: 'remoteEntry.js', exposes, shared: reactShared }));
          }
          if (emit.length) appendPlugins(new EmitJson(emit));
        },
      },
      plugins: [
        ...(react ? [pluginReact()] : []),
        ...(kind !== 'mf1' ? [pluginModuleFederation(mfOptions)] : []),
        // Zero-config: mfe and ownerTeam come from the app's crosshairs.manifest.json. buildId stays explicit so the
        // sandbox's builds keep fixed ids; without it the plugin takes the CI commit or git.
        pluginCrosshairs({ ...(crosshairs ? {} : { mfe, ownerTeam }), buildId, enabled, env, includeBodyHash: env === 'dev', reactProfiling: true, root: appDir }),
      ],
    },
  });
  await rsbuild.build();
}
