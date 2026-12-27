# @crosshairsjs/angular-adapter reference

For agents. Lists only the public API. Docs for people: https://stephaniechuas.github.io/CrosshairsJS/reference/angular-adapter

## Index

- [`provideCrosshairs`](#providecrosshairs)
- [`crosshairsMount`](#crosshairsmount)
- [`crosshairsUnmount`](#crosshairsunmount)
- [`runInMfe`](#runinmfe)
- [`registerOverlayContainer`](#registeroverlaycontainer)
- [`CrosshairsErrorHandler`](#crosshairserrorhandler)
- [`registerAngularAdapter`](#registerangularadapter)
- [`createAngularAdapter`](#createangularadapter)

## Off builds

All are no-ops in the `@crosshairsjs/angular-adapter/noop` entry, which the build plugin swaps in when `ENABLE_CROSSHAIRS` is not `true`.

## `provideCrosshairs`

`provideCrosshairs({ mfe: string }): Provider[]`. Replaces `ErrorHandler` with `new CrosshairsErrorHandler(mfe)`, which has no delegate. Registers the adapter.

## `crosshairsMount`

`crosshairsMount(mfe: string): number | null`. Starts a mount epoch. `null` without a collector. Registers the adapter.

## `crosshairsUnmount`

`crosshairsUnmount(mfe: string, epoch: number | null): void`. Ends that epoch. Later callbacks count as zombie writes.

## `runInMfe`

`runInMfe<T>(mfe: string, fn: () => T, component?: string): T`. Runs `fn` with `mfe` and `component` as the owner. Without a collector, runs `fn`.

## `registerOverlayContainer`

`registerOverlayContainer(el: Element, mfe: string): void`. Marks a container outside the component tree as owned by `mfe`. Sets `data-crosshairs-mfe` on `el`.

## `CrosshairsErrorHandler`

`new CrosshairsErrorHandler(mfe: string, delegate?: { handleError(e): void })`. `handleError` reports to the collector, then calls `delegate.handleError`, or `console.error` without one. Never throws from the report.

```ts
{ provide: ErrorHandler, useFactory: () => new CrosshairsErrorHandler('remote-angular', new MyErrorHandler()) }
```

## `registerAngularAdapter`

`registerAngularAdapter(): void`. Registers the adapter. Repeat calls do nothing.

## `createAngularAdapter`

`createAngularAdapter(): CrosshairsAdapter`. The adapter object, for `registerAdapter()`.

```ts
const epoch = crosshairsMount('remote-angular');
const appRef = await createApplication({ providers: [...provideCrosshairs({ mfe: 'remote-angular' })] });
runInMfe('remote-angular', () => appRef.bootstrap(CheckoutComponent, hostEl), 'CheckoutComponent');
```

## Internal exports

None.

