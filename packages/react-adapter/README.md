# @crosshairsjs/react-adapter

The CrosshairsJS adapter for React 18 and 19. It names the component that wrote a value or crashed, and freezes the first error with its component stack. When `ENABLE_CROSSHAIRS` is not `true`, the build plugin swaps it for a no-op entry point.

Part of [CrosshairsJS](https://github.com/stephaniechuas/CrosshairsJS). Version 0.5.1.

## Install

```sh
npm i -D @crosshairsjs/react-adapter
```

## Set up

The host calls `registerReactAdapter()` before its first render. Each micro-frontend wraps its root:

```tsx
import { MfeProfilerBoundary } from '@crosshairsjs/react-adapter';

root.render(
	<MfeProfilerBoundary mfe="remote-cart">
		<Cart />
	</MfeProfilerBoundary>,
);
```

## Reference

The [framework adapters reference](https://stephaniechuas.github.io/CrosshairsJS/reference/adapters#react) lists every export, with examples.
