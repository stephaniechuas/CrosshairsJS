# @crosshairsjs/runtime

The browser collector for CrosshairsJS. It records reads and writes on shared browser state, freezes the first error, links the error to the write that caused it, and sends the evidence to a sink. It runs in dev and SIT builds, and in UAT with an approved sink. The build plugin compiles it out when `ENABLE_CROSSHAIRS` is not `true`.

Part of [CrosshairsJS](https://github.com/stephaniechuas/CrosshairsJS). Version 0.5.1.

## Install

```sh
npm i -D @crosshairsjs/runtime @crosshairsjs/build-plugin
```

## Set up

Call `boot()` from the host shell before the host imports the app, before any `remoteEntry.js` loads, and before Zone.js loads:

```ts
if (__CROSSHAIRS_ENABLED__) {
	const { boot } = await import('@crosshairsjs/runtime');
	boot({ env: 'sit', manifests: [hostManifest, ...remoteManifests], sinkUrl: '/__crosshairs' });
}
```

In SIT and UAT, a tab opts in with `?crosshairs=1`.

## Reference

The [runtime reference](https://stephaniechuas.github.io/CrosshairsJS/reference/runtime) lists every boot option, collector method, and export, with examples.
