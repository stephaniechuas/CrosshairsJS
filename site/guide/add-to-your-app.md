# Add CrosshairsJS to your app

This guide adds CrosshairsJS to a Module Federation host and its remotes.

```mermaid
flowchart LR
	subgraph Remote["Each remote · its own team"]
		R1["crosshairs.manifest.json<br/><small>what it may read and write</small>"]
		R2["Build plugin"]
		R3["Adapter around the root"]
	end
	subgraph Host["Host · platform team"]
		H1["Build plugin"]
		H2["boot()<br/><small>before any remote loads</small>"]
		H3["Dev middleware<br/><small>stores the evidence</small>"]
	end
	Remote -->|"remoteEntry.js and the manifest"| H2
	H2 --> H3
```

The build plugin supports Rsbuild, Rspack, webpack, and esbuild. The adapters support React 18 and 19, and Angular 17 or later.

## Install the packages

Version 0.5.0 is not published to npm. Build the six packages from the repository, pack them as tarballs, and install the tarballs in your app.

1. Build and pack the packages.

	```sh
	git clone https://github.com/stephaniechuas/CrosshairsJS
	cd CrosshairsJS
	pnpm install
	pnpm build
	mkdir -p ../crosshairs-packs
	for p in runtime build-plugin cli dev-middleware react-adapter angular-adapter; do
		(cd packages/$p && pnpm pack --pack-destination ../../../crosshairs-packs)
	done
	```

	The `crosshairs-packs` folder now holds six files, from `crosshairsjs-angular-adapter-0.5.0.tgz` to `crosshairsjs-runtime-0.5.0.tgz`.

2. In your app, install the tarballs that each part needs. Always include the runtime tarball. The adapters, the CLI, and the dev middleware depend on `@crosshairsjs/runtime`, and npm can't fetch it from the registry.

	| Part of your app | Tarballs |
	|---|---|
	| Host | `runtime`, `build-plugin`, `dev-middleware`, `cli`, and the adapter for its framework |
	| React remote | `runtime`, `build-plugin`, `react-adapter` |
	| Angular remote | `runtime`, `build-plugin`, `angular-adapter` |

	For a React host:

	```sh
	npm i -D ../crosshairs-packs/crosshairsjs-runtime-0.5.0.tgz \
		../crosshairs-packs/crosshairsjs-build-plugin-0.5.0.tgz \
		../crosshairs-packs/crosshairsjs-dev-middleware-0.5.0.tgz \
		../crosshairs-packs/crosshairsjs-cli-0.5.0.tgz \
		../crosshairs-packs/crosshairsjs-react-adapter-0.5.0.tgz
	```

Install the CLI in the workspace before you run `npx crosshairs`. Outside a workspace that has it, npx looks on the npm registry for a package named `crosshairs`, which is a different package.

## Write a manifest for each micro-frontend

1. In the folder of each micro-frontend, run `init` with the micro-frontend's name and its owning team. For the host, add `--host`.

	```sh
	npx crosshairs init --mfe remote-search --team team-search
	```

	`init` writes `crosshairs.manifest.json` and prints the build plugin setup for that micro-frontend.

2. Edit `approved.read` and `approved.write` to list the shared resources that the micro-frontend reads and writes. `init` fills in a namespace from the name, such as `storage::local::search:*`.

	```json
	{
		"mfe": "remote-search",
		"ownerTeam": "team-search",
		"approved": {
			"read": ["storage::local::search:*", "storage::local::shared:prefs"],
			"write": ["storage::local::search:*", "css-var::--search-*"]
		},
		"css": { "scopePrefix": ".search-" }
	}
	```

	The [manifest reference](/reference/manifest) lists every field and the resource id format.

## Add the build plugin

1. Add the plugin to each micro-frontend's bundler config, the host included. For Rsbuild:

	```ts
	// rsbuild.config.ts
	import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';

	export default defineConfig({
		plugins: [
			pluginReact(),
			pluginCrosshairs({ mfe: 'remote-search', ownerTeam: 'team-search', buildId: process.env.BUILD_ID ?? 'local', env: 'sit' }),
		],
	});
	```

	For webpack, Rspack, or esbuild, import `crosshairsWebpack`, `crosshairsRspack`, or `crosshairsEsbuild` from `@crosshairsjs/build-plugin` and pass the same options.

