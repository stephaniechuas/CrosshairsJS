# @crosshairsjs/angular-adapter

The CrosshairsJS adapter for Angular with Zone.js. It installs an `ErrorHandler` that freezes the first error, tracks mount epochs, and names the component that wrote a value or crashed. When `ENABLE_CROSSHAIRS` is not `true`, the build plugin swaps it for a no-op entry point.

Part of [CrosshairsJS](https://github.com/stephaniechuas/CrosshairsJS). Version 0.5.1.

## Install

```sh
npm i -D @crosshairsjs/angular-adapter
```

## Set up

Add the providers when the micro-frontend creates its application:

```ts
import { provideCrosshairs } from '@crosshairsjs/angular-adapter';

const appRef = await createApplication({
	providers: [provideZoneChangeDetection({ eventCoalescing: true }), ...provideCrosshairs({ mfe: 'remote-checkout' })],
});
```

## Reference

The [framework adapters reference](https://stephaniechuas.github.io/CrosshairsJS/reference/adapters#angular) lists every export, with a full mount example.
