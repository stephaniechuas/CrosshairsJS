<!-- Generated from site/reference/react-adapter.md by scripts/package-references.mjs. Edit that page, then run the script. -->

# React adapter

Reference for `@crosshairsjs/react-adapter` 0.5.0. The same page is on the [docs site](https://stephaniechuas.github.io/CrosshairsJS/reference/react-adapter).

`@crosshairsjs/react-adapter` names the React component behind a write or a crash. It works with React 18 and 19. With `ENABLE_CROSSHAIRS` not `true`, the build plugin swaps it for the `@crosshairsjs/react-adapter/noop` entry point, which renders the children and records nothing.

## Components

| Component | Props | What it does |
|---|---|---|
| `MfeProfilerBoundary` | `mfe`, `fallback`, `children` | Wraps one micro-frontend's root. It starts a mount epoch before the children's effects run and ends it on unmount, so a timer that fires after the unmount counts as a zombie write. It reports render times through a `<Profiler>` with the `id` `mfe`. It contains a `CrosshairsBoundary`. Without a collector on the page, it renders only the children. |
| `CrosshairsBoundary` | `mfe`, `fallback`, `children` | An error boundary. It reports the first render error to the collector with the component stack and a summary of the fiber. After an error it renders `fallback`, or a `<div role="alert">` that says `<mfe> failed to render`. |

Wrap each React remote's root in its mount function:

```tsx
import { createRoot } from 'react-dom/client';
import { MfeProfilerBoundary } from '@crosshairsjs/react-adapter';
import { Cart } from './Cart';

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

## Functions

| Function | What it does |
|---|---|
| `registerReactAdapter()` | Registers the adapter with the collector. A second call does nothing. The host calls it once before its first render. `MfeProfilerBoundary` and `CrosshairsBoundary` also call it. |
| `createReactAdapter(React)` | Returns the adapter object that `registerReactAdapter()` registers, for a custom setup with `registerAdapter()` on the collector. |

## How it finds the component

The adapter reads the owner fiber of the code that runs, and the fiber behind a DOM node for an event. When a click lands in DOM that a non-React remote rendered inside a React host, the adapter stops at the first element that React didn't render. The write is then reported as unknown with the cause `untagged-mfe`, or attributed by that remote's own stamps. The adapter never blames the host for it.

The adapter has a version and is listed in the registry. `crosshairs status` counts it under `adapter(s)`.
