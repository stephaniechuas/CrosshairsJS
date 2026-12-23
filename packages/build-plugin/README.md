# @crosshairsjs/build-plugin

The CrosshairsJS build plugin, built on unplugin. At compile time, it stamps each function with its owner and wraps the callbacks that code schedules, so attribution survives timers, promises, and event handlers. When `ENABLE_CROSSHAIRS` is not `true`, it compiles to nothing.

Part of [CrosshairsJS](https://github.com/stephaniechuas/CrosshairsJS). Version 0.5.1.

## Install

```sh
npm i -D @crosshairsjs/build-plugin @crosshairsjs/runtime @crosshairsjs/cli
```

## Set up

Add the plugin to the micro-frontend's build config. For Rsbuild:

```ts
// rsbuild.config.ts
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';

export default defineConfig({
	plugins: [pluginCrosshairs({ mfe: 'remote-cart', ownerTeam: 'team-cart', buildId: process.env.BUILD_ID ?? 'local', env: 'sit' })],
});
```

For webpack, Rspack, or esbuild, use `crosshairsWebpack`, `crosshairsRspack`, or `crosshairsEsbuild` from `@crosshairsjs/build-plugin` with the same options.

Build with `ENABLE_CROSSHAIRS=true` for dev and SIT. The first enabled `npm start` or build writes a starter `crosshairs.manifest.json` if the micro-frontend has none.

## Reference

The [build plugin reference](https://stephaniechuas.github.io/CrosshairsJS/reference/build-plugin) lists every option, the starter manifest, and the stamp states, with examples.
