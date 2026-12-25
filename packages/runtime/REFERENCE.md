<!-- Generated from site/reference/runtime.md by scripts/package-references.mjs. Edit that page, then run the script. -->

# Runtime

Reference for `@crosshairsjs/runtime` 0.5.0. The same page is on the [docs site](https://stephaniechuas.github.io/CrosshairsJS/reference/runtime).

`@crosshairsjs/runtime` is the browser collector. The host calls `boot()` once. Every other micro-frontend reaches the collector through `window.__CROSSHAIRS__`.

## `boot(options)`

`boot()` returns the collector, or `null` when it doesn't start. It never throws. A second call returns the same collector and adds any new manifests. A second copy of the runtime on the page returns `null` and starts nothing.

| Option | Default | Description |
|---|---|---|
| `env` | `'dev'` | `'dev'`, `'sit'`, or `'uat'`. Sets activation, sinks, payload policy, and rule modes. |
| `enabled` | on in dev, per-tab opt-in in SIT and UAT | `false` never starts the collector. Change it later with `setEnabled()` on the returned collector. |
| `manifests` | `[]` | The host's own manifest, which can't be replaced at runtime. Each remote built with the build plugin registers its own manifest when it runs. A remote's manifest passed here is still accepted, with a console warning, and the remote's own copy replaces it when the remote runs. |
| `sinkUrl` | `'/__crosshairs'` in dev, none in SIT and UAT | Base URL of the default sink. In UAT, this sink stays blocked. |
| `sinks` | `[]` | Named sinks. See [sinks](#sinks). |
| `policy` | built-in rule catalog | `{ platformTeam, name, rules }`. See [rules](https://stephaniechuas.github.io/CrosshairsJS/reference/rules#change-a-rule). |
| `hostPolicy` | none | The host's allowlist and grants for window globals: `{ policyVersion, allow, grants, requireDeclaration, archiveRetentionDays }`. Each grant is `{ mfe, resource, access, state, repoRef, ticketRef }`. The runtime ignores `ticketRef`. Keep the policy in a JSON file that the host imports, so that `crosshairs permissions approve` and `deny` can write grants to it. A grant counts only while the remote's manifest declares the global. With `requireDeclaration` off, the default, a grant for an undeclared global still counts and the access gets an Info `dormant-grant` finding. Set it to `true` to stop counting such a grant. The runtime ignores `archiveRetentionDays`. The CLI reads it with `--host-policy` (default 90 days). |
| `redaction` | built-in tokens | `{ sensitiveTokens, sensitivePairs, benignKeys, name }`. It can only add. A benign key can't unblock a built-in token. |
| `payloadPolicy` | `'previews'` in dev, `'keys-and-types-only'` in SIT and UAT | How values enter the buffer. Overrides the per-tab opt-in. |
| `thresholds` | `droppedEvents 0`, `sinkFailures 0`, `attributionUnknownPct 60` | When the health report marks the evidence as degraded. |
| `budgets` | hook median 0.5 ms, 95th percentile 3 ms, memory 1 MB | The overhead budgets in the health report. |
| `flush` | `watermark 384`, `onRouteChange true`, `onHidden true` | When the collector exports. A crash always exports. |
| `autoFlush` | `true` | Send the first error to the sinks as soon as it is frozen. |
| `killSwitch` | off | `{ disabled, url, timeoutMs, pollMs }`. See [kill switch](#kill-switch). |
| `console` | on in dev, off in SIT and UAT | Session health and one warning per new fingerprint, under the `[crosshairs]` prefix. |
| `journeyId` | `window.__CROSSHAIRS_JOURNEY__`, then `?crosshairs-journey=`, then `auto-<sessionId>` | Groups the sessions of one user journey. |
| `correlation` | none | Up to 8 string keys copied into every envelope, such as a test run id. Sensitive keys are dropped. |
| `bridgeOrigins` | `[]` | Origins of frames that may send `crosshairs:v1` bridge messages. |
| `teardownGraceMs` | `250` | Time after an unmount before late callbacks count as zombie writes. A manifest's `lifecycle.teardownGraceMs` wins. |
| `coalesce` | `{ perSecond: 32 }` | Identical events beyond this rate in one second are folded. `0` turns folding off. |
| `maxEventDepth` | `5` | The deepest `CustomEvent` chain before `event-depth-exceeded`. |
| `maxStackDepth` | `256` | The cap on the attribution stack. |
| `preBootQueueLimit` | `256` | The number of calls kept from the pre-boot queue. The overflow is counted. |
| `ignoreGlobals` | `[]` | Extra window globals that the checkpoint diff skips. |
| `autodetect` | `true` | Detect React, Angular, Zone.js, Vue, Svelte, the Module Federation runtime, and analytics and APM scripts. Detection only reads. |
| `activate` | none | Forces activation. For tests. |

## Turn it on in a tab

In SIT and UAT, a tab opts in with any of these:

- The URL parameter `?crosshairs=1`.
- `localStorage.crosshairs = '1'`.
- The Playwright init flag that the sandbox tests set.

| URL parameter | Effect |
|---|---|
| `?crosshairs-journey=<id>` | Sets the `journeyId`. |
| `?crosshairs-console=1` | Turns on the console output. |
| `?crosshairs-previews=1` | Keeps value previews in a SIT tab. UAT ignores it. |

## Sinks

Each sink is `{ name, url, optIn, approvedBy, dataClass, timeoutMs, headers, credentials }`. The collector posts to `<url>/flush` and `<url>/incident`. `headers` is an object, or a function that returns one, for the token that an auth gateway checks. `credentials` is the fetch credentials mode.

| Sink | State without approval |
|---|---|
| Same origin, in dev or SIT | `enabled` |
| Another origin | `blocked-egress` until `optIn: true` and `approvedBy` are set |
| Any sink in UAT | `blocked-egress` until `optIn: true` and `approvedBy` are set |

`dataClass: 'metadata'` strips values before the collector sends. A failed send is retried 3 times with backoff. A `401`, a `403` or a redirect is retried only when `headers` returns a different token. Sends never follow a redirect. The queue holds 8 payloads.

## Kill switch

Each of these stops the collector:

- `killSwitch: { disabled: true }` in the boot options.
- `window.__CROSSHAIRS_KILL__` set before boot.
- `localStorage['crosshairs:kill'] = '1'`.
- `killSwitch.url`, read once after boot and again every `pollMs` if set, with a 30-second minimum. Only the body `{ "disabled": true }` engages it.
- `kill()` on the collector that `boot()` returned.

A kill restores every hook and stops recording for the rest of the page load.

## Collector methods

These methods are on `window.__CROSSHAIRS__` and on the collector that `boot()` returns. They never throw into page code.

| Method | Returns |
|---|---|
| `snapshot()` | The full artifact, `schemaVersion 2`: envelope, trail, last writers, violations, health, registries, and coverage. |
| `incidentArtifact()` | The frozen first-error incident, or `null`. |
| `status()` | A short summary: envelope, cards, incident, health state, and hook coverage. |
| `health()` | The health report: boot status, hook state per seam, drops, queue, sink failures, redaction counts, unknown attribution by cause, memory, and latency. |
| `flush(reason)` | Sends to every enabled sink. Resolves `true` when at least one sink confirmed. |
| `endSession(reason)` | Takes the final health and drains with `sendBeacon`, or with `fetch` and `keepalive` for a sink with headers. The collector calls it on `pagehide`. |
| `logout({ maxWaitMs })` | Drains to the sinks, then starts a new `sessionId`. Call it before the app clears its auth state. Returns `{ drained, previousSessionId, sessionId }`; `drained` is `true` only when every enabled sink took the batch before the wait ran out, and `false` when a sink refused it, a full queue dropped it, the collector was killed, the wait ran out, or no sink is set. |
| `onBeforeLogout(fn)` | Runs `fn` inside `logout()`, after the drain and right before the session ends, so a plugin can read the session one last time. Core still ends the session after. Returns `false` for a non-function or a ninth hook. |
| `onMfeRegistered(fn)` | Calls `fn({ mfe, ownerTeam, buildId, role, canary })` each time a manifest takes effect. A repeat or a rejected manifest calls nothing. Registrations already in force are replayed to `fn` when you add it. Returns `false` for a non-function or a ninth hook. The argument type is `MfeRegistration`. |
| `setJourney(id)` | Changes the `journeyId` for later events. |
| `setCorrelation(map)` | Changes the correlation keys for later events. |
| `exportArtifacts(filter)` | The redacted per-finding artifacts. The filter takes `mfeId`, `fingerprint`, `sinceEpoch`, `routeEpoch`, and `limit`. |
| `registries()` | The registries: stamps, manifests, event sources, sinks, policy, adapters, redaction, bridge, budgets, and host policy. See [registries and extension points](https://stephaniechuas.github.io/CrosshairsJS/concepts/registries). |
| `registerAdapter(adapter)` | Adds or replaces a framework adapter. Returns `true` when accepted. See [extend CrosshairsJS](https://stephaniechuas.github.io/CrosshairsJS/guide/extend-crosshairs#write-a-framework-adapter). |

Both lifecycle hooks can be queued before boot with `crosshairsCall`. A hook that throws is ignored and listed in `instrumentationErrors`, the time a hook takes isn't counted against the collector's latency budget, and a killed collector calls no hook. [Registries and extension points](https://stephaniechuas.github.io/CrosshairsJS/concepts/registries#lifecycle-hooks-for-plugins) explains why each hook is in core.

These methods are only on the collector that `boot()` returns to the host: `kill()`, `setEnabled()`, `setHostPolicy()`, and `reset()`.

## Other exports

| Export | Use |
|---|---|
| `crosshairsGate(snapshot, options)` | A CI gate on one micro-frontend's own findings. Options: `mfe`, `failOn`, `allowFingerprints`, `allowRules`, `tolerate`, and `ignore`, the parsed JSON of a `crosshairs.ignore.json` (its scope must be `mfe`, or `fleet` when there is no `mfe`; an invalid file throws). Returns `{ ok, failures, findings, ignored }`, where `ignored` lists the findings an ignore entry allowed. |
| `assertCrosshairsInvariants(snapshot, options)` | Throws when a snapshot breaks the invariants: schema version, envelope, fingerprints, health, and secrets. |
| `checkCrosshairsInvariants(snapshot, options)` | The same checks without throwing. Returns `{ ok, failures }`. Options: `secrets`, the raw values that a test planted, which must not appear in the artifacts. `incident`, the incident the test expects. `tolerate`, the health conditions that the test causes on purpose: `droppedEvents`, `budgetExceeded`, and `degraded`. |
| `getCrosshairs()` | The collector on the page, or `null`. A bundle with its own copy of the runtime gets the page-facing methods. |
| `migrateArtifact(artifact)` | Reads a 0.2.0 artifact as `schemaVersion 2`. Refuses a newer version. |
| `crosshairsFederationPlugin(options)` | A Module Federation 2 runtime plugin for `runtimePlugins`. It records each remote under the MFE id its bundle declared (the build plugin sends it with the remote's federation name), so a host needs no `mfeNames` map when it registers remotes under their federation names. Options: `mfeNames`, `manifestPaths`. `@crosshairsjs/runtime/federation-plugin` is the same plugin as a default export, for adding by path. |
| `fingerprint()`, `PolicyRegistry`, `RULE_CATALOG` | The fingerprint function and the rule catalog. |

## Sessions and tabs

| Id | Scope |
|---|---|
| `sessionId` | One tab. It is kept in `sessionStorage` under `crosshairs:session`, so a reload of the tab keeps it. `logout()` starts a new one. |
| `instanceId` | One page load. |
| `seq` | Counts up within one instance. `(sessionId, instanceId, seq)` orders and dedupes any two records. |

Each tab is its own session. Two tabs that write the same `localStorage` key show as two sessions in `report` and the dashboard, not as one trail. An incident id carries part of its `sessionId`, for example `inc-0045-9f39686f`, so ids from different sessions never collide in a shared store.

## Hooks

The collector hooks these browser APIs:

- Web Storage and Cache Storage.
- Declared window globals, plus a checkpoint diff that finds undeclared ones.
- CSS: custom properties, `insertRule`, `replaceSync`, `adoptedStyleSheets`, and open shadow roots.
- `CustomEvent` dispatch.
- Timers, microtasks, `requestAnimationFrame`, and `Promise.then`.
- `postMessage` on `MessagePort`, `BroadcastChannel`, and `Worker`.
- `history.pushState` and `history.replaceState`.
- Module Federation container `init` and `get`.

When a group of hooks throws 25 times, the collector restores the group and reports it as `tripped`.

## Limits

| Limit | Value |
|---|---|
| Trail buffer | 512 events, first in, first out |
| Last writers kept per resource | 5 |
| Value preview length | 120 characters |
| Faults before a seam group trips | 25 |
| Sink queue | 8 payloads, 3 retries |
