# @crosshairsjs/dev-middleware reference

For agents. Lists only the public API. Docs for people: https://stephaniechuas.github.io/CrosshairsJS/reference/dev-middleware

## Index

- [`crosshairsDevMiddleware(options)`](#crosshairsdevmiddlewareoptions): also the `default` export
- [Options](#options)
- [Routes](#routes)
- [Files written](#files-written)
- [Internal exports](#internal-exports): exported, not for use

## `crosshairsDevMiddleware(options)`

`crosshairsDevMiddleware(options?: MiddlewareOptions): (req, res, next?) => Promise<void>`

- Connect and Express middleware. Requests outside `<base>/` go to `next()`.
- Redacts every body again, migrates `schemaVersion 1` to 2, validates, then writes. One write at a time.
- Never throws to the server. Errors come back as HTTP status codes.

```js
import { crosshairsDevMiddleware } from '@crosshairsjs/dev-middleware';
app.use(crosshairsDevMiddleware({ dir: '.crosshairs' }));
```

## Options

| Option | Type | Default |
|---|---|---|
| `dir` | `string` | `<cwd>/.crosshairs` |
| `base` | `string` | `'/__crosshairs'` |
| `validate` | `boolean` | `true`. Against `schemas/latest.schema.json` and `schemas/incident.schema.json` |
| `maxBytes` | `number` | 5 MB |
| `allowOrigins` | `string[]` | none. Same origin only |
| `allowHeaders` | `string[]` | none. `content-type` is always allowed |
| `allowCredentials` | `boolean` | `false` |
| `serveArtifacts` | `boolean` | `false` |
| `retain` | `number` | `500` per-instance session files, at least 10 |
| `onWrite` | `(file: string) => void` | none. Called after each file is written |

## Routes

| Route | Success | Errors |
|---|---|---|
| `POST <base>/flush` | `200 { ok, files }`. An older `seq` for the same instance: `200 { ok, deduped: true }` | `400` invalid JSON, `403` origin not allowed, `413` over `maxBytes`, `422` schema validation failed |
| `POST <base>/incident` | `200 { ok, files }` | as `/flush` |
| `GET <base>/artifacts` | `index.json` | `404` unless `serveArtifacts` |
| `GET <base>/artifacts/<path>` | the stored file | `400` bad path, `404` not found or serving off |
| `OPTIONS <base>/*` | `204` for an allowed origin | `403` |

The middleware checks no auth. Put a gateway in front of it outside dev.

## Files written

Under `dir`:

| File | Written by | Kept |
|---|---|---|
| `sessions/<sessionId>/<instanceId>.json` | `/flush` | newest snapshot per page load. Oldest pruned past `retain` |
| `sessions/<sessionId>/<instanceId>.events.jsonl` | `/flush` | append-only trail. Pruned with its snapshot |
| `latest.json` | `/flush` | overwritten |
| `incidents/<incidentId>.json` | `/incident` | never pruned |
| `incident-latest.json` | `/incident` | overwritten |
| `index.json` | both | every session and incident |

## Internal exports

Used by the CLI and tests. Don't call them.

`ARTIFACT_PATH` `listSessionFiles` `readIndex` `scrubArtifact` `validateArtifact`
