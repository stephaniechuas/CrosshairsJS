<!-- Generated from site/reference/angular-adapter.md by scripts/package-references.mjs. Edit that page, then run the script. -->

# Angular adapter

Reference for `@crosshairsjs/angular-adapter` 0.5.0. The same page is on the [docs site](https://stephaniechuas.github.io/CrosshairsJS/reference/angular-adapter).

`@crosshairsjs/angular-adapter` names the Angular component behind a write or a crash, and freezes the first error through an `ErrorHandler`. It works with Angular 17 and later, with Zone.js. With `ENABLE_CROSSHAIRS` not `true`, the build plugin swaps it for the `@crosshairsjs/angular-adapter/noop` entry point.

## Functions

| Function | What it does |
|---|---|
| `provideCrosshairs({ mfe })` | Returns the providers for `bootstrapApplication` or `createApplication`. They replace `ErrorHandler` with a `CrosshairsErrorHandler` for `mfe`. It also registers the adapter. |
| `crosshairsMount(mfe)` | Starts a mount epoch and returns it, or `null` without a collector. It also registers the adapter. |
| `crosshairsUnmount(mfe, epoch)` | Ends that epoch. A callback that runs after it counts as a zombie write. |
| `runInMfe(mfe, fn, component?)` | Runs `fn` with `mfe` and `component` as the owner of what it does. Use it for the bootstrap and for callbacks that Angular calls outside your code. Without a collector, it only runs `fn`. |
| `registerOverlayContainer(el, mfe)` | Marks a container that renders outside the component tree, such as a CDK overlay, as owned by `mfe`, so that writes from it keep their owner. |
| `registerAngularAdapter()` | Registers the adapter with the collector. A second call does nothing. |
| `createAngularAdapter()` | Returns the adapter object that `registerAngularAdapter()` registers. |

A remote's mount function, from the sandbox's Angular 18 remote:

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

## Keep your own error handler

`new CrosshairsErrorHandler(mfe, delegate)` reports each error to the collector, then passes it to `delegate`. Provide it in place of `provideCrosshairs`:

```ts
{ provide: ErrorHandler, useFactory: () => new CrosshairsErrorHandler('remote-angular', new MyErrorHandler()) }
```

Your handler gets every error, with CrosshairsJS on or off. Without a delegate, the handler calls `console.error`.

## Zone.js

Zone.js loads with the Angular remote, after the host has booted the collector. The collector leaves Zone's patches in place and marks those hooks `zone-chained` in the health report. A `ZoneAwarePromise` reaction reports unknown attribution with the cause `zone`. `crosshairs coverage <incident>` lists each cause.
