<!-- Generated from site/reference/build-plugin.md by scripts/package-references.mjs. Edit that page, then run the script. -->

# Build plugin

Reference for `@crosshairsjs/build-plugin` 0.5.0. The same page is on the [docs site](https://stephaniechuas.github.io/CrosshairsJS/reference/build-plugin).

`@crosshairsjs/build-plugin` stamps each function with its owner at compile time and wraps the callbacks that code schedules. It is built on unplugin.

## Entry points

| Bundler | Import |
|---|---|
| Rsbuild | `pluginCrosshairs` from `@crosshairsjs/build-plugin/rsbuild` |
| webpack | `crosshairsWebpack` from `@crosshairsjs/build-plugin` |
| Rspack | `crosshairsRspack` from `@crosshairsjs/build-plugin` |
| esbuild and the Angular CLI application builder | `crosshairsEsbuild` from `@crosshairsjs/build-plugin` |

Each entry point adds the transform, the `__CROSSHAIRS_ENABLED__` and `__CROSSHAIRS_ENV__` defines, and the adapter aliases.

## Options

| Option | Default | Description |
|---|---|---|
| `mfe` | `mfe` in `crosshairs.manifest.json`, then the Module Federation `name` as it is | The micro-frontend name. |
| `ownerTeam` | `ownerTeam` in `crosshairs.manifest.json` | The team that owns the micro-frontend. |
| `buildId` | `buildId` in the manifest, then a CI commit variable (`GITHUB_SHA`, `CI_COMMIT_SHA`, `BUILD_SOURCEVERSION`, `BITBUCKET_COMMIT`, `CIRCLE_SHA1`, `GIT_COMMIT`, `COMMIT_REF`, `VERCEL_GIT_COMMIT_SHA`), then `git rev-parse`, then `local` | The build identifier. A full commit hash is cut to 12 characters. |
| `manifest` | `'crosshairs.manifest.json'` | The source manifest, relative to `root`. `false` reads none. The file is never written. |
| `registerManifest` | `true` | A remote's bundle registers its manifest when it loads. |
| `emitManifest` | `true` | A remote's build writes the manifest, with `buildId`, next to `remoteEntry.js`. |
| `enabled` | `process.env.ENABLE_CROSSHAIRS === 'true'` | Turns the plugin on. The plugin never reads `NODE_ENV`. |
| `env` | `'sit'` | `'dev'`, `'sit'`, or `'uat'`. The value of `__CROSSHAIRS_ENV__`. |
| `includeBodyHash` | `false` | Adds an 8-character SHA-1 hash of each function body. Use it in dev only. |
| `reactProfiling` | `false` | Aliases `react-dom` to `react-dom/profiling` so that `<Profiler>` timings work in minified builds. |
| `include` | source files under the app | A `RegExp` of files to transform. |
| `exclude` | none | A `RegExp` of files to skip. |
| `root` | the app folder | The folder that file paths in stamps are relative to. |
| `styleAttribute` | `true` | Rsbuild only. Tags the styles that the build injects with the micro-frontend name. |
| `federationPlugin` | `true` | Rsbuild only. On a host (manifest `role: "host"`, or a federation config that exposes nothing), adds `@crosshairsjs/runtime/federation-plugin` to `runtimePlugins` unless a Crosshairs runtime plugin is already listed. |
| `devSink` | `true` | Rsbuild only. Mounts `@crosshairsjs/dev-middleware` on `rsbuild dev` (never on build or preview), storing in `<root>/.crosshairs`. Pass middleware options, or `false` if you mount it yourself. |

An explicit option always wins. The build prints one line with each value and where it came from, for example `[crosshairs] mfe=remote-search (manifest) ownerTeam=team-search (manifest) buildId=3f2a9c1d0b7e (git)`. With no MFE name or team anywhere, it warns and builds without instrumentation.

The smallest setup is the manifest plus `pluginCrosshairs()` after `pluginModuleFederation(...)`:

```ts
// rsbuild.config.ts
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';

export default defineConfig({
  plugins: [
    pluginModuleFederation({ name: 'remote_search', exposes: { './App': './src/mount.tsx' } }),
    pluginCrosshairs(),
  ],
});
```

## What it adds to an enabled build

- Each wrapped function carries `mfe`, `ownerTeam`, `buildId`, `file`, `line`, `symbol`, and `enclosingComponent`.
- Functions, Angular methods, inline React hook callbacks, JSX event handlers, and callbacks passed to timers and promises are wrapped.
- Each bundle pushes one record, `{ mfe, ownerTeam, buildId, sv: 1, pv: '0.5.0' }`, into `globalThis.__CROSSHAIRS_STAMPS__` when it loads.
- A remote's bundle carries its manifest once per entry chunk and registers it when it loads (queued in `window.__CROSSHAIRS__` before boot). A host's bundle carries none: the host passes its own manifest to `boot()`.
- A remote's build output has `crosshairs.manifest.json`, with `buildId`, in the folder of its remote entry. A copy another step already put there is kept.
- A request with an empty reason, which `crosshairs manifest --check --write` adds, is rejected with the reason `no justification`. It is left out of the manifest the bundle carries and the copy next to `remoteEntry.js`, and the build prints one line naming it. The build doesn't fail.

The `line` is where the wrapped function starts, not the exact statement.

## What a disabled build contains

With `enabled` false, `__CROSSHAIRS_ENABLED__` is `false` and every `if (__CROSSHAIRS_ENABLED__)` branch is dead code. The React and Angular adapters resolve to their `noop` entry points. The bundle has no stamp, no wrapper, no manifest, and no runtime import, and the build writes no `crosshairs.manifest.json`.

## Stamp states

The runtime reads each bundle's stamp record and gives it one of these states:

| State | Meaning |
|---|---|
| `ok` | The stamp format and the plugin version match the runtime. |
| `legacy` | A 0.2.0 stamp, which has no `sv`. |
| `stale` | The plugin is older than the runtime's minor version. |
| `unsupported` | The stamp format is newer than the runtime knows. |
| `unstamped` | The remote loaded and pushed no stamp. It raises `unstamped-remote` for the platform team. |
