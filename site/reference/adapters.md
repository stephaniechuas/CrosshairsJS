# Framework adapters

The adapters name the component that wrote a value or crashed. With `ENABLE_CROSSHAIRS` not `true`, the build plugin swaps each adapter for its no-op entry point.

## React

`@crosshairsjs/react-adapter` supports React 18 and 19.

| Export | Use |
|---|---|
| `registerReactAdapter()` | Registers the adapter with the collector. The host calls it once, before the first render. |
| `MfeProfilerBoundary` | Props: `mfe`, `fallback`. Wraps a micro-frontend's root in a `<Profiler>` and a mount epoch, and freezes the first error with its component stack. |
| `CrosshairsBoundary` | Props: `mfe`, `fallback`. Freezes the first error with its component stack, without the `<Profiler>`. |
| `createReactAdapter(React)` | Builds the adapter object, for a custom registration. |

When a click lands in DOM that a non-React remote rendered inside a React host, the adapter stops at the first element that React didn't render. The write is then reported as unknown with cause `untagged-mfe`, or attributed by that remote's own stamps.

### Example: wrap a React remote

Each React remote wraps its root in its mount function. This code is from `examples/mf-sandbox/remote-react/src/mount.tsx`:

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

The host calls `registerReactAdapter()` before its first render, then wraps its app in `<MfeProfilerBoundary mfe="host">`.

### Example: component names in an incident

In this sandbox session, `Cart.savePrefsUsd` in the Cart remote overwrote `shared:prefs`, and Checkout crashed when it read the value:

<!-- live:incident head=8 -->
```text
$ npx crosshairs incident inc-0045-1be9d91e
inc-0045-1be9d91e  TypeError: Cannot read properties of undefined (reading 'toUpperCase')
  session s-1be9d91ee17f8119 · journey checkout · fingerprint fp-018818cd33ee
  source=window.error mfe=remote-angular fn=remote-angular::src/checkout.component.ts#CheckoutComponent.computeTotal component=CheckoutComponent (exact)
  causalityStatus=confirmed card=red enforceable=true
  CONFIRMED: remote-react (team-cart, build unknown) cross-mfe-clobber on storage::local::shared:prefs
    writer fn remote-react::src/Cart.tsx#Cart.savePrefsUsd in Cart at seq 43
    victim remote-angular journey CheckoutComponent read at seq 44
…
```
<!-- /live -->

## Angular

`@crosshairsjs/angular-adapter` supports Angular with Zone.js.

| Export | Use |
|---|---|
| `provideCrosshairs({ mfe })` | Providers that install `CrosshairsErrorHandler` and register the adapter. |
| `CrosshairsErrorHandler` | An `ErrorHandler` that freezes the first error. |
| `crosshairsMount(mfe)` | Starts a mount epoch. Returns the epoch. |
| `crosshairsUnmount(mfe, epoch)` | Ends the mount epoch. |
| `runInMfe(mfe, fn, component?)` | Runs `fn` as the micro-frontend, for bootstrap and callbacks. |
| `registerOverlayContainer(el, mfe)` | Marks an overlay container, such as a Material overlay, as owned by the micro-frontend. |
| `registerAngularAdapter()` | Registers the adapter with the collector. |

With Zone.js on the page, the collector leaves Zone's patches in place and marks those seams `zone-chained` in the health report. A `ZoneAwarePromise` reaction reports unknown attribution with cause `zone`. `crosshairs coverage <incident>` lists each unknown cause.

### Example: mount an Angular remote

Zone.js arrives with this remote, after the host's boot. This code is from `examples/mf-sandbox/remote-angular/src/mount.ts`:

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

Overlays render outside the component tree. Call `registerOverlayContainer(el, 'remote-angular')` so that writes from them stay attributed.

### Example: Zone.js in the health report

`crosshairs status` from a sandbox session with the Angular remote mounted:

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
