# Runtime

`@crosshairsjs/runtime` is the browser collector. The host calls `boot()` once. Every other micro-frontend reaches the collector through `window.__CROSSHAIRS__`.

## `boot(options)`

`boot()` returns the collector, or `null` when it doesn't start. It never throws. A second call returns the same collector and adds any new manifests. A second copy of the runtime on the page returns `null` and starts nothing.

| Option | Default | Description |
|---|---|---|
| `env` | `'dev'` | `'dev'`, `'sit'`, or `'uat'`. Sets activation, sinks, payload policy, and rule modes. |
| `enabled` | on in dev, per-tab opt-in in SIT and UAT | `false` never starts the collector. Change it later with `setEnabled()` on the returned collector. |
| `manifests` | `[]` | Manifests to register at boot. Manifests passed here can't be replaced at runtime. |
| `sinkUrl` | `'/__crosshairs'` in dev, none in SIT and UAT | Base URL of the default sink. In UAT, this sink stays blocked. |
| `sinks` | `[]` | Named sinks. See [sinks](#sinks). |
| `policy` | built-in rule catalog | `{ platformTeam, name, rules }`. See [rules](/reference/rules#change-a-rule). |
| `hostPolicy` | none | The host's allowlist and grants for window globals: `{ policyVersion, allow, grants }`. |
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

### Example: boot the host

The sandbox host boots the collector before it imports the app. This code is from `examples/mf-sandbox/host/src/bootstrap.ts`:

```ts
async function start() {
	if (__CROSSHAIRS_ENABLED__) {
		const { boot } = await import('@crosshairsjs/runtime');
		const remoteManifests = await Promise.all(
			[__SANDBOX_URLS__.remoteReact, __SANDBOX_URLS__.remoteAngular, __SANDBOX_URLS__.remoteWishlist, __SANDBOX_URLS__.remoteLegacy].map((u) =>
				fetch(`${u}/crosshairs.manifest.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null)),
		);
		boot({
			env: __CROSSHAIRS_ENV__ === 'dev' ? 'dev' : 'sit',
			manifests: [hostManifest, ...remoteManifests.filter(Boolean)],
			sinkUrl: '/__crosshairs',
			bridgeOrigins: [__SANDBOX_URLS__.frame],
			killSwitch: { url: '/crosshairs-flag.json' },
		});
	}
	const { mountApp } = await import('./App');
	mountApp(document.getElementById('root')!);
}
```

Call `boot()` before any `remoteEntry.js` loads and before Zone.js loads.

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

### Example: console output

This output is from a sandbox session in Chromium, opened with `?crosshairs-console=1`. The Cart remote overwrote `shared:prefs`, and Checkout crashed on it.

<!-- live:browser-console -->
```text
# Chromium console, session 1 opened with ?crosshairs-console=1
[startGroupCollapsed] [crosshairs] session start · s-1be9d91ee17f8119 · boot installed (pre-mount)
[warning] [crosshairs] YELLOW css-var-collision on css-var::--brand-color by remote-react (team-cart) · fp-15f2fef416a6
[warning] [crosshairs] YELLOW css-selector-bleed on css-rule::remote-angular::button by remote-angular (team-checkout) · fp-f6fcfb97153a
[warning] [crosshairs] YELLOW cross-mfe-clobber on storage::local::shared:prefs by remote-react (team-cart) · fp-e72c0f7bc229
[warning] [crosshairs] RED causal-chain on storage::local::shared:prefs by remote-react (team-cart), crashing remote-angular · fp-aecfe453115a
```
<!-- /live -->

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
| `logout({ maxWaitMs })` | Drains to the sinks, then starts a new `sessionId`. Call it before the app clears its auth state. |
| `setJourney(id)` | Changes the `journeyId` for later events. |
| `setCorrelation(map)` | Changes the correlation keys for later events. |
| `exportArtifacts(filter)` | The redacted per-finding artifacts. The filter takes `mfeId`, `fingerprint`, `sinceEpoch`, `routeEpoch`, and `limit`. |
| `registries()` | The registries: stamps, manifests, event sources, sinks, policy, adapters, redaction, bridge, budgets, and host policy. See [registries and extension points](/concepts/registries). |
| `registerAdapter(adapter)` | Adds or replaces a framework adapter. Returns `true` when accepted. See [extend CrosshairsJS](/guide/extend-crosshairs#write-a-framework-adapter). |

These methods are only on the collector that `boot()` returns to the host: `kill()`, `setEnabled()`, `setHostPolicy()`, and `reset()`.

### Example: `status()`

`window.__CROSSHAIRS__.status()` in a sandbox session returns the envelope, the cards, and the health state. These are the first 40 lines:

<!-- live:window-status.json head=40 -->
```json
{
  "envelope": {
    "sessionId": "s-97b687f2fc3b3898",
    "journeyId": "browse",
    "seq": 61,
    "instance": {
      "instanceId": "i-1deedb6089ba7a6d",
      "loadIndex": 1,
      "env": "sit",
      "runtimeVersion": "0.5.0",
      "origin": "http://localhost:4100",
      "path": "/",
      "startedAt": "2026-12-21T08:54:07.264Z",
      "userAgentClass": "chromium"
    }
  },
  "active": true,
  "bootStatus": "installed",
  "degraded": false,
  "degradedReasons": [],
  "cards": {
    "info": 1,
    "yellow": 6,
    "red": 0
  },
  "incident": null,
  "hookCoverage": {
    "BroadcastChannel.postMessage": "installed",
    "Cache.add": "installed",
    "Cache.addAll": "installed",
    "Cache.delete": "installed",
    "Cache.match": "installed",
    "Cache.put": "installed",
    "CacheStorage.delete": "installed",
    "CacheStorage.match": "installed",
    "CacheStorage.open": "installed",
    "CSSStyleDeclaration.getPropertyValue": "installed",
    "CSSStyleSheet.insertRule": "installed",
    "CSSStyleSheet.replaceSync": "installed",
    "Document.adoptedStyleSheets": "installed",
…
```
<!-- /live -->

## Other exports

| Export | Use |
|---|---|
| `crosshairsGate(snapshot, options)` | A CI gate on one micro-frontend's own findings. Options: `mfe`, `failOn`, `allowFingerprints`, `allowRules`, `tolerate`. Returns `{ ok, failures, findings }`. |
| `assertCrosshairsInvariants(snapshot, options)` | Throws when a snapshot breaks the invariants: schema version, envelope, fingerprints, health, and secrets. |
| `migrateArtifact(artifact)` | Reads a 0.2.0 artifact as `schemaVersion 2`. Refuses a newer version. |
| `crosshairsFederationPlugin(options)` | A Module Federation 2 runtime plugin for `runtimePlugins`. |
| `fingerprint()`, `PolicyRegistry`, `RULE_CATALOG` | The fingerprint function and the rule catalog. |
| `parseRepository(value, onError?)` | Reads a manifest's `repository` (a URL, `owner/repo`, `github:owner/repo`, or `{ url, directory }`) into `{ url, directory? }`. Removes credentials, queries, and fragments. Returns `undefined` for an empty or invalid value, and reports why to `onError`. |
| `repositoryWebUrl(repository)` | An http(s) link to browse a parsed repository, or `null`. Opens `directory` on GitHub, GitLab, Bitbucket Cloud, and Bitbucket Server, and the repository root on other hosts. |

### Example: read a manifest's repository

```ts
import { parseRepository, repositoryWebUrl } from '@crosshairsjs/runtime';

const repo = parseRepository({ url: 'git@github.com:acme/storefront.git', directory: 'apps/cart' }, (reason) => console.warn(reason));
// { url: 'git@github.com:acme/storefront.git', directory: 'apps/cart' }
repositoryWebUrl(repo);
// 'https://github.com/acme/storefront/tree/HEAD/apps/cart'

parseRepository('https://ci:token@git.acme.internal/scm/CART/web.git');
// { url: 'https://git.acme.internal/scm/CART/web.git' }
repositoryWebUrl({ url: 'https://git.acme.internal/scm/CART/web.git' });
// 'https://git.acme.internal/projects/CART/repos/web/browse'
```

### Example: check every Playwright test

The sandbox checks the invariants and the collector health after every test. A test that causes a health condition on purpose names it in a `crosshairs-tolerate` annotation. This code is from `examples/mf-sandbox/tests/support/crosshairs.ts`:

```ts
const tol = testInfo.annotations.filter((a) => a.type === 'crosshairs-tolerate').map((a) => a.description);
const tolerate = { droppedEvents: tol.includes('droppedEvents'), budgetExceeded: tol.includes('budgetExceeded'), degraded: tol.includes('degraded') || snap.health?.latest?.bootStatus.status === 'killed' };
const result = checkCrosshairsInvariants(snap, { secrets: CANARIES, incident: inc, tolerate });
expect(result.failures, 'assertCrosshairsInvariants').toEqual([]);
```

## Sessions and tabs

- `sessionId` belongs to one tab. The runtime keeps it in `sessionStorage` under `crosshairs:session`, so a reload of that tab keeps it.
- `instanceId` belongs to one page load.
- `seq` increases within an instance. `(sessionId, instanceId, seq)` orders and deduplicates any two records.
- Each tab is its own session. Two tabs that write the same `localStorage` key show as two sessions in the fleet views.
- Incident ids include the session, such as `inc-0045-9f39686f`, so ids in a shared store never collide.

## Seams

The runtime hooks these seams:

- Web Storage and Cache Storage.
- Window globals in `watchGlobals`, plus a checkpoint diff for other globals.
- CSS: custom properties, `insertRule`, `replaceSync`, `adoptedStyleSheets`, and open shadow roots.
- `CustomEvent` dispatch.
- Timers, microtasks, `requestAnimationFrame`, and `Promise.then`.
- `MessagePort`, `BroadcastChannel`, and `Worker` sends.
- History `pushState` and `replaceState`.
- Module Federation container `init` and `get`.

A seam group that throws 25 times is restored and reported as `tripped`.

## Limits

| Limit | Value |
|---|---|
| Trail buffer | 512 events, first in, first out |
| Last writers kept per resource | 5 |
| Value preview length | 120 characters |
| Faults before a seam group trips | 25 |
| Sink queue | 8 payloads, 3 retries |
