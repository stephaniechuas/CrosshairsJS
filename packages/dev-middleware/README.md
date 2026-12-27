# @crosshairsjs/dev-middleware

The CrosshairsJS dev sink. This Connect and Express middleware receives flushes and incidents from the runtime, redacts them again, validates them, and writes the store that the CLI reads. For SIT and UAT, it is a reference for the routes that a platform sink serves.

Part of [CrosshairsJS](https://github.com/stephaniechuas/CrosshairsJS). Version 0.5.1.

## Install

```sh
npm i -D @crosshairsjs/dev-middleware
```

## Set up

```js
import { crosshairsDevMiddleware } from '@crosshairsjs/dev-middleware';

app.use(crosshairsDevMiddleware({ dir: '.crosshairs' }));
```

## Reference

The [dev middleware reference](https://stephaniechuas.github.io/CrosshairsJS/reference/dev-middleware) lists every option, the routes, and the store layout, with examples.
