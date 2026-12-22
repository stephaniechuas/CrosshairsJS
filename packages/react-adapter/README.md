# @crosshairsjs/react-adapter

The CrosshairsJS adapter for React 18 and 19: a per-MFE `<Profiler>` and mount epoch (`MfeProfilerBoundary`), a first-error freeze with component stack (`CrosshairsBoundary`), and owner-fiber and DOM-to-component resolution so a write or crash names the component that did it. With `ENABLE_CROSSHAIRS` not `true`, the build plugin swaps it for a no-op entry point.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Use

```sh
npm i -D @crosshairsjs/react-adapter
```

The host registers the adapter once and wraps its own root; each React remote wraps its root in its mount function. From `examples/mf-sandbox/remote-react/src/mount.tsx`:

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

And in the host (`host/src/App.tsx`): `registerReactAdapter()` before the first render, then `<MfeProfilerBoundary mfe="host">` around the app.

## What it gives you

Component names on writes and crashes. This is the incident from a live sandbox session: the Cart remote's `Cart.savePrefsUsd` overwrote `shared:prefs` inside the `Cart` component, and Checkout crashed reading it:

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

## 0.5.0 changes

- Adapters are versioned and listed in the registry (`status` shows `2 adapter(s)`).
- Stricter DOM resolution: when a click lands in DOM that a non-React remote rendered inside a React host, the resolver stops at the first element that isn't React's instead of walking up to the host's fiber. Before, writes from such a remote were blamed on the host; now they are reported as unknown with cause `untagged-mfe` (or attributed by that remote's own stamps).
