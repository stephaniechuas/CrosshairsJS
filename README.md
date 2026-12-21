# CrosshairsJS

CrosshairsJS helps teams debug failures that cross independently deployed Module Federation micro-frontends (MFEs). It traces who changed shared browser state, which MFE consumed it, and whether that change caused a later crash—down to the responsible function and component when attribution is available.

It aims to tag all functions and resources at compile time and collects observations at runtime seams that are hard to trace with repository search alone: Web Storage, Cache Storage, window globals, shared CSS, events, and async handoffs. Developers use its local artifacts and CLI to find root causes; platform teams use its Info, Yellow, and Red governance findings to identify risky cross-team behavior; coding agents can inspect the same redacted, bounded evidence.

**Scope:** Local development, system integration testing (SIT) and, with an approved sink, UAT. Instrumentation is compiled out of preprod and production builds. Data stays in the browser and your own dev server or collector; an external sink is blocked until someone approves it by name. It is not a production monitoring service, and an in-page GUI is out of scope.

Version 0.5.0 (see `CHANGELOG.md`). The decisions, assumptions, error handling and spec mapping behind this release are in [docs/0.5.0-decisions.md](docs/0.5.0-decisions.md).

## What's new in 0.5.0

- **It tells you how good its evidence is.** Every session has a health report: which hooks are installed or chained through Zone.js, how many events were dropped, how much attribution is unknown and why. Degraded evidence is said out loud instead of looking like a clean run.
- **Findings across sessions, not one tab.** Each record carries an identity envelope (session, page load, journey, sequence). The dev middleware keeps every session, and `crosshairs report`, `compliance` and `dashboard` group findings by team and fingerprint, with when and on which build each was first and last seen. Whether a finding is fixed is set by people in your tracker (such as Jira), never by the CLI.
- **Remotes that skipped the build plugin are visible.** They become an `unstamped-remote` finding for the platform team, and `crosshairs doctor` checks a team's build before it ships.
- **Safer to run anywhere near real users.** A kill switch, seam circuit breakers, a `boot()` that can't break the host, named sinks with egress approval, and redaction counted at every boundary.
- **Tickets, not just traces.** `explain --ticket` and `report --ticket` print a paste-ready ticket with the owning team, fix location, evidence and a dedupe key.

## Packages

| Package | What it does |
|---|---|
| `@crosshairsjs/runtime` | `window.__CROSSHAIRS__` collector (0.5.0 adds the identity envelope, health report, flush lifecycle, sinks with egress approval, policy modes, fingerprints, registries, kill switch, `crosshairsGate` and `migrateArtifact`): pre-mount `boot()`, seam hooks (Web Storage, Cache Storage, window globals, CSS incl. `adoptedStyleSheets`/`insertRule`/open shadow roots, CustomEvent dispatch, timers/microtasks/rAF/`then`, MessagePort/BroadcastChannel/Worker sends), 200-event ring buffer, 5-entry `lastWriterByResource`, sticky `governanceViolationsByResource`, Info/Yellow/Red cards, first-error freeze, `causalityStatus`, `attributionConfidence`, coverage block, overhead telemetry, manifest normalizer, `crosshairs:v1` bridge, `assertCrosshairsInvariants` |
| `@crosshairsjs/build-plugin` | unplugin AST transform (Rsbuild/Rspack, webpack, esbuild/Angular CLI). Stamps `mfe, ownerTeam, buildId, file, line, symbol, enclosingComponent` (+ optional 8-char SHA-1 `bodyHash`), wraps functions, Angular methods, inline React hook callbacks and JSX event handlers, and scheduling callbacks. Defines `__CROSSHAIRS_ENABLED__` and swaps adapters for no-ops when disabled. Rsbuild: `pluginCrosshairs()` from `@crosshairsjs/build-plugin/rsbuild` |
| `@crosshairsjs/react-adapter` | `MfeProfilerBoundary` (`<Profiler id={mfe}>` + mount epochs), `CrosshairsBoundary` (`componentDidCatch` freeze with componentStack and a per-prop budgeted fiber summary), React 18/19 owner lookup, `__reactFiber$*` DOM walk |
| `@crosshairsjs/angular-adapter` | Team-owned template: `provideCrosshairs()` ErrorHandler, `crosshairsMount/Unmount` epochs, `runInMfe`, overlay container ownership, DOM-to-component resolution |
| `@crosshairsjs/dev-middleware` | `POST /__crosshairs/flush` and `/__crosshairs/incident`: re-redacts, migrates 0.2.0 artifacts, validates, dedupes, and keeps `latest.json`, `incidents/<id>.json`, one snapshot per page load under `sessions/`, append-only event history and `index.json` |
| `@crosshairsjs/cli` | Per incident: `incident`, `explain [--ticket]`, `coverage`, `tail`, `impact`, `map`. Fleet: `report`, `compliance`, `incidents`, `journey`, `diff`, `status`, `dashboard`. Teams: `manifest --check`, `init`, `doctor`. Hosted: `collector`, `request`. `--json` (cliSchemaVersion 2), `--strict` |

