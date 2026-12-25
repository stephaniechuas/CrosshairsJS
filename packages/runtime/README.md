# @crosshairsjs/runtime

The CrosshairsJS browser collector. It records reads and writes on shared browser state, freezes the first error, and sends the evidence to a sink. It runs in dev, SIT, and UAT builds only. The build plugin compiles it out when `ENABLE_CROSSHAIRS` is not `true`.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Setup

Install the runtime with the build plugin:

```sh
npm i -D @crosshairsjs/runtime @crosshairsjs/build-plugin
```

Call `boot()` in the host before the host imports the app, before any remote loads, and before Zone.js loads:

```ts
// host/src/bootstrap.ts
import hostManifest from '../crosshairs.manifest.json';
import type { CrosshairsManifest } from '@crosshairsjs/runtime';

declare const __CROSSHAIRS_ENABLED__: boolean;

async function start() {
	if (__CROSSHAIRS_ENABLED__) {
		const { boot } = await import('@crosshairsjs/runtime');
		boot({ env: 'dev', manifests: [hostManifest as CrosshairsManifest] });
	}
	const { mountApp } = await import('./App');
	mountApp(document.getElementById('root')!);
}

start();
```

Pass only the host's own manifest. Each remote's bundle registers its own manifest when the remote runs. `boot()` never throws. If it fails, it logs one `console.warn` and returns `null`, and the app runs without instrumentation.

[Add CrosshairsJS to your app](https://stephaniechuas.github.io/CrosshairsJS/guide/add-to-your-app) covers the whole setup, including the manifest, the build plugin, and the adapters.

## Reference

[REFERENCE.md](REFERENCE.md) lists every `boot()` option, collector method, and export. It is written for agents and ships in the package, at `node_modules/@crosshairsjs/runtime/REFERENCE.md`. The docs site has the [runtime reference](https://stephaniechuas.github.io/CrosshairsJS/reference/runtime) for people, with examples.
