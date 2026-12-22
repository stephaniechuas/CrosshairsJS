# Dev middleware

`@crosshairsjs/dev-middleware` receives flushes and incidents from the collector, redacts them again, validates them, and writes the store that the CLI reads. It works with Connect and Express. `npx crosshairs collector` runs the same middleware as a hosted sink.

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
| `serveArtifacts` | `false` | Serves the store read-only for `crosshairs request` and the dashboard. Serving the store is egress, so a sink that `crosshairs request` reads from opts in. |
| `retain` | `500` | Session files kept per instance. The oldest are deleted first. |

## Routes

| Route | Description |
|---|---|
| `POST <base>/flush` | A snapshot from the collector. |
| `POST <base>/incident` | A frozen first-error incident. |
| `GET <base>/artifacts` | The store, when `serveArtifacts` is on. |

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