Each package README has real `npx` commands with output recorded live in Chromium from the sandbox. For every CLI command and example output, see the [CLI README](packages/cli/README.md).

The runtime also exports `crosshairsFederationPlugin()`, a Module Federation 2 runtime plugin (`runtimePlugins`) that attaches to every container the MF runtime initializes, MF1 `remoteEntry.js` and MF2 `mf-manifest.json` remotes alike.

Schemas: `schemas/latest.schema.json` and `schemas/incident.schema.json` (schemaVersion 2: Draft 2020-12, `additionalProperties: false`, trail capped at 200, previews at 120 chars), `schemas/explain.schema.json` and `schemas/cli.schema.json` (cliSchemaVersion 2), and `schemas/crosshairs.manifest.schema.json`. The 0.2.0 schemas are kept in `schemas/v1/`.

## How each invariant is enforced

- **Pre-mount initialization.** The host bootstrap (`examples/mf-sandbox/host/src/bootstrap.ts`) calls `boot()` before it imports the app, before any `remoteEntry.js` is injected and before the Angular remote brings Zone.js. `boot()` is idempotent through `Symbol.for('crosshairs.installed')`; a second call returns the same collector and installs nothing. The snapshot records `bootPhase` and `zoneDetectedAtSeq`.
- **Zone-safe hook chaining, no periodic clobbering.** Hooks are only verified at event-driven checkpoints (mount, unmount, remote `init`/`get`, error, snapshot). Nothing runs on an interval. If a downstream patch still delegates to us (Zone.js keeps the original as `__zone_symbol__OriginalDelegate` or `proto.__zone_symbol__<name>`), it is left in place and marked `zone-chained`. Otherwise the downstream function is wrapped once (`rechained`) so its behaviour is preserved and a reentrancy guard prevents double recording. Zone's private microtask drain is pointed at the pristine `then`, so unrelated ZoneAwarePromise reactions never inherit a context.
- **Transparency.** Original property descriptors, `name`, `length` and return values are preserved; every collector step runs in `try/catch` and failures land in `instrumentationErrors`; `reset()` restores pristine prototypes where Crosshairs is still on top and hands the slot back to any downstream patch otherwise.
- **Defense-in-depth redaction before serialization.** Keys are tokenized on `::`, `.`, `_`, `-` and camelCase and matched against the sensitive tokens and pairs from the spec, with a benign allowlist (`author`, `cookie_banner_dismissed`, `cookie_consent`). Values are sanitized with depth 2 and 10 fields, credential-looking strings (JWT, Bearer, `sk_live_…`) are scrubbed, previews are capped at 120 characters, and no unrestricted `JSON.stringify` touches app data. Redaction runs at record time (ring buffer and ledger), again on snapshot/incident export, in the bridge client before `postMessage`, in the host bridge on receipt, in the dev middleware before writing, and in the CLI before printing.
- **causalityStatus.** `confirmed` only when, in the error's causal chain (sync task or inherited async parent), the victim MFE read a resource whose observed value came from a Yellow-carded write by a different MFE. A Yellow that merely precedes the error gives `correlated`; otherwise `unknown`. Every error preceded by a Yellow gets a Red record; only `confirmed` ones are `enforceable` and counted in `cards.red`.
- **attributionConfidence.** The 5-step fallback chain: fnMeta stack component (`exact`), stamped `enclosingComponent` (`exact`), async parent captured at schedule time (`inherited`), React owner fiber (`recovered`), adapter DOM resolver from `window.event.target` (`recovered`); otherwise `callingComponent: null` and `unknown`. Native `async/await` continuations are not instrumented and report `unknown`.
- **Coverage.** Every snapshot and incident carries `coverage` for storage, cacheStorage, windowGlobals, css, asyncContext and crossOriginFrames (`active | partial | unavailable`) plus `limitations[]`.

