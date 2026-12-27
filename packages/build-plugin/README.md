# @crosshairsjs/build-plugin

The CrosshairsJS build plugin (unplugin). At compile time it stamps every function it wraps with who owns it (`mfe`, `ownerTeam`, `buildId`, `file`, `line`, `symbol`, `enclosingComponent`) and wraps async scheduling so attribution survives `setTimeout`, promises and event handlers. With `ENABLE_CROSSHAIRS` not `true`, it compiles to nothing.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Install

```sh
npm i -D @crosshairsjs/build-plugin @crosshairsjs/runtime @crosshairsjs/cli
```

`@crosshairsjs/cli` provides the `npx crosshairs` commands below; without it installed, npx would look on the npm registry for an unrelated `crosshairs` package (see the [CLI README](../cli/README.md#install)).

Start with `npx crosshairs init`, which writes the team's `crosshairs.manifest.json` and prints the setup. Real output:

<!-- live:init -->
```text
$ npx crosshairs init --mfe remote-search --team team-search --manifests <tmp>
Created <tmp>/crosshairs.manifest.json

Build plugin setup:
// rsbuild.config.ts
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';
export default defineConfig({
  plugins: [pluginCrosshairs({ mfe: 'remote-search', ownerTeam: 'team-search', buildId: process.env.BUILD_ID ?? 'local', env: 'sit' })],
});
// webpack: plugins: [crosshairsWebpack({ mfe: 'remote-search', ownerTeam: 'team-search', buildId })] from '@crosshairsjs/build-plugin'
// The plugin reads crosshairs.manifest.json, registers it from the bundle and copies it next to remoteEntry.js; build with ENABLE_CROSSHAIRS=true for dev/SIT only.

Then verify with: npx crosshairs doctor --dist <build output dir>
# exit code 0
```
<!-- /live -->

## Setup per bundler

```ts
// Rsbuild (rsbuild.config.ts), as used by every app in examples/mf-sandbox
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';
plugins: [pluginModuleFederation({ name: 'remote_react', exposes }), pluginCrosshairs({ env: 'sit', reactProfiling: true })] // mfe and ownerTeam from crosshairs.manifest.json

// webpack / Rspack
import { crosshairsWebpack, crosshairsRspack } from '@crosshairsjs/build-plugin';
plugins: [crosshairsWebpack({ mfe, ownerTeam, buildId })]

// esbuild (Angular CLI application builder plugins)
import { crosshairsEsbuild } from '@crosshairsjs/build-plugin';
plugins: [crosshairsEsbuild({ mfe, ownerTeam, buildId })]
```

| Option | Default | What it does |
|---|---|---|
| `mfe`, `ownerTeam`, `buildId` | from `crosshairs.manifest.json`, the federation name, CI or git | Stamped into every wrapped function and into the bundle's stamp record. Options win; the build prints where each came from. |
| `manifest`, `registerManifest`, `emitManifest` | on | A remote ships its manifest next to `remoteEntry.js` and registers it from its own bundle. |
| `federationPlugin`, `devSink` | on (Rsbuild) | Adds the federation runtime plugin on hosts and mounts the dev sink on `rsbuild dev`. |
| `enabled` | `process.env.ENABLE_CROSSHAIRS === 'true'` | The only switch. `NODE_ENV` is never used. |
| `env` | `'sit'` | `'dev'`, `'sit'` or `'uat'`, baked into `__CROSSHAIRS_ENV__`. |
| `includeBodyHash` | off | 8-character SHA-1 of each function body (dev only; SIT uses `buildId`). |
| `reactProfiling` | off | Aliases `react-dom` to `react-dom/profiling` so `<Profiler>` timings work in minified SIT builds. |
| `include`, `exclude`, `root` | source files under the app | What gets transformed and how file paths are written. |

## What 0.5.0 adds

- **Versioned stamps.** Each bundle pushes one record (`{ mfe, ownerTeam, buildId, sv: 1, pv: '0.5.0' }`) into `globalThis.__CROSSHAIRS_STAMPS__` when it loads. The runtime reads these into its attribution registry, so it can tell a current stamp from a legacy (0.2.0, no `sv`), stale or unsupported one, and a remote that was never stamped at all.
- **Compile-time coverage.** A remote loaded without stamps is not silently unknown any more: it becomes a Yellow `unstamped-remote` finding escalated to the platform team, its writes are reported with cause `untagged-mfe`, and `crosshairs compliance` lists it.
- **`crosshairs doctor`** checks a team's build output for stamps, the plugin version and the manifest before they ship.

Real `doctor` output against the sandbox's SIT build of the Cart remote:

<!-- live:doctor -->
```text
$ npx crosshairs doctor --mfe remote-react --manifests remote-react --dist dist-sit/remote-react
Doctor for remote-react: OK
  ok   manifest present: found for remote-react
  ok   manifest valid: mfe, ownerTeam and patterns are valid
  ok   write patterns declared: 6 approved.write pattern(s)
  ok   stamps in build output: stamp format 1, plugin 0.5.0 in ./dist-sit/remote-react
  ok   plugin up to date: plugin 0.5.0, runtime 0.5.0
  ok   manifest emitted with the bundle: crosshairs.manifest.json is in the build output
  ok   runtime saw stamps: attribution registry: ok, plugin 0.5.0, 2 module(s)
# exit code 0
```
<!-- /live -->

And `compliance` after three sessions, one of which loaded `remote-legacy`, a remote built without this plugin:

<!-- live:compliance -->
```text
$ npx crosshairs compliance
Compliance · 3 of 4 remotes reporting stamped evidence
Scope: 3 session(s) · 2 incident(s)

  remote             stamp             plugin     manifest  tier       findings
  remote-angular     stamped           0.5.0      present   full       ok
  remote-legacy      unstamped         -          missing   unobserved loaded without build-plugin stamps (build-plugin mandate); no crosshairs.manifest.json registered
  remote-react       stamped           0.5.0      present   full       ok
  remote-wishlist    stamped           0.5.0      present   full       ok

Surfaces not fully active
  asyncContext=partial in 3 session(s)
  crossOriginFrames=partial in 3 session(s)
  windowGlobals=partial in 3 session(s)

Health: unknown attribution 32.7% · dropped events 0 · undelivered sink payloads 0
# exit code 0
```
<!-- /live -->

## Gating

With `enabled: false`, `__CROSSHAIRS_ENABLED__` is `false`, every `if (__CROSSHAIRS_ENABLED__)` branch is dead code, the adapters resolve to no-op entry points and no stamp, wrapper or runtime import is left in the bundle. The sandbox's build-gating suite checks the built files for these markers on and off.
