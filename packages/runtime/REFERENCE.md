# @crosshairsjs/runtime reference

For agents. Lists only the public API. Docs for people: https://stephaniechuas.github.io/CrosshairsJS/reference/runtime

## Index

- [`boot(options)`](#bootoptions)
- [Collector methods](#collector-methods): `snapshot` `incidentArtifact` `status` `health` `flush` `endSession` `logout` `onBeforeLogout` `onMfeRegistered` `setJourney` `setCorrelation` `exportArtifacts` `registries` `registerAdapter`
- [Host-only methods](#host-only-methods): `kill` `setEnabled` `setHostPolicy` `reset`
- [Functions](#functions): `getCrosshairs` `crosshairsCall` `crosshairsGate` `checkCrosshairsInvariants` `assertCrosshairsInvariants` `migrateArtifact` `crosshairsFederationPlugin` `fingerprint`
- [Values](#values): `RULE_CATALOG` `PolicyRegistry` `RUNTIME_VERSION`
- [Browser switches](#browser-switches)
- [Internal exports](#internal-exports): exported, not for use

## `boot(options)`

`boot(options?: BootOptions): Crosshairs | null`

- Call in the host, before the app import, before any remote loads, before Zone.js.
- Returns the collector, or `null` when it doesn't start (off, killed, a second runtime copy, or a failed install).
- Never throws. On failure: one `console.warn`, hooks restored, returns `null`.
- Second call: returns the same collector and adds new manifests.
- Side effects: patches browser APIs (see [Hooks](https://stephaniechuas.github.io/CrosshairsJS/reference/runtime#hooks)), sets `window.__CROSSHAIRS__`, writes `sessionStorage['crosshairs:session']`.

| Option | Type | Default |
|---|---|---|
| `env` | `'dev' \| 'sit' \| 'uat'` | `'dev'` |
| `enabled` | `boolean` | dev on, SIT and UAT per-tab opt-in |
| `activate` | `boolean` | none. Forces activation, for tests |
| `manifests` | `CrosshairsManifest[]` | `[]`. Host's own manifest only |
| `sinkUrl` | `string` | `'/__crosshairs'` in dev, none in SIT and UAT |
| `sinks` | `SinkConfig[]` | `[]`. `{ name, url, optIn, approvedBy, dataClass, timeoutMs, headers, credentials }` |
| `autoFlush` | `boolean` | `true`. Send the first error at once |
| `flush` | `{ watermark, onRouteChange, onHidden }` | `384`, `true`, `true` |
| `policy` | `{ platformTeam, name, rules }` | built-in rule catalog |
| `hostPolicy` | `{ policyVersion, allow, grants, requireDeclaration, archiveRetentionDays }` | none |
| `redaction` | `{ sensitiveTokens, sensitivePairs, benignKeys, name }` | built-in tokens |
| `payloadPolicy` | `'previews' \| 'keys-and-types-only'` | `'previews'` in dev, `'keys-and-types-only'` in SIT and UAT |
| `thresholds` | `{ droppedEvents, sinkFailures, attributionUnknownPct }` | `0`, `0`, `60` |
| `budgets` | hook p50 and p95 ms, memory bytes | `0.5`, `3`, `1000000` |
| `console` | `boolean` | dev on, SIT and UAT off |
| `killSwitch` | `{ disabled, url, timeoutMs, pollMs }` | off |
| `journeyId` | `string` | `window.__CROSSHAIRS_JOURNEY__`, then `?crosshairs-journey=`, then `auto-<id>` |
| `correlation` | `Record<string, string>` | none. First 8 entries |
| `bridgeOrigins` | `string[]` | `[]` |
| `teardownGraceMs` | `number` | `250` |
| `coalesce` | `{ perSecond }` | `32`. `0` turns folding off |
| `maxEventDepth` | `number` | `5` |
| `maxStackDepth` | `number` | `256` |
| `preBootQueueLimit` | `number` | `256` |
| `ignoreGlobals` | `string[]` | `[]` |
| `autodetect` | `boolean` | `true` |

```ts
import { boot } from '@crosshairsjs/runtime';
boot({ env: 'dev', manifests: [hostManifest as CrosshairsManifest] });
```

## Collector methods

On `window.__CROSSHAIRS__` and on the collector `boot()` returns. None throws into page code. In another bundle, reach them with `getCrosshairs()`.

| Method | Returns | Side effects |
|---|---|---|
| `snapshot()` | `Snapshot`, `schemaVersion 2` | none |
| `incidentArtifact()` | `Incident \| null` | none |
| `status()` | `{ envelope, active, bootStatus, degraded, degradedReasons, cards, incident, hookCoverage, droppedEvents, sinks, compliance }` | none |
| `health()` | `HealthReport` | none |
| `flush(reason = 'manual')` | `Promise<boolean>`: `true` when every enabled sink took it within 5 s | POSTs `<sink>/flush`, and `<sink>/incident` when `reason` is `'manual'` and an incident exists |
| `endSession(reason = 'explicit')` | `HealthReport \| null` | final drain with `sendBeacon`, or `fetch` with `keepalive` for a sink with headers |
| `logout({ maxWaitMs })` | `Promise<{ drained, previousSessionId, sessionId }>` | drains, runs `onBeforeLogout` hooks, clears the trail and incident, writes a new `sessionId` |
| `onBeforeLogout(fn)` | `boolean`. `false` for a non-function or a ninth hook | queued before boot through `crosshairsCall` |
| `onMfeRegistered(fn)` | `boolean`. `false` for a non-function or a ninth hook | replays registrations already in force to `fn` |
| `setJourney(id)` | `boolean` | later events carry `id` |
| `setCorrelation(map)` | `void` | merges into the envelope's keys |
| `exportArtifacts(filter)` | `{ schemaVersion, artifacts, matched, truncated }` | none. `filter`: `mfeId`, `fingerprint`, `sinceEpoch`, `routeEpoch`, `limit` (default 50, max 512) |
| `registries()` | registry summary | none |
| `registerAdapter(adapter)` | `boolean` | adds or replaces a framework adapter |

```ts
const ok = await window.__CROSSHAIRS__.flush();
```

## Host-only methods

Only on the object `boot()` returns.

| Method | Returns | Side effects |
|---|---|---|
| `kill(reason?)` | `void` | restores every hook, stops recording for this page load |
| `setEnabled(on)` | `boolean` | starts or stops the collector |
| `setHostPolicy(policy)` | `void` | replaces the host policy |
| `reset()` | `void` | restores pristine prototypes. For tests |

## Functions

| Function | Returns | Throws |
|---|---|---|
| `getCrosshairs()` | `Crosshairs \| null` | never |
| `crosshairsCall(method, ...args)` | `void`. Calls now, or queues `setJourney`, `setCorrelation`, `onBeforeLogout`, `onMfeRegistered` until boot (up to 256 calls) | never |
| `crosshairsGate(snapshot, { mfe, failOn, allowFingerprints, allowRules, tolerate, ignore, now })` | `{ ok, failures, findings, ignored }`. `failOn` default `['yellow', 'red']` | an invalid `ignore` file |
| `checkCrosshairsInvariants(snapshot, { secrets, incident, tolerate, maxEventDepth })` | `{ ok, failures }` | never |
| `assertCrosshairsInvariants(snapshot, options)` | `void` | `Error` listing every failure |
| `migrateArtifact(input)` | `{ artifact, from, to, kind, notes }`. A newer version is returned unchanged with a note | never |
| `crosshairsFederationPlugin({ mfeNames, manifestPaths })` | a Module Federation 2 runtime plugin. Also the default export of `@crosshairsjs/runtime/federation-plugin` | never |
| `fingerprint({ rule, resource, writer, subKey })` | `fp-` plus 12 hex characters | never |

```ts
const r = crosshairsGate(window.__CROSSHAIRS__.snapshot(), { mfe: 'remote-search' });
if (!r.ok) throw new Error(r.failures.join('\n'));
```

## Values

| Name | Value |
|---|---|
| `RULE_CATALOG` | the built-in rules, with default mode per environment |
| `PolicyRegistry` | class that resolves a rule's mode from a policy |
| `RUNTIME_VERSION` | `'0.5.0'` |

## Browser switches

| Switch | Effect |
|---|---|
| `?crosshairs=1` | turns the collector on for this page load in SIT and UAT |
| `localStorage.crosshairs = '1'` | turns it on for every tab of the origin |
| `?crosshairs-journey=<id>` | sets `journeyId` |
| `?crosshairs-console=1` | turns on console output |
| `?crosshairs-previews=1` | keeps value previews in a SIT tab. UAT ignores it |
| `window.__CROSSHAIRS_KILL__` or `localStorage['crosshairs:kill'] = '1'` | stops the collector before boot |

## Internal exports

Exported for other CrosshairsJS packages and tests. Don't call them. They can change in any release.

`ACCEPTED_BRIDGE_WIRE_VERSIONS` `ACCEPTED_STAMP_VERSIONS` `ARTIFACT_ENVELOPE_VERSION` `ARTIFACT_SCHEMA_VERSION` `BRIDGE_PROTOCOL` `BRIDGE_WIRE_VERSION` `CLI_SCHEMA_VERSION` `Crosshairs` `DEFAULT_PREBOOT_QUEUE_LIMIT` `DEFAULT_TEARDOWN_GRACE_MS` `DEFAULT_THRESHOLDS` `EXPORT_LIMIT_DEFAULT` `EXPORT_LIMIT_MAX` `FLEET_SCOPE` `FN_META` `HEALTH_SCHEMA_VERSION` `HOST_KEY` `HostPolicyRegistry` `IGNORE_FILE` `IGNORE_LEVELS` `IGNORE_SCHEMA_URL` `INCIDENT_CLASS_NUMBER` `INSTALLED` `IgnoreFileError` `KEEPALIVE_BUDGET` `LINE_BUCKET` `MANIFEST_SCHEMA_MAJOR` `MAX_PLUGIN_HOOKS` `MAX_PREVIEW` `NON_INCIDENT_RULES` `QUEUE_CAPACITY` `REDACTED` `REGISTRY_VERSION` `STAMP_FORMAT_VERSION` `TOMBSTONE_RETENTION_MS` `TRAIL_CAPACITY` `Transport` `boundedStringify` `buildArtifact` `canonicalJson` `changedSubKeys` `classifyManifest` `cleanSinkHeaders` `compareVersions` `configureRedaction` `createBridgeClient` `detectArtifactVersion` `evaluateDegradation` `expiresAt` `exportArtifacts` `fetchAndNormalize` `findLeaks` `fingerprintV1` `id` `ignoreState` `incidentFingerprint` `isDate` `isSensitiveKey` `killSwitchEngaged` `levelRank` `manifestRequests` `matchResource` `normalizeFile` `normalizeRemote` `normalizeTarget` `normalizeUrl` `parseIgnore` `parseRepository` `previewValue` `redactArtifact` `redactionCounters` `redactionPolicySummary` `repositoryWebUrl` `resetRedactionCounters` `ruleContract` `sanitize` `scrubString` `serializeArtifact` `sha1Hex` `sha1_8` `sha256Hex` `shapePreview` `sitOptIn` `sortKeys` `stripSelectorValues` `stripValues` `tokenize` `validateManifest` `withBoundary`
