# @crosshairsjs/react-adapter reference

For agents. Lists only the public API. Docs for people: https://stephaniechuas.github.io/CrosshairsJS/reference/react-adapter

## Index

- [`MfeProfilerBoundary`](#mfeprofilerboundary)
- [`CrosshairsBoundary`](#crosshairsboundary)
- [`registerReactAdapter`](#registerreactadapter)
- [`createReactAdapter`](#createreactadapter)
- [Internal exports](#internal-exports): exported, not for use

## Off builds

All are no-ops in the `@crosshairsjs/react-adapter/noop` entry, which the build plugin swaps in when `ENABLE_CROSSHAIRS` is not `true`.

## `MfeProfilerBoundary`

`<MfeProfilerBoundary mfe: string fallback?: ReactNode>{children}</MfeProfilerBoundary>`

- Wraps one MFE's root. Starts a mount epoch in a layout effect, ends it on unmount.
- Reports render time through `<Profiler id={mfe}>`.
- Contains a `CrosshairsBoundary`.
- No collector on the page: renders `children` only.

```tsx
root.render(<MfeProfilerBoundary mfe="remote-react"><Cart /></MfeProfilerBoundary>);
```

## `CrosshairsBoundary`

`<CrosshairsBoundary mfe: string fallback?: ReactNode>{children}</CrosshairsBoundary>`

- Error boundary. Reports the first render error with the component stack and a fiber summary.
- After an error renders `fallback`, or `<div role="alert">` with `<mfe> failed to render`.

## `registerReactAdapter`

`registerReactAdapter(): void`. Registers the adapter with the collector. Repeat calls do nothing. Call in the host before the first render.

## `createReactAdapter`

`createReactAdapter(React): CrosshairsAdapter`. The adapter object, for `getCrosshairs()?.registerAdapter()`. Not in the `noop` entry.

## Internal exports

Used by the adapter itself and its tests. Don't call them.

`currentOwnerFiber` `fiberFromDom` `mfeOfFiber` `nearestComponent` `summarizeFiber`
