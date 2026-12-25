# @crosshairsjs/build-plugin reference

For agents. Lists only the public API. Docs for people: https://stephaniechuas.github.io/CrosshairsJS/reference/build-plugin

## Index

- [`pluginCrosshairs`](#plugincrosshairs): Rsbuild, from `@crosshairsjs/build-plugin/rsbuild`
- [`crosshairsWebpack`](#crosshairswebpack-crosshairsrspack-crosshairsesbuild), [`crosshairsRspack`](#crosshairswebpack-crosshairsrspack-crosshairsesbuild), [`crosshairsEsbuild`](#crosshairswebpack-crosshairsrspack-crosshairsesbuild)
- [Options](#options)
- [Output](#output)
- [Internal exports](#internal-exports): exported, not for use

## `pluginCrosshairs`

`pluginCrosshairs(options?: PluginCrosshairsOptions): RsbuildPlugin`

- Add after `pluginModuleFederation(...)`.
- With no options, reads `mfe` and `ownerTeam` from `crosshairs.manifest.json`.
- Prints one line per build with each value and its source.
- No MFE name or team anywhere: warns and builds without instrumentation. Never fails the build.

```ts
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';
plugins: [pluginModuleFederation({ name: 'remote_search', exposes }), pluginCrosshairs()];
```

## `crosshairsWebpack`, `crosshairsRspack`, `crosshairsEsbuild`

`crosshairsWebpack(options?: CrosshairsBuildOptions)`, and the same for Rspack and esbuild. Unplugin plugins.

```ts
import { crosshairsWebpack } from '@crosshairsjs/build-plugin';
plugins: [crosshairsWebpack({ mfe: 'remote-search', ownerTeam: 'team-search' })];
```

## Options

| Option | Type | Default |
|---|---|---|
| `enabled` | `boolean` | `process.env.ENABLE_CROSSHAIRS === 'true'`. Never reads `NODE_ENV` |
| `env` | `'dev' \| 'sit' \| 'uat'` | `'sit'` |
| `mfe` | `string` | manifest `mfe`, then the federation `name` |
| `ownerTeam` | `string` | manifest `ownerTeam` |
| `buildId` | `string` | manifest `buildId`, then a CI commit variable, then `git rev-parse`, then `'local'`. Cut to 12 characters |
| `manifest` | `string \| false` | `'crosshairs.manifest.json'`, relative to `root` |
| `registerManifest` | `boolean` | `true` |
| `emitManifest` | `boolean` | `true` |
| `includeBodyHash` | `boolean` | `false` |
| `reactProfiling` | `boolean` | `false`. Aliases `react-dom` to `react-dom/profiling` |
| `root` | `string` | the app folder |
| `include` | `RegExp` | source files under the app |
| `exclude` | `RegExp` | none |
| `styleAttribute` | `boolean` | `true`. Rsbuild only |
| `federationPlugin` | `boolean` | `true`. Rsbuild only. Adds the runtime's federation plugin on a host |
| `devSink` | `boolean \| MiddlewareOptions` | `true`. Rsbuild only. Mounts the dev middleware on `rsbuild dev` |

## Output

| Build | Contains |
|---|---|
| enabled | wrapped functions stamped with `mfe`, `ownerTeam`, `buildId`, `file`, `line`, `symbol`, `enclosingComponent`. One stamp record pushed to `globalThis.__CROSSHAIRS_STAMPS__` per bundle. A remote also registers its manifest and writes `crosshairs.manifest.json` next to `remoteEntry.js` |
| disabled | no stamp, wrapper, manifest or runtime import. Adapters resolve to their `noop` entries |

A manifest request with an empty reason is left out of the shipped manifest, with one printed line. The build doesn't fail.

## Internal exports

Exported for the CLI, the Rsbuild entry and tests. Don't call them.

From `@crosshairsjs/build-plugin`: `CI_COMMIT_VARS` `MANIFEST_FILE` `MANIFEST_MODULE` `PLUGIN_VERSION` `STAMP_FORMAT_VERSION` `bodyHash` `builtManifest` `crosshairsAliases` `crosshairsDefines` `crosshairsUnplugin` `default` `federationOf` `isCrosshairsEnabled` `manifestAssetName` `manifestModuleCode` `resolveIdentity` `transformSource`

From `@crosshairsjs/build-plugin/rsbuild`: `MF_RSBUILD_PLUGIN` `FEDERATION_RUNTIME_PLUGIN` `withFederationRuntimePlugin` `resolveFromApp` `lazyDevSink`
