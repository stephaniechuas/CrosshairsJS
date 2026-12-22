# Finding artifacts

A finding artifact is the redacted record of one finding, for trackers and coding agents. `exportArtifacts()` on the collector and `npx crosshairs artifacts` return them. The schema is `schemas/artifact.schema.json`.

Coverage findings such as `unstamped-remote` are fleet metrics and have no artifact.

## Result

| Field | Type | Description |
|---|---|---|
| `schemaVersion` | string | `1.0.0`. |
| `artifacts` | object[] | The artifacts, ordered by `fingerprint`, then `artifactId`. |
| `matched` | integer | The number of artifacts that fit the filter. |
| `truncated` | boolean | `true` when `limit` cut the list. |

## Artifact

| Field | Type | Description |
|---|---|---|
| `schemaVersion` | string | `1.0.0`. |
| `fingerprint` | string | `sha256:` and 64 hex characters. See [fingerprint](#fingerprint). |
| `artifactId` | string | `sha256:` over every field except `governance` and `meta`. The same finding gets the same id whatever its approval state. |
| `incidentClass` | string | `unbounded-retention`, `shared-global-pollution`, `esm-singleton-bleed`, or `layout-interference`. |
| `confidence` | string | `exact`, `inherited`, `recovered`, or `unknown`. |
| `seam` | object | How the runtime saw the finding. |
| `owner` | object | The micro-frontend that owns the fix. |
| `governance` | object | The host's decision and the card. |
| `violatedContract` | object | The rule and the manifest field it concerns. |
| `sink` | object | The resource and the epochs. |
| `fixLocation` | object | Where to fix it. |
| `redaction` | object | The redaction policies applied. |
| `meta` | object | Session and run data. Never part of the fingerprint. |

### `seam`

| Field | Values | Description |
|---|---|---|
| `status` | `direct`, `vendor`, `unstamped`, `expired` | `direct` when the runtime saw the owner's own code. |
| `reason` | `third-party-vendor`, `uninstrumented-esm`, `epoch-expired`, `missing-manifest`, or `null` | The reason behind a `vendor`, `unstamped`, or `expired` status. `missing-manifest` comes with `direct`. |
| `vendorScript` | string or `null` | The vendor script, when `status` is `vendor`. |
| `dualInstance` | boolean | The owner stamped two `buildId` values on one page, or registered one singleton from two module copies. |
| `epochRace` | boolean | The finding came shortly after an overlapping mount or an unmatched unmount. |
| `hookTiming` | `pre-host`, `post-host` | `post-host` when Zone.js was already on the page at boot. |

### `owner`

| Field | Description |
|---|---|
| `mfeId` | The micro-frontend that owns the fix. For a `causal-chain` finding, it is the writer, not the micro-frontend that crashed. `__unknown__` when no micro-frontend owns it. |
| `team` | The owning team, or `null`. |
| `buildId` | The owner's build, or `null`. |
| `manifestVersion` | The owner's manifest `schemaVersion`, or `null`. |

### `governance`

| Field | Values | Description |
|---|---|---|
| `approvalState` | `host-default`, `approved-partial`, `pending-review`, `unmanifested` | See [check your remote's health and permissions](/guide/check-remote-health#see-which-globals-the-host-has-approved). |
| `hostDecision` | `approved`, `denied`, `revoked`, or `null` | The host's explicit decision, if any. |
| `card` | `red`, `yellow`, `info` | The card. |

### `violatedContract`

| Field | Description |
|---|---|
| `ruleId` | The rule in dotted form, such as `storage.clobber.cross-mfe` or `layout.style.var-collision`. |
| `manifestPath` | The manifest field that governs the rule, such as `multiWriter` or `approved.write`. |
| `summary` | One sentence that describes the finding. |
| `legacyRule` | The rule id from the [rule catalog](/reference/rules), such as `cross-mfe-clobber`. |

### `sink`

| Field | Description |
|---|---|
| `kind` | The API, such as `localStorage.setItem` or `EventTarget.addEventListener`. |
| `target` | The resource, normalized. |
| `mountEpoch` | The owner's mount epoch, or `null`. |
| `routeEpoch` | The route epoch, or `null`. |
| `rootKind` | `document`, `shadow-open`, or `shadow-closed`. |

### `fixLocation`

CrosshairsJS doesn't fetch source maps at runtime. The file, line, and function come from the stamps that the build plugin wrote.

| Field | Values | Description |
|---|---|---|
| `sourceMapStatus` | `resolved`, `partial-fleet`, `unavailable` | `resolved` when the stamp gives the file. `partial-fleet` when the owner is stamped but the location is missing. `unavailable` when the owner has no stamp. |
| `mapOrigin` | `local`, `remote-artifact`, `none` | `local` for the host's own code, `remote-artifact` for a remote, and `none` without a location. |
| `file` | string or `null` | The source file. |
| `line` | integer or `null` | The first line of the function. `null` unless `sourceMapStatus` is `resolved`. |
| `column` | `null` | Not recorded in 0.5.0. |
| `symbol` | string or `null` | The function name. |

### `redaction`

| Field | Value |
|---|---|
| `payloadPolicy` | `keys-and-types-only`. Artifacts never carry values. |
| `urlPolicy` | `parameterized-path-only`. |

### `meta`

| Field | Description |
|---|---|
| `sessionId` | The tab's session. |
| `tabId` | The same as `sessionId`, because each tab is one session. |
| `runId` | The `runId` correlation key, or `null`. |
| `scenarioId` | The `scenarioId` correlation key, or `null`. |
| `policyVersion` | The host's `hostPolicy.policyVersion`, or `null`. |
| `journeyId` | The journey. |
| `seq` | The sequence number of the event. |

Set `runId` and `scenarioId` with the `correlation` boot option or with `setCorrelation()`. See [tag sessions with a run and a scenario](/guide/collect-from-sit-and-uat#tag-sessions-with-a-run-and-a-scenario).

## Fingerprint

The artifact `fingerprint` is SHA-256 over the canonical JSON of these fields:

- The schema version, the incident class, and the rule id.
- The owner `mfeId`, the sink kind, and the normalized target.
- The source file and the function name.
- The line rounded down to a multiple of 10, only when `sourceMapStatus` is `resolved`.
- The confidence tier.

The fingerprint leaves out `meta`, the `buildId`, and the approval state. A retry, a new tab, a new build, or a host approval keeps the same fingerprint. When the location is not resolved, the line is left out, so a missing stamp doesn't change the fingerprint from run to run.

`crosshairs report` uses a shorter fingerprint, `fp-` and 12 hex characters. The [rules reference](/reference/rules#fingerprints) describes it.