## Running it

```bash
pnpm install
pnpm build                       # all six packages
pnpm test:unit                   # vitest: 145 unit and integration tests (jsdom, incl. Zone.js loaded after boot)
pnpm sandbox:build               # Rsbuild, three times: dist-on (dev, always on), dist-sit (sit, opt-in; used by the browser tests) and dist-off (stripped)
cd examples/mf-sandbox
npx playwright install chromium  # one time
npx playwright test              # 19 build-gating + 40 SIT tests (starts node server.mjs on :4100-:4106)
npx playwright test -c playwright.off.config.ts   # the disabled build in a browser
LIVE_EXAMPLES=1 npx playwright test --project=tools tests/tools/live-examples.spec.ts   # re-record the README examples
node ../../scripts/update-readme-live.mjs
```

Ports: host 4100, Cart remote (React, MF1) 4101, Checkout remote (Angular, MF1) 4102, bridge frames 4103 (allowlisted) and 4104 (not allowlisted), Wishlist remote (React, MF2) 4105, Legacy remote (plain DOM, MF1, built without the plugin) 4106.

Rsbuild setup for one MFE:

```ts
// rsbuild.config.ts
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';
export default defineConfig({
  plugins: [pluginReact(), pluginCrosshairs({ mfe: 'cart', ownerTeam: 'team-cart', buildId: process.env.BUILD_ID ?? 'local', env: 'sit', reactProfiling: true })],
});
// host with Module Federation 2: pluginModuleFederation({ ..., runtimePlugins: [require.resolve('./src/crosshairs-federation.ts')] })
```

Agent workflow in dev: run the sandbox with `CROSSHAIRS_ENV=dev`, call `window.__CROSSHAIRS__.flush()` (the first error is posted automatically), then:

```bash
npx crosshairs incident latest
npx crosshairs impact storage::local::shared:prefs --depth 2
npx crosshairs explain latest
```

## Results (21 Dec 2026, 0.5.0, Chromium 161 headless)

| Suite | Result |
|---|---|
| Unit and integration (vitest) | 145 / 145 pass |
| Build gating (bundle markers, on vs off, stamps, kill flag, legacy opt-out) | 19 / 19 pass |
| Playwright SIT (P0 suite plus the 0.5.0 specs; invariants and collector health asserted in `afterEach`) | 40 / 40 pass, three consecutive runs |
| Disabled build in a browser | 1 / 1 pass |
| Live examples recorder (opt-in) | 1 / 1 pass |

