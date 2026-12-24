# @crosshairsjs/runtime

The browser collector for CrosshairsJS: pre-mount boot, seam hooks, governance cards, causality, the identity envelope, the collector health report, flush lifecycle, registries and the kill switch. Dev, SIT and (with an approved sink) UAT builds only; compiled out when `ENABLE_CROSSHAIRS` is not `true`.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Install and boot

```sh
npm i -D @crosshairsjs/runtime @crosshairsjs/build-plugin
```

Call `boot()` from the host shell before it imports the app, before any `remoteEntry.js` loads and before Zone.js. This is the sandbox host's real bootstrap (`examples/mf-sandbox/host/src/bootstrap.ts`):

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

`dev` is always on. `sit` and `uat` are opt-in per tab: `?crosshairs=1`, `localStorage.crosshairs = '1'`, or Playwright's init flag. `boot()` is idempotent and never throws: if construction or hook install fails, it logs one `console.warn`, restores what it touched and returns `null`.

Only `dev` has a default sink. In SIT, pass `sinkUrl` or `sinks`. In UAT, pass `sinks` with `optIn: true` and `approvedBy`.

With Module Federation 2, add a file that default-exports `crosshairsFederationPlugin({ mfeNames })` to `runtimePlugins`. Map each federation name that differs from the `mfe` in the remote's manifest.

On logout, await the collector's `logout()` before the app clears its auth state. The last batch then reaches the sink with the token, and the next user starts a new session:

```ts
if (__CROSSHAIRS_ENABLED__) await (window as any).__CROSSHAIRS__?.logout?.();
clearAuthState(); // your app's own logout
```

