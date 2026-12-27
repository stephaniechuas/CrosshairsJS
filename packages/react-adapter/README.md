# @crosshairsjs/react-adapter

The CrosshairsJS adapter for React 18 and 19. It names the React component behind a write or a crash, and freezes the first render error. With `ENABLE_CROSSHAIRS` not `true`, the build plugin swaps it for a no-op entry point.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Setup

1. Install the adapter:

	```sh
	npm i -D @crosshairsjs/react-adapter
	```

2. In the host, call `registerReactAdapter()` before the first render.

3. Wrap the root of the host and of each React remote in `MfeProfilerBoundary`:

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

The host must also boot `@crosshairsjs/runtime`. [Add CrosshairsJS to your app](https://stephaniechuas.github.io/CrosshairsJS/guide/add-to-your-app) covers the whole setup.

## Reference

[REFERENCE.md](REFERENCE.md) lists every component and function. It is written for agents and ships in the package, at `node_modules/@crosshairsjs/react-adapter/REFERENCE.md`. The docs site has the [React adapter reference](https://stephaniechuas.github.io/CrosshairsJS/reference/react-adapter) for people, with examples.
