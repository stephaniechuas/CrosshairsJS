# @crosshairsjs/angular-adapter

The CrosshairsJS adapter template for Angular with Zone.js: an `ErrorHandler` that freezes the first error, mount epochs, `runInMfe` for bootstrap and callbacks, overlay container ownership and DOM-to-component resolution. With `ENABLE_CROSSHAIRS` not `true`, the build plugin swaps it for a no-op entry point.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Use

```sh
npm i -D @crosshairsjs/angular-adapter
```

From the sandbox's Angular 18 Checkout remote (`examples/mf-sandbox/remote-angular/src/mount.ts`). Zone.js arrives with this remote, after the host's pre-mount boot, and the collector chains through it rather than fighting it:

```ts
import { provideCrosshairs, crosshairsMount, crosshairsUnmount, runInMfe } from '@crosshairsjs/angular-adapter';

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

To keep your own error handler, provide `{ provide: ErrorHandler, useFactory: () => new CrosshairsErrorHandler('remote-angular', new MyErrorHandler()) }` instead of `provideCrosshairs`. Your handler gets every error, with Crosshairs on or off.

Material-style overlays render outside the component tree; call `registerOverlayContainer(el, 'remote-angular')` so writes from them stay attributed.

## What it gives you

The Angular side of an incident, with the component and line where Checkout crashed. Real `crosshairs explain` output from a live session:

<!-- live:explain head=13 -->
```text
$ npx crosshairs explain inc-0045-1be9d91e --manifests .
Incident inc-0045-1be9d91e · TypeError in remote-angular (team-checkout) · causalityStatus: confirmed

What happened
  remote-angular (team-checkout) crashed with TypeError: Cannot read properties of undefined (reading 'toUpperCase') in CheckoutComponent.computeTotal.
  remote-react (team-cart) wrote localStorage key "shared:prefs" 55 ms earlier: currency changed from an object with code, symbol to the string "USD".
  remote-angular then read that value in the same chain of calls.

Who did it
  remote-react (team-cart) · src/Cart.tsx#Cart.savePrefsUsd, function at line 29 · confidence exact
  Card: YELLOW cross-mfe-clobber on storage::local::shared:prefs, subkey currency

Who broke
…
```
<!-- /live -->

## Zone.js and 0.5.0

With Zone.js present, the collector leaves Zone's patches in place and marks those seams `zone-chained` in the health report instead of re-patching. Real `crosshairs status` from a session with the Angular remote mounted:

<!-- live:status -->
```text
$ npx crosshairs status
Session s-97b687f2fc3b3898 · journey browse · instance i-1deedb6089ba7a6d (load 1) · sit · runtime 0.5.0 · seq 61
Start: boot installed (pre-mount)
  hooks: 31 installed
  dropped 0 (ring 0, queue 0, redaction 0) · queue 0/8
  unknown attribution 0/0 (0%)
  hook p50 0ms / p95 0ms (budget 0.5/3) · memory 1086B of 1000000B
  sink dev (enabled): 0 failed attempt(s), 0 undelivered
Latest: boot installed (pre-mount)
  hooks: 26 installed, 5 zone-chained
    zone-chained: Promise.then, queueMicrotask, requestAnimationFrame, setInterval, setTimeout
  dropped 0 (ring 0, queue 0, redaction 0) · queue 0/8
  unknown attribution 8/21 (38.1%): async-boundary 1, unattributed-stylesheet 4, untagged-mfe 3
  hook p50 0ms / p95 0.5ms (budget 0.5/3) · memory 74164B of 1000000B
  sink dev (enabled): 0 failed attempt(s), 0 undelivered
  redaction removed/truncated: record 0/2

Registries v1: 4 stamped MFE(s), 4 manifest(s), 1 sink(s), 2 adapter(s), policy builtin, redaction builtin
# exit code 0
```
<!-- /live -->

ZoneAwarePromise reactions report unknown attribution with cause `zone` rather than an inherited guess; `crosshairs coverage <incident>` explains each unknown cause.