All the setup steps are in [Add CrosshairsJS to your app](https://stephaniechuas.github.io/CrosshairsJS/guide/add-to-your-app).

## Boot options added in 0.5.0

| Option | Default | What it does |
|---|---|---|
| `journeyId` | else `window.__CROSSHAIRS_JOURNEY__`, else `?crosshairs-journey=`, else `auto-<sessionId>` | Groups sessions that test the same user journey. Changeable later with `setJourney()`. |
| `correlation` | none | Up to 8 string keys (for example a test run id or ticket) copied into every envelope. Sensitive keys are dropped. |
| `sinks` | dev: same-origin `/__crosshairs` | Named sinks. An external or UAT sink stays `blocked-egress` until it has `optIn: true` and `approvedBy`. `dataClass: 'metadata'` strips values before sending. |
| `policy` | built-in rule catalog | Per-rule mode per environment: `observe`, `warn` or `report` (there is no enforce mode). Unknown rules and modes are ignored. |
| `redaction` | built-in tokens | Adds sensitive tokens, pairs and benign keys. It can only add: built-in tokens such as `password` can't be allowlisted. |
| `thresholds` | `droppedEvents 0`, `sinkFailures 0`, `attributionUnknownPct 60` | When the evidence is reported as degraded. `sinkFailures` counts payloads that were never delivered (a send that succeeds on retry doesn't count). Unknown attribution only counts after 20 governance events. A failed boot, the kill switch and a seam lost mid-session also mark it degraded. |
| `flush` | watermark 150, route change and hidden on | When the collector exports: ring watermark, SPA route change, `visibilitychange`/`pagehide`. A crash always flushes. |
| `killSwitch` | off | `{ disabled: true }`, `window.__CROSSHAIRS_KILL__`, `localStorage['crosshairs:kill'] = '1'`, or `{ url }` polled once; only a literal `{ "disabled": true }` engages it. |
| `console` | on in dev; in SIT with `?crosshairs-console=1` | Session start and end health under the `[crosshairs]` prefix; `console.warn` when degraded and once per new fingerprint. |
| `maxStackDepth` | 256 | Caps the attribution stack so deep recursion can't grow memory. |
| `ignoreGlobals` | none | Extra window globals the checkpoint diff skips (Module Federation containers and framework globals are skipped already). |
| `autodetect` | on | Passive detection of React, Angular, Zone.js, Vue, Svelte, the MF runtime, analytics and APM scripts. Reads only. |

## What you see in the browser

Real console output from the sandbox in Chromium (session opened with `?crosshairs-console=1`, then the Cart remote overwrote `shared:prefs` and Checkout crashed on it):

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

`window.__CROSSHAIRS__.status()` in another session of the same run returns the envelope, cards and health (first 40 lines):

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

## Collector API

| Call | Returns |
|---|---|
| `snapshot()` | The full artifact (`schemaVersion 2`): envelope, 200-event trail with `trailTruncated`/`trailDropped`, `lastWriterByResource` (5 per resource), violations with fingerprints, health `{ start, latest }`, registries, compliance, detected libraries. |
| `incidentArtifact()` | The frozen first-error incident with `causalityStatus` and its own fingerprint. |
| `status()` | Small summary for agents and dashboards (shown above). |
| `health()` | Boot status, hook coverage per seam (`installed`, `zone-chained`, `rechained`, `lost`, `tripped`), dropped events, queue depth, sink failures, redaction removals, unknown attribution by cause, memory and hook latency against budgets. |
| `flush(reason?)` | Sends to every enabled sink; resolves `true` when at least one confirmed. Retries 3 times with backoff; the queue holds 8. |
| `endSession(reason)` | Final health and a `sendBeacon` drain (reported as unconfirmed). Wired to `pagehide`. |
| `logout({ maxWaitMs })` | Drains to the sinks before your auth state is cleared, then rotates the sessionId. Call it before clearing tokens. |
| `setJourney(id)` / `setCorrelation(map)` | Change the envelope for later events. |
| `kill()` | Restores every hook now and stops recording. |
| `reset()` | Restores pristine prototypes (tests). |

Also exported: `assertCrosshairsInvariants(snapshot, { incident, tolerate })` for Playwright `afterEach`, `crosshairsGate(snapshot, { mfe, failOn, allowFingerprints })` for a CI gate on one team's own findings, `migrateArtifact()` (reads 0.2.0 artifacts and partial envelopes; refuses newer ones), `fingerprint()`, `PolicyRegistry`, `RULE_CATALOG` and `crosshairsFederationPlugin()` for Module Federation 2 `runtimePlugins`.

A Playwright `afterEach` from the sandbox (`examples/mf-sandbox/tests/support/crosshairs.ts`) checks the invariants and collector health after every test. A test that provokes a health condition on purpose says so with a `crosshairs-tolerate` annotation:

```ts
const tol = testInfo.annotations.filter((a) => a.type === 'crosshairs-tolerate').map((a) => a.description);
const tolerate = { droppedEvents: tol.includes('droppedEvents'), budgetExceeded: tol.includes('budgetExceeded'), degraded: tol.includes('degraded') || snap.health?.latest?.bootStatus.status === 'killed' };
const result = checkCrosshairsInvariants(snap, { secrets: CANARIES, incident: inc, tolerate });
expect(result.failures, 'assertCrosshairsInvariants').toEqual([]);
```

## Identity and multiple tabs

- `sessionId` is per tab (kept in `sessionStorage` under `crosshairs:session`, so it survives a reload of that tab), `instanceId` is per page load, and `seq` is monotonic within an instance. `(sessionId, instanceId, seq)` orders and dedupes any two records.
- Each tab is its own session. Two tabs writing the same `localStorage` key show up as two sessions in the fleet views, not one merged trail.
- Incident ids are session-qualified (`inc-0045-9f39686f`) so a shared store never collides.

## Seams it hooks

Web Storage, Cache Storage, declared window globals (plus a checkpoint diff for undeclared ones), CSS (custom properties, `insertRule`, `replaceSync`, `adoptedStyleSheets`, open shadow roots), CustomEvent dispatch, timers, microtasks, `requestAnimationFrame`, `Promise.then`, MessagePort, BroadcastChannel and Worker sends, History `pushState`/`replaceState`, and Module Federation container `init`/`get`. A seam family that throws 25 times is restored and reported as `tripped` rather than left half-working.
