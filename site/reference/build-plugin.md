# Build plugin

`@crosshairsjs/build-plugin` stamps each function with its owner at compile time and wraps the callbacks that code schedules. It is built on unplugin.

## Entry points

| Bundler | Import |
|---|---|
| Rsbuild | `pluginCrosshairs` from `@crosshairsjs/build-plugin/rsbuild` |
| webpack | `crosshairsWebpack` from `@crosshairsjs/build-plugin` |
| Rspack | `crosshairsRspack` from `@crosshairsjs/build-plugin` |
| esbuild and the Angular CLI application builder | `crosshairsEsbuild` from `@crosshairsjs/build-plugin` |

Each entry point adds the transform, the `__CROSSHAIRS_ENABLED__` and `__CROSSHAIRS_ENV__` defines, and the adapter aliases.

### Example: add the plugin

Every app in `examples/mf-sandbox` uses the Rsbuild entry point:

```ts
// rsbuild.config.ts
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';

export default defineConfig({
	plugins: [pluginCrosshairs({ mfe: 'remote-react', ownerTeam: 'team-cart', buildId: process.env.BUILD_ID ?? 'local', env: 'sit', reactProfiling: true })],
});
```

The other bundlers take the same options:

```ts
import { crosshairsWebpack, crosshairsRspack, crosshairsEsbuild } from '@crosshairsjs/build-plugin';

// webpack
plugins: [crosshairsWebpack({ mfe, ownerTeam, buildId })];
// Rspack
plugins: [crosshairsRspack({ mfe, ownerTeam, buildId })];
// esbuild, or the Angular CLI application builder
plugins: [crosshairsEsbuild({ mfe, ownerTeam, buildId })];
```

`npx crosshairs init` prints the same setup for a new micro-frontend. Its output is in the [example output](/examples#write-a-first-manifest).

## Options

| Option | Default | Description |
|---|---|---|
| `mfe` | required | The micro-frontend name. It must match `mfe` in the manifest. |
| `ownerTeam` | required | The team that owns the micro-frontend. |
| `buildId` | required | The build identifier, such as the CI build number. |
| `enabled` | `process.env.ENABLE_CROSSHAIRS === 'true'` | Turns the plugin on. The plugin never reads `NODE_ENV`. |
| `env` | `'sit'` | `'dev'`, `'sit'`, or `'uat'`. The value of `__CROSSHAIRS_ENV__`. |
| `includeBodyHash` | `false` | Adds an 8-character SHA-1 hash of each function body. Use it in dev only. |
| `reactProfiling` | `false` | Aliases `react-dom` to `react-dom/profiling` so that `<Profiler>` timings work in minified builds. |
| `include` | source files under the app | A `RegExp` of files to transform. |
| `exclude` | none | A `RegExp` of files to skip. |
| `root` | the app folder | The folder that file paths in stamps are relative to. |
| `styleAttribute` | `true` | Rsbuild only. Tags the styles that the build injects with the micro-frontend name. |
| `scaffoldManifest` | `true` | Writes a starter `crosshairs.manifest.json` when the micro-frontend has none. See [Starter manifest](#starter-manifest). |

## Starter manifest

When the plugin is enabled and the micro-frontend's folder has no `crosshairs.manifest.json`, the plugin writes one there. Rsbuild writes it before the dev server starts (`npm start`) and before a build. With webpack, Rspack, and esbuild, the plugin writes it when the build or watch starts. It writes into `root` when you set it. Otherwise it writes into the nearest folder with a `package.json` at or above the bundler's project folder (webpack and Rspack `context`, esbuild `absWorkingDir`), so a build started from a monorepo root still writes into the micro-frontend's folder.

The plugin fills in `mfe`, `ownerTeam`, and `repository` from the folder's `package.json`. It leaves `approved.read`, `approved.write`, `css.scopePrefix`, `multiWriter`, and, without a `package.json` repository, `repository` empty, for the developer to fill in. It never overwrites a manifest that exists. Set `scaffoldManifest: false` to turn this off.

A starter manifest for a micro-frontend whose `package.json` has no repository looks like this:

```json
{
	"$schema": "https://crosshairsjs.dev/schemas/crosshairs.manifest.schema.json",
	"mfe": "remote-search",
	"ownerTeam": "team-search",
	"repository": "",
	"approved": { "read": [], "write": [] },
	"css": { "scopePrefix": "" },
	"multiWriter": []
}
```

The starter manifest is valid, so the runtime accepts it. `crosshairs doctor` still fails until the manifest names the repository.

## What it adds to an enabled build

- Each wrapped function carries `mfe`, `ownerTeam`, `buildId`, `file`, `line`, `symbol`, and `enclosingComponent`.
- Functions, Angular methods, inline React hook callbacks, JSX event handlers, and callbacks passed to timers and promises are wrapped.
- Each bundle pushes one record, `{ mfe, ownerTeam, buildId, sv: 1, pv: '0.5.0' }`, into `globalThis.__CROSSHAIRS_STAMPS__` when it loads.

The `line` is where the wrapped function starts, not the exact statement.

## What a disabled build contains

With `enabled` false, `__CROSSHAIRS_ENABLED__` is `false` and every `if (__CROSSHAIRS_ENABLED__)` branch is dead code. The React and Angular adapters resolve to their `noop` entry points. The bundle has no stamp, no wrapper, and no runtime import.

## Stamp states

The runtime reads each bundle's stamp record and gives it one of these states:

| State | Meaning |
|---|---|
| `ok` | The stamp format and the plugin version match the runtime. |
| `legacy` | A 0.2.0 stamp, which has no `sv`. |
| `stale` | The plugin is older than the runtime's minor version. |
| `unsupported` | The stamp format is newer than the runtime knows. |
| `unstamped` | The remote loaded and pushed no stamp. It raises `unstamped-remote` for the platform team. |
