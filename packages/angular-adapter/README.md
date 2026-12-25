# @crosshairsjs/angular-adapter

The CrosshairsJS adapter for Angular 17 and later, with Zone.js. It names the Angular component behind a write or a crash, and freezes the first error through an `ErrorHandler`. With `ENABLE_CROSSHAIRS` not `true`, the build plugin swaps it for a no-op entry point.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Setup

Install the adapter:

```sh
npm i -D @crosshairsjs/angular-adapter
```

In each Angular remote's mount function, add the providers, start and end a mount epoch, and bootstrap inside `runInMfe()`:

```ts
import { provideZoneChangeDetection } from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { provideCrosshairs, crosshairsMount, crosshairsUnmount, runInMfe } from '@crosshairsjs/angular-adapter';
import { CheckoutComponent } from './checkout.component';

export async function mount(el: HTMLElement) {
	const epoch = crosshairsMount('remote-angular');
	const appRef = await createApplication({
		providers: [provideZoneChangeDetection({ eventCoalescing: true }), ...provideCrosshairs({ mfe: 'remote-angular' })],
	});
	const hostEl = document.createElement('ra-checkout');
	el.appendChild(hostEl);
	runInMfe('remote-angular', () => appRef.bootstrap(CheckoutComponent, hostEl), 'CheckoutComponent');
	return () => { appRef.destroy(); hostEl.remove(); crosshairsUnmount('remote-angular', epoch); };
}
```

If the remote renders overlays outside its component tree, call `registerOverlayContainer(el, 'remote-angular')` for each overlay container. To keep your own `ErrorHandler`, see [keep your own error handler](https://stephaniechuas.github.io/CrosshairsJS/reference/angular-adapter#keep-your-own-error-handler).

The host must also boot `@crosshairsjs/runtime`. [Add CrosshairsJS to your app](https://stephaniechuas.github.io/CrosshairsJS/guide/add-to-your-app) covers the whole setup.

## Reference

[REFERENCE.md](REFERENCE.md) lists every function. It is written for agents and ships in the package, at `node_modules/@crosshairsjs/angular-adapter/REFERENCE.md`. The docs site has the [Angular adapter reference](https://stephaniechuas.github.io/CrosshairsJS/reference/angular-adapter) for people, with examples.
