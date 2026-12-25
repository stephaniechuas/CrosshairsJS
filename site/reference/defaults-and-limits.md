# Defaults and limits

This page lists the defaults that version 0.5.0 chose where the specification is silent, and the limits that it knows about. Each snapshot and incident also lists its limits in `coverage.limitations`.

## Defaults where the specification is silent

| Area | Default |
|---|---|
| Sandbox toolchain | Every sandbox app builds with Rsbuild 1.7. The Angular remote compiles JIT, without the Angular CLI, so all four apps share one toolchain. The build plugin also ships an esbuild adapter for teams that use the Angular CLI. |
| MF1 remotes | An MF1 remote ships no build manifest, so it normalizes to `manifestKind: 'none'` and takes its policy from `crosshairs.manifest.json`. The `buildId` that the build plugin stamps still wins once the remote's code runs. An MF2 `buildVersion` of `UNKNOWN` is ignored. |
| Manifest format | `crosshairs.manifest.json` has `mfe`, `ownerTeam`, `approved.read` and `approved.write` resource patterns with `*`, `watchGlobals`, `css.scopePrefix`, and `multiWriter`. The [manifest reference](/reference/manifest) lists every field. |
| Unrelated errors | A Yellow write before an unrelated error produces a Red record with `causalityStatus: 'correlated'` and `enforceable: false`. Every page error after a Yellow write gets a Red record, and only confirmed causality becomes a Red ticket. |
| Budgets | Hook latency of 0.5 ms at the median and 3 ms at the 95th percentile, and 1 MB of collector memory. Change them with `boot({ budgets })`. |
| Playwright fixture | The gate fails a test by default (`gate: 'fail'`). Teardown waits up to 5 s per page for a flush and a read. An attachment over 1,000,000 bytes becomes a short note. Up to 10 snapshots handed over before a logout or an unload are kept per test. |
| Manifests | Up to 256 micro-frontends and 512 stored builds per page. At the build cap, a new build's manifest isn't stored and its micro-frontend's main manifest applies; a stored build is never pushed out to make room. |
| Lifecycle hooks | Up to 8 `onBeforeLogout` hooks and 8 `onMfeRegistered` hooks per collector. A hook that throws is ignored. A logout started from a hook doesn't run the hooks again. A chain of registrations started from `onMfeRegistered` hooks stops after 256 signals, with a manifest error. |
| Archived globals | An archived window global can be restored for 90 days, or the host policy's `archiveRetentionDays`. `doctor` warns from 15 days before the end and fails after it. Up to 100 entries in `globals.archived`. |
| Host grants | The runtime reads the first 2,000 grants in `hostPolicy`. `permissions approve` and `deny` refuse to write past that. An approval counts only when its `repoRef` ends in a full 40-character commit SHA. |
| Dormant grants | Shadow mode: a host grant for a global the manifest doesn't declare still counts, with an Info `dormant-grant` finding, until the host sets `requireDeclaration: true`. |
| Custom events | The depth limit is 5. A cycle, where the same event type is already on the dispatch stack, gets a card at any depth. |

## Without a sink

In dev, the dev middleware is the sink. In SIT and UAT, the platform provides one. Without a sink, CrosshairsJS runs in limited mode: the runtime holds only the latest 512 events of the current page, and loses everything when the tab closes.

| Part | Works without a sink | Needs a sink |
|---|---|---|
| Runtime | `snapshot()`, `exportArtifacts()`, `registries()`, `setCorrelation()`, and console warnings for rules in `warn` mode | `flush()`, which returns `false` with no sink, and the send at the end of the session |
| Playwright | `crosshairsGate` on a snapshot from the page | Nothing |
| CLI | `init`, `doctor` without its runtime check, `permissions`, and `diff` on two snapshot files that you saved | Every command that reads the store: `incident`, `explain`, `coverage`, `tail`, `impact`, `map`, `artifacts`, `status`, `report`, `compliance`, `incidents`, `journey`, `dashboard`, `manifest --check`, and `request` |

## Known limits

| Area | Limit |
|---|---|
| Window globals | Coverage is `partial`. The runtime intercepts the globals in `watchGlobals` when they are written. It finds any other new global by a diff at checkpoints, with `unknown` attribution. |
| Storage | The runtime doesn't see property-style access, such as `localStorage.key = value`. |
| Messages | The runtime records `MessageChannel`, `BroadcastChannel`, and `Worker` sends with attribution. The handlers on the receiving side don't inherit the sender's context. |
| Zone.js | With Zone.js on the page, `ZoneAwarePromise` reactions report `unknown` instead of an inherited owner. |
| Cache Storage | A read or write after an `await` inherits the context of the code that opened that cache, with the tier `inherited`. |
| CSS | The runtime sees CSS reads only through `getPropertyValue` on custom properties. A class collision compares property values on the exact same selector. |
| Shadow roots and stylesheets | The runtime counts closed shadow roots and cross-origin stylesheets. It doesn't read them. |
| Tabs | Each tab is its own session. Two tabs that write the same `localStorage` key show as two sessions in the fleet views, not as one trail. |
| End of session | `sendBeacon` at `pagehide` can't confirm delivery, so the end-of-session health report says `drainConfirmed: false`. |
| Finding status | `crosshairs report` never marks a finding fixed. A finding can be missing from a new build because no test ran that code, so the status lives in your tracker. |
| Frameworks | React and Angular have adapters. Vue and Svelte are detected and not instrumented. A DevTools panel, an overlay, and Vue, Svelte, and Lit adapters are out of scope for 0.5.0. |

The [decisions record for 0.5.0](https://github.com/stephaniechuas/CrosshairsJS/blob/main/docs/0.5.0-decisions.md) explains each choice.
