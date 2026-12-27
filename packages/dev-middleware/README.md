# @crosshairsjs/dev-middleware

The CrosshairsJS persistence sink: Connect/Express-compatible middleware that receives flushes and incidents from the browser collector, re-redacts them, validates them against the schemas and keeps one deterministic store that the CLI and dashboard read. Use it in your dev server. For SIT and UAT it is a reference for the routes a platform sink serves: it keeps the store as files in one folder and writes one payload at a time, so it does not spread across servers.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Use

```sh
npm i -D @crosshairsjs/dev-middleware
```

From the sandbox server (`examples/mf-sandbox/server.mjs`):

```js
import { crosshairsDevMiddleware } from '@crosshairsjs/dev-middleware';
const middleware = crosshairsDevMiddleware({ dir: resolve(here, process.env.CROSSHAIRS_DIR ?? '.crosshairs') });
```

| Option | Default | What it does |
|---|---|---|
| `dir` | `<cwd>/.crosshairs` | Where the store lives. |
| `base` | `/__crosshairs` | Routes: `POST <base>/flush`, `POST <base>/incident`, and `GET <base>/artifacts` when served. |
| `validate` | on | Rejects bodies that don't match `schemas/latest.schema.json` or `schemas/incident.schema.json` after migration. |
| `maxBytes` | 5 MB | Rejects larger bodies. |
| `allowOrigins` | none | Origins allowed to POST cross-origin (CORS). Same-origin only by default. |
| `allowHeaders` | none | Extra headers a cross-origin POST may carry, such as `authorization`. `content-type` is always allowed. |
| `allowCredentials` | false | Sends `access-control-allow-credentials: true`, for a sink with `credentials: 'include'`. |
| `serveArtifacts` | off | Serves the store read-only for `crosshairs request` and the dashboard. Serving artifacts is egress, so a sink that `crosshairs request` reads from opts in. |
| `retain` | 500 | Per-instance session files kept; the oldest are pruned. |
| `announce` | on, off when `NODE_ENV` is `production` | Prints the first lines of `crosshairs explain` in the dev server terminal when an incident arrives. Pass `false` for a platform sink, or a function to use your own logger. |

## What it stores

Three real sessions in the sandbox (two tabs on the checkout journey that crashed, one browse session) produced this store:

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

- `latest.json` and `incident-latest.json` keep 0.2.0 tools working.
- `sessions/<sessionId>/<instanceId>.json` is the newest snapshot of each page load. A retried or overlapping flush with an older `seq` is ignored, so retries never move a session backwards.
- `<instanceId>.events.jsonl` is append-only trail history. The browser ring holds 512 events. The runtime exports at a watermark before they are evicted, and any gap between flushes is counted in the index as `eventsLost` instead of being hidden.
- `index.json` lists every session and incident with journey, cards, degraded flag and event counts. `crosshairs report`, `compliance`, `journey` and the dashboard read it.
- A 0.2.0 (`schemaVersion 1`) artifact is migrated on receipt and stored as `schemaVersion 2` with `migratedFrom: 1`.

Redaction runs again here (the `middleware` boundary) before anything is written, and the CLI redacts once more before printing.

## Hosted SIT or UAT

In SIT and UAT, the platform provides the sink, behind its own HTTPS gateway and auth. The sink serves the same routes as this middleware with `serveArtifacts: true`, so that `crosshairs request` can copy the store:

```sh
export CROSSHAIRS_TOKEN=<token from your platform>
npx crosshairs request --from https://sink.example.internal/__crosshairs --dir ./.crosshairs
npx crosshairs report
```

The browser sends to the sink only when the sink has `optIn: true` and `approvedBy`. UAT and external sinks start `blocked-egress`. Give the sink `headers` when the gateway needs a token.

The middleware doesn't check who calls `GET <base>/artifacts`. Give reading the store its own permission at the gateway, so the token in a tester's browser can send but not read. For a sink on another origin, the gateway must let the token-less `OPTIONS` preflight through, and the sink must allow the token header with `allowHeaders`.
