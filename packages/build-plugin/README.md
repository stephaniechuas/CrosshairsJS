# @crosshairsjs/build-plugin

The CrosshairsJS build plugin. At compile time it stamps each function with its owner: the MFE, team, build, file, line, and symbol. It works with Rsbuild, Rspack, webpack, and esbuild. With `ENABLE_CROSSHAIRS` not `true`, it compiles to nothing.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Setup

1. Install the plugin, the runtime, and the CLI:

	```sh
	npm i -D @crosshairsjs/build-plugin @crosshairsjs/runtime @crosshairsjs/cli
	```

2. Write the micro-frontend's manifest. `init` writes `crosshairs.manifest.json` and prints the plugin setup for your bundler:

	```sh
	npx crosshairs init --mfe remote-search --team team-search
	```

3. Add the plugin after Module Federation. For Rsbuild:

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

	For webpack, Rspack, or esbuild, use `crosshairsWebpack`, `crosshairsRspack`, or `crosshairsEsbuild` from `@crosshairsjs/build-plugin`. The plugin reads `mfe` and `ownerTeam` from the manifest.

4. Build with `ENABLE_CROSSHAIRS=true` in dev, SIT, and UAT only.

5. Check the build output:

	```sh
	npx crosshairs doctor --mfe remote-search --dist dist
	```

	`doctor` exits with `0` when the manifest, the stamps, and the plugin version are right.

[Add CrosshairsJS to your app](https://stephaniechuas.github.io/CrosshairsJS/guide/add-to-your-app) covers the whole setup.

## Reference

[REFERENCE.md](REFERENCE.md) lists every entry point and option, and what an enabled and a disabled build contain. It is written for agents and ships in the package, at `node_modules/@crosshairsjs/build-plugin/REFERENCE.md`. The docs site has the [build plugin reference](https://stephaniechuas.github.io/CrosshairsJS/reference/build-plugin) for people, with examples.
