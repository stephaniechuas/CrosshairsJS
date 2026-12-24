# Changelog

## Unreleased

- `crosshairs check --mfe M` and `dashboard --mfe M`: one view for an MFE team. Yours to fix (your own findings and manifest drift), cross-team red (another team's finding that broke you, or their card on a value you read) and amber (a heads-up), needs triage, approvals and health. Only Yours to fix sets exit 4.
- `crosshairs.ignore.json`, with `crosshairs ignore add` and `ignore list`: one fingerprint per entry, the level it was ignored at, an optional expiry date, and a reason for red. Ignored items are counted, and show again when they expire or escalate. The dashboards copy an `ignore add` command from **Ignore selected**; `schemas/crosshairs.ignore.schema.json`.
- `crosshairsGate({ ignore })` and the Playwright fixture's `ignoreFile` read the same file. The fleet dashboard takes `--ignore` for the platform owner's file (scope `fleet`) and never reads an MFE's file.
- A value flag such as `--mfe` no longer takes the next `--flag` as its value.
- Manifest `repository`: where each micro-frontend's code lives, as a URL, `owner/repo` shorthand or `{ url, directory }` for a monorepo. Credentials, queries and fragments are removed. The runtime keeps it in the contracts registry.
- `crosshairs dashboard` links every micro-frontend name to its repository and shows a Repository column on the adoption board. It reads manifests from `--manifests` and from the session snapshots.
- `crosshairs init` fills `repository` from `--repository`, `package.json` or the git `origin` remote; `crosshairs doctor` warns when it is missing.

## 0.5.0 (23 Dec 2026)

A major upgrade over 0.2.0, built from the v1 requirements. Artifacts are now `schemaVersion 2` and CLI JSON is `cliSchemaVersion 2`; 0.2.0 artifacts are migrated as they are read. Decisions and assumptions are in `docs/0.5.0-decisions.md`.

The first release on npm: six `@crosshairsjs` packages under the MIT license.

- Identity envelope on every snapshot, incident, health report and CLI output: per-tab `sessionId`, per-load `instanceId`, `journeyId`, monotonic `seq`, environment, runtime version and up to 8 correlation keys. Session-qualified incident ids.
- Collector health report at session start and end (`status()`, `crosshairs status`): boot status, hook coverage per seam (`installed`, `zone-chained`, `rechained`, `lost`, `tripped`), dropped events, queue depth, sink failures, redaction removals per boundary, unknown attribution by cause, memory and hook latency against budgets. Degraded evidence is said out loud in the console and fails the invariants unless a test tolerates it.
- Flush lifecycle: watermark export before ring eviction, SPA route changes, `visibilitychange`/`pagehide` with a `sendBeacon` drain, crash flush, `logout()` that drains before auth is cleared and then rotates the session.
- Ring buffer of 512 events with `trailTruncated`/`trailDropped`; bounded retry queue (8 payloads, 3 retries with backoff, error classes, undelivered counter).
- Registries for attribution stamps, manifests, sinks, policy, adapters and redaction. Sinks are named; external and UAT sinks stay blocked until `optIn` and `approvedBy` are set; `dataClass: 'metadata'` strips values.
- Policy modes `observe`, `warn`, `report` per rule and environment (no enforce mode). Every violation has a stable fingerprint, a policy mode and an escalation owner. Causal-chain findings belong to the writer.
- Compile-time coverage: versioned stamps (`sv`, `pv`) from the build plugin; remotes loaded without stamps become a Yellow `unstamped-remote` finding for the platform team; unknown attribution is classified (untagged MFE, async boundary, Zone, third-party script, stylesheet, checkpoint diff, bridge frame).
- Kill switch: config, `window.__CROSSHAIRS_KILL__`, `localStorage['crosshairs:kill']`, or a remote flag polled once. Seam families that keep throwing are restored (`tripped`). `boot()` can no longer break the host.
- Bridge wire version 2 with origin, source, size, sequence and schema checks, and drop counters; version 1 frames are still read.
- Passive detection of frameworks, the Module Federation runtime and common analytics and APM scripts.
- Dev middleware: per-session, per-instance store with append-only event history, gap accounting, dedupe of older flushes, migration on receipt, index, CORS allowlist and an opt-in read-only artifacts endpoint.
- CLI: new `report`, `compliance`, `coverage`, `incidents`, `journey`, `diff`, `map`, `tail`, `status`, `dashboard`, `manifest --check`, `init`, `doctor`, `request`, `--ticket` and `--strict`; documented exit codes 0 to 5; `schemas/cli.schema.json`.
- Runtime helpers `crosshairsGate()` and `migrateArtifact()`.
- Sinks take `headers` (an object, or a function called at boot and before each send) and `credentials`, so a sink behind an auth gateway receives the platform's token. The header function has the sink's `timeoutMs` to answer. Header values never reach the registry, the health report or an artifact, and values that fetch would refuse are dropped.
- A `401`, a `403` or a redirect is a new `auth` error class, retried only when the header function returns a different token. Sends never follow a redirect.
- The end-of-session drain uses `fetch` with `keepalive` for a sink with headers or `credentials: 'omit'`, uses headers cached at boot, counts bytes against one 60 KB budget for all sinks, and counts a refused send as undelivered.
- `crosshairs request` takes `--header "Name: value"` and `--header @file`, reads `CROSSHAIRS_TOKEN`, and sends headers only over HTTPS or to localhost. Errors never echo a header.
- Dev middleware: `allowHeaders` and `allowCredentials` for a sink on another origin. A post with `Origin: null`, from a sandboxed frame or a local file, is refused unless `allowOrigins` lists `null`.
- SIT and UAT send to a sink that the platform provides behind its own HTTPS gateway. There is no built-in hosted collector.
- React adapter: stricter DOM resolution so writes from a non-React remote aren't blamed on the React host.
- Sandbox: a fourth remote built without the plugin (`remote-legacy`, port 4106), a kill-switch flag, a logout button, 0.5.0 browser tests, and a live-examples recorder that feeds every package README.

## 0.2.0 (20 Dec 2026)

First full release of CrosshairsJS (MVP 1). This tag replaces an earlier v0.2.0 tag that had no `crosshairs explain`.

- Packages: `@crosshairsjs/runtime`, `build-plugin` (Rsbuild, Rspack, webpack, esbuild), `react-adapter`, `angular-adapter`, `dev-middleware`, `cli` (`crosshairs impact`, `crosshairs incident`, `crosshairs explain`, `crosshairs reset`).
- Pre-mount boot, Zone-safe hook chaining with no periodic re-patching, redaction at every exit, `causalityStatus`, `attributionConfidence` and coverage reporting.
- Info, Yellow and Red cards on localStorage and sessionStorage, CacheStorage, declared window globals, CSS custom properties, shared class names (`css-class-collision`), selector bleed and CustomEvent cycles.
- New `crosshairs explain [latest|<id>]`: a plain-language explanation of an incident, with what happened, who caused it, who broke, a suggested fix and optional hardening, each with file and line. Deterministic templates, no LLM, nothing sent anywhere. Exit code 3 when `causalityStatus` is `unknown`.
- New `crosshairs explain --cards`: explains the current Yellow and Info cards when nothing has crashed. `explain --json` follows `schemas/explain.schema.json` (cliSchemaVersion 1).
- Runtime: trail events, violations and incidents carry `offendingFile` and `offendingLine`; the causal record carries the writer's time, values, subkey and confidence, and both teams.
- `impact`: says when `--depth` was capped, adds `--no-ownership`, marks shared helpers instead of expanding through them, shows `fn=(stylesheet)` for cards from page stylesheets, and no longer links error events into the graph.
- Sandbox: React 18 host on Rsbuild with Module Federation 2, React 18 MF1 and MF2 remotes, and one Angular 18 + Zone.js example remote, with dev, SIT and stripped builds.
- CLI README with real example outputs; golden tests built from incidents captured in the sandbox.