2. Copy `crosshairs.manifest.json` into each remote's build output, next to `remoteEntry.js`. The sandbox does this in `examples/mf-sandbox/rsbuild.factory.mjs`.

3. Set `ENABLE_CROSSHAIRS=true` in the dev, SIT, and UAT builds only. Without it, the plugin compiles every CrosshairsJS branch out of the bundle and swaps the adapters for no-op entry points. The plugin never reads `NODE_ENV`.

## Boot the collector in the host

Call `boot()` before the host imports the app, before any remote loads, and before Zone.js loads. If `boot()` runs later, it can miss the first writes and patches.

```ts
// host/src/bootstrap.ts
declare const __CROSSHAIRS_ENABLED__: boolean;

async function start() {
	if (__CROSSHAIRS_ENABLED__) {
		const { boot } = await import('@crosshairsjs/runtime');
		boot({
			env: 'dev',
			manifests: [hostManifest, ...remoteManifests],
		});
	}
	const { mountApp } = await import('./App');
	mountApp(document.getElementById('root')!);
}

start();
```

`hostManifest` is the host's own manifest. `remoteManifests` are the remotes' manifests, which the sandbox host fetches from each remote's URL. `boot()` never throws. If it fails, it logs one `console.warn`, restores the hooks it touched, and returns `null`. The app then runs without instrumentation.

If the host uses Module Federation 2, add `crosshairsFederationPlugin()` from `@crosshairsjs/runtime` to `runtimePlugins`. The sandbox host shows the setup in `examples/mf-sandbox/host/src/crosshairs-federation.ts`.

The [runtime reference](/reference/runtime) lists every `boot()` option.

## Add the framework adapter

For React, call `registerReactAdapter()` in the host before the first render. Wrap the root of the host and of each React remote in `MfeProfilerBoundary`:

```tsx
import { MfeProfilerBoundary } from '@crosshairsjs/react-adapter';

export function mount(el: HTMLElement) {
	const root = createRoot(el);
	root.render(
		<MfeProfilerBoundary mfe="remote-react">
			<Cart />
		</MfeProfilerBoundary>,
	);
	return () => root.unmount();
}
```

For Angular, add `provideCrosshairs({ mfe })` to the providers. Call `crosshairsMount()` when the remote mounts and `crosshairsUnmount()` when it unmounts. Wrap the bootstrap in `runInMfe()`. The sandbox's Checkout remote shows the full setup in `examples/mf-sandbox/remote-angular/src/mount.ts`. If the remote renders overlays outside its component tree, call `registerOverlayContainer(el, mfe)` for each overlay container.

## Store the evidence on your dev server

Mount the dev middleware in your dev server. It accepts flushes and incidents on `/__crosshairs`, which is the collector's default sink in dev. It works with Connect and Express.

```js
import { crosshairsDevMiddleware } from '@crosshairsjs/dev-middleware';

app.use(crosshairsDevMiddleware({ dir: '.crosshairs' }));
```

## Check the setup

1. Build a micro-frontend with `ENABLE_CROSSHAIRS=true`.
2. Run `doctor` against its build output:

	```sh
	npx crosshairs doctor --mfe remote-search --dist dist
	```

	`doctor` prints `OK` and exits with `0` when the manifest is valid, the stamps are in the build output, and the plugin version matches the runtime. It exits with `4` when a check fails.

3. Open the app in dev, use it, and run `npx crosshairs status`. The report shows `boot installed` and the hook state of each seam, as in the [example `status` output](/examples#check-the-collector-s-health).

In SIT and UAT, the collector stays off until you open a tab with `?crosshairs=1`.

## Next steps

- [Find the cause of a crash](/guide/debug-a-crash).
- [Gate a build in CI](/guide/gate-a-build-in-ci).
