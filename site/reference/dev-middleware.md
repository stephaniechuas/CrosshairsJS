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
| `announce` | on, off when `NODE_ENV` is `production` | Prints the first lines of `crosshairs explain` in the dev server terminal when an incident arrives, after the response is sent. The same crash within 30 seconds prints one short line, and at most 5 lines print in a minute. Pass `false` for a platform sink, or a function `(text, result) => void` to send every line to your own logger. `result` is the explain result for a full block and `null` for a short line. Escape codes and line breaks in page text print as `?`. |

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

The middleware migrates a 0.2.0 artifact on receipt and stores it as `schemaVersion 2` with `migratedFrom: 1`.
