# Dev middleware

`@crosshairsjs/dev-middleware` receives flushes and incidents from the runtime, redacts them again, validates them, and writes the store that the CLI reads. It works with Connect and Express. Use it in your dev server. For SIT and UAT, it is a reference for the routes that a platform sink serves: it keeps the store as files in one folder and writes one payload at a time.

```js
import { crosshairsDevMiddleware } from '@crosshairsjs/dev-middleware';

app.use(crosshairsDevMiddleware({ dir: '.crosshairs' }));
```

## Options

| Option | Default | Description |
|---|---|---|
| `dir` | `<cwd>/.crosshairs` | The store folder. |
| `base` | `/__crosshairs` | The route prefix. |
| `validate` | `true` | Rejects a body that doesn't match the schemas after migration. The response is `422`. |
| `maxBytes` | 5 MB | Rejects a larger body. |
| `allowOrigins` | `[]` | Origins that may post from another origin. Same origin only by default. |
| `allowHeaders` | `[]` | Extra headers that a post from another origin may carry, such as `authorization`. `content-type` is always allowed. |
| `allowCredentials` | `false` | Allows cookies on a post from another origin, for a sink with `credentials: 'include'`. |
| `serveArtifacts` | `false` | Serves the store read-only for `crosshairs request` and the dashboard. Serving the store is egress, so a sink that `crosshairs request` reads from opts in. |
| `retain` | `500` | Session files kept per instance. The oldest are deleted first. |

## Routes

| Route | Description |
|---|---|
| `POST <base>/flush` | A snapshot from the runtime. |
| `POST <base>/incident` | A frozen first-error incident. |
| `GET <base>/artifacts` | The store index, when `serveArtifacts` is on. |
| `GET <base>/artifacts/<file>` | One file of the store, when `serveArtifacts` is on. |

The middleware doesn't check who calls these routes. Put it behind your gateway, and give reading the store its own permission there.

## Store layout

```text
.crosshairs/
	index.json
	latest.json
	incident-latest.json
	incidents/
		<incidentId>.json
	sessions/
		<sessionId>/
			<instanceId>.json
			<instanceId>.events.jsonl
```

| File | Content |
|---|---|
| `index.json` | Every session and incident with its journey, cards, degraded flag, and event counts. |
| `latest.json` | The newest snapshot. |
| `incident-latest.json` | The newest incident. |
| `incidents/<incidentId>.json` | Each incident. Incident ids include the session, so ids from different tabs never collide. |
| `sessions/<sessionId>/<instanceId>.json` | The newest snapshot of each page load. A flush with an older `seq` is ignored. |
| `sessions/<sessionId>/<instanceId>.events.jsonl` | The trail history of each page load, append-only. A gap between flushes is counted as `eventsLost` in the index. |

### Example: a real store

Three sandbox sessions produced this store. Two tabs ran the `checkout` journey, which crashed, and one ran `browse`.

<!-- live:store-layout -->
```text
.crosshairs/
  dashboard.html  (22016 bytes)
  incident-latest.json  (26380 bytes)
  incidents/
    inc-0045-1be9d91e.json  (26374 bytes)
    inc-0045-9f39686f.json  (26380 bytes)
  index.json  (2420 bytes)
  latest.json  (64497 bytes)
  sessions/
    s-1be9d91ee17f8119/
      i-ae0c04c25569b8d7.events.jsonl  (17150 bytes)
      i-ae0c04c25569b8d7.json  (55014 bytes)
    s-97b687f2fc3b3898/
      i-1deedb6089ba7a6d.events.jsonl  (22217 bytes)
      i-1deedb6089ba7a6d.json  (64497 bytes)
    s-9f39686fda56cabb/
      i-be2ed8d3d2d3bba8.events.jsonl  (17155 bytes)
      i-be2ed8d3d2d3bba8.json  (55023 bytes)
```
<!-- /live -->

The middleware redacts again before it writes anything. The CLI redacts once more before it prints.

The middleware migrates a 0.2.0 artifact on receipt and stores it as `schemaVersion 2` with `migratedFrom: 1`.

## Hosted SIT or UAT

In SIT and UAT, the platform provides the sink behind its own HTTPS gateway and auth. The sink serves the same routes as this middleware with `serveArtifacts: true`. Copy its store with `crosshairs request`, then query it offline:

```sh
export CROSSHAIRS_TOKEN=<token from your platform>
npx crosshairs request --from https://sink.example.internal/__crosshairs --dir ./.crosshairs
npx crosshairs report
```

For a sink on another origin, the gateway must let the `OPTIONS` preflight through without a token, and the sink must allow the token header with `allowHeaders`. The steps are in [collect from SIT and UAT](/guide/collect-from-sit-and-uat).
