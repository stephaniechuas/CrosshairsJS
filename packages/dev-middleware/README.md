# @crosshairsjs/dev-middleware

The CrosshairsJS sink for your dev server. It is Connect and Express middleware that receives flushes and incidents from the browser collector, redacts them again, and keeps the store that the CLI and the dashboard read. In SIT and UAT, the platform provides a sink that serves the same routes.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Setup

Install the middleware:

```sh
npm i -D @crosshairsjs/dev-middleware
```

Mount it in your dev server:

```js
import { crosshairsDevMiddleware } from '@crosshairsjs/dev-middleware';

app.use(crosshairsDevMiddleware({ dir: '.crosshairs' }));
```

It accepts `POST /__crosshairs/flush` and `POST /__crosshairs/incident`, which is where the collector sends in dev. On Rsbuild, the build plugin mounts it on `rsbuild dev` for you.

To collect from a shared SIT or UAT environment, follow [Collect from SIT and UAT](https://stephaniechuas.github.io/CrosshairsJS/guide/collect-from-sit-and-uat).

## Reference

[REFERENCE.md](REFERENCE.md) lists every option, route, and file in the store. It is written for agents and ships in the package, at `node_modules/@crosshairsjs/dev-middleware/REFERENCE.md`. The docs site has the [dev middleware reference](https://stephaniechuas.github.io/CrosshairsJS/reference/dev-middleware) for people, with examples.