Only Chromium is tested. Firefox and WebKit are expected to work with the degradations listed in [docs/0.5.0-decisions.md](docs/0.5.0-decisions.md#browser-matrix).

## Sandbox scenarios

React 18 host on Rsbuild with Module Federation 2, loading every remote through the MF2 runtime: a React 18 Cart remote built as a classic MF1 container, a React 18 Wishlist remote built with MF2 (`mf-manifest.json`), and one Angular 18 + Zone.js Checkout remote (MF1) kept as the example of a non-React MFE. Buttons trigger each governance case: a currency clobber on `shared:prefs` that later breaks Checkout (confirmed Red), an unrelated host crash (correlated), an uncancelled timer after unmount (zombie), secrets written to storage and `window.__AUTH_TOKEN__` (Red), a `--brand-color` collision and a global `button` rule (CSS), a ping/pong CustomEvent cycle, Cache Storage writes, an `async/await` write (unknown attribution) and a legacy prototype polyfill (re-chaining).

### Live check with planted changes

`tests/sit/planted-cards.spec.ts` clicks harmless buttons in the Wishlist remote with the Cart remote on the same page. On each surface Wishlist changes its own declared data (no card), reads data Cart owns (Info) and overrides a value Cart set (Yellow). Nothing throws, so there is no incident and no Red card. Screenshots and the recorded JSON go to `examples/mf-sandbox/test-results/evidence/`.

| Surface | Own change | Reads Cart's data | Overrides Cart's value | attributionConfidence |
|---|---|---|---|---|
| localStorage | `wl:items`, no card | `rr:cart`, Info `undeclared-read` | `rr:cart` 3 to 0, Yellow `undeclared-write` | exact |
| CacheStorage | `wl-images`, no card | `rr-assets` catalog, Info `undeclared-read` | catalog replaced, Yellow `undeclared-write` | inherited (after `await`) |
| Window global | `__WISHLIST_COUNT__`, no card | `__CART_COUNT__`, Info `undeclared-read` | `__CART_COUNT__` 3 to 0, Yellow `undeclared-write` | exact |
| CSS variable | `--wl-accent`, no card | `--rr-accent`, Info `undeclared-read` | `--rr-accent` overridden, Yellow `css-var-collision` | exact |
| CSS shared class | | | `.promo-badge` colours overridden, Yellow `css-class-collision` | exact |

## Defaults chosen where the spec is silent

- Every app builds with Rsbuild 1.7. The Angular example remote is compiled JIT (no Angular CLI) so all four apps share one toolchain; the build plugin also ships an esbuild adapter for Angular CLI teams.
- MF1 remotes ship no build manifest, so they normalize to `manifestKind: 'none'` and take policy from `crosshairs.manifest.json`; the buildId stamped by the build plugin still wins once remote code runs. An MF2 `buildVersion` of `UNKNOWN` is ignored.
- Manifest format (`crosshairs.manifest.json`): `mfe`, `ownerTeam`, `approved.read/write` resource patterns with `*`, `watchGlobals`, `css.scopePrefix`, `multiWriter`.
- A Yellow that precedes an unrelated error produces a Red *record* with `causalityStatus: 'correlated'` and `enforceable: false`, which satisfies both "every pageerror preceded by a Yellow escalates to a Red record" and "only confirmed causality is a Red ticket".
- Telemetry budgets: hook p50 ≤ 0.5 ms, p95 ≤ 3 ms, collector memory ≤ 1 MB (configurable through `boot({ budgets })`).
- CustomEvent depth limit 5; cycles (same type already on the dispatch stack) are carded at any depth.

## Known limitations (also reported in `coverage.limitations`)

- `windowGlobals` is `partial`: declared `watchGlobals` are intercepted at write time; any other new global is found by checkpoint diff with unknown attribution.
- Property-style Storage access (`localStorage.key = v`) is not observed.
- MessageChannel, BroadcastChannel and Worker sends are recorded with attribution; receive-side handlers do not inherit the sender's context.
- With Zone.js present, ZoneAwarePromise reactions report `unknown` rather than an inherited guess.
- Cache reads and writes after an `await` inherit the context of the code that opened that cache (`inherited`).
- CSS reads are seen only through `getPropertyValue` on custom properties. Class collisions compare property values on the exact same selector.
- Closed shadow roots are counted, not inspected. Cross-origin stylesheets are counted, not read.
- Each tab is its own session; two tabs racing on the same `localStorage` key are two sessions in the fleet views, not one merged trail.
- `sendBeacon` at `pagehide` can't confirm delivery; the end-of-session health says `drainConfirmed: false`.
- `crosshairs report` never marks a finding fixed. A finding missing from a new build may just not have been exercised, so status lives in your tracker.
- MVP 2 items (DevTools panel, overlay HUD, Vue/Svelte/Lit adapters) are out of scope. Vue and Svelte are detected, not instrumented.
