# Changelog

## Unreleased

- The violation leaderboard has a **Pending approval** column: a window global that a remote requested and the host hasn't decided yet is counted there, not as a finding. A denied, revoked, or rejected request stays a finding. `report` marks such rows `pendingApproval` and counts them per team in `byTeam[].pendingApproval`; `findings`, `red`, `yellow`, and `info` no longer include them.
- `crosshairs permissions list [--mfe M] [--state S] [--host-policy file]`: every window global that the remotes request (the `globals` lists and `win::` entries in `approved.*`), with its state under the host policy (`pending`, `partial`, `approved`, `host-allowed`, `denied`, `revoked`, `no-justification`, or `unknown` without a policy). Kind `permissions-list` in `cli.schema.json`.
- `crosshairs permissions approve|deny <key> --mfe M --host-policy file`: writes the platform team's decision into the host policy JSON. An approval is pinned to a 40-character commit SHA, from `--ref` or the request's `repoRef`. A deny over an approval of the same access writes `revoked`. A decision replaces only the grants for the same access, so a grant for the other access stays. `--ticket-ref ID` records the ticket as `ticketRef` on the grant, which the runtime ignores. Kind `permissions-decide` in `cli.schema.json`.
- `crosshairs permissions archive <key> --mfe M`: moves a window global the MFE no longer needs into `globals.archived` with today's UTC date and the grant's commit reference. `permissions restore` puts it back within the retention window (90 days, or the host policy's `archiveRetentionDays`), and `permissions prune` deletes entries past it. `manifest --check --write` puts an archived global back instead of requesting it again. Kind `permissions` in `cli.schema.json`; `globals.archived` in the manifest schema.
- `crosshairs doctor` checks `globals.archived`: it fails on an invalid entry or one past the window, and warns from 15 days before the end. It warns about window globals that the manifest on the base branch (`--base`, else `origin/$GITHUB_BASE_REF` or `origin/HEAD`) declares and this one neither declares nor archives, with the archive command. With `--host-policy file`, an info line lists the host's grants for globals the manifest doesn't declare.
- `manifest --check` lists declared window globals that no session touched (`unusedGlobals`), with the archive command. They never fail the check. The MFE dashboard shows them in its drift section.
- Runtime: a host grant for a window global counts only while the remote's manifest declares the global. In shadow mode, the default, the access is still allowed and gets an Info `dormant-grant` finding. `hostPolicy.requireDeclaration: true` stops counting the grant, so the access is an undeclared read or write. Fingerprints of other findings don't change.
- Zero-config build plugin: `mfe` and `ownerTeam` come from `crosshairs.manifest.json` when left out, `buildId` from the CI commit or `git rev-parse`. One line per build says what it found.
- A remote's bundle registers its own stamp and manifest before the remote's code runs, and the plugin copies the manifest next to `remoteEntry.js` (`registerManifest`, `emitManifest`, both on).
- The host lists only its own manifest in `boot()`. A remote manifest passed there still works, with one console warning, and the remote's own copy replaces it when the remote runs.
- `crosshairsFederationPlugin()` names each remote from the federation name its bundle declares, so `mfeNames` is optional. On an Rsbuild host the plugin is added for you (`federationPlugin`), and `rsbuild dev` serves the dev sink (`devSink`).
- `manifest --check` counts `globals.reads`, `globals.writes` and `globals.requestedPermissions` for window globals, and validates each manifest first, as the runtime does.
- `crosshairs manifest --check --write --mfe M` (opt-in): adds `M`'s undeclared reads and writes to its manifest, each with an empty reason, and prints the diff. Window globals go to `globals.requestedPermissions`. A write that another MFE declares, or that has a red or clobber finding from `M`, is listed and not written. Kind `manifest-write` in `cli.schema.json`.
- Manifest `approved.reasons`: why the MFE needs each `approved.read` or `approved.write` entry. The build plugin rejects a request whose reason is empty, with the reason "no justification": it leaves the request out of the shipped manifest and prints one line naming it. The build itself never fails. `manifest --check` reads the manifest the same way and lists the rejected requests in a new `rejected` field. `doctor` shows them as an info line.
- `crosshairs init --host` writes `"role": "host"`, so the build plugin and `manifest --check --write` know the host's manifest. A host manifest written by an older `init --host` can add `"role": "host"` the same way.
- Registering the same manifest again returns `true` and changes nothing. The runtime counts the repeats in `registries.contracts.repeated`, and `doctor` shows them as an info line.
- New opt-in package `@crosshairsjs/playwright`: a Playwright fixture that turns Crosshairs on in every page of a test, tags each session with `runId`, `scenarioId`, `attempt` and `project`, gates the test after it runs (`gate: 'fail' | 'report' | 'off'`), keeps the sessions a logout or an unload ends, and attaches the snapshot, artifacts and incident when a test fails.
- `crosshairs report --scenario <id> [--run R]`: one test scenario across runs, with first-attempt and retry-only counts per finding. Kind `scenario` in `cli.schema.json`.
- Runtime: `onBeforeLogout(fn)`, a hook that runs inside `logout()` right before the session ends.
- Runtime: `onMfeRegistered(fn)`, a second lifecycle hook for plugins. It is called each time a manifest takes effect and replays the registrations already in force to a hook added late. Both hooks only signal: core does the same with or without them. A hook that throws, even a value with no text, is ignored and listed under `plugin.beforeLogout` or `plugin.mfeRegistered` in `instrumentationErrors`. Hook time no longer counts against the latency budget or `hookCalls`, and a killed collector calls no hook.
- Runtime: when a remote's own manifest replaces the copy the host passed to `boot()`, the host's copy no longer stays behind as a stored build.
- Runtime: outside dev, a canary build's first manifest stays for the page, as the main build's already did. A second, different manifest for that build is refused, and counted in `stage1.manifestContested` when its team or approvals differ. An MFE name with `@` in it can no longer share a stored entry with another MFE's build, and a new build never pushes a stored one out at the cap.
- Runtime: `logout()` returns `drained: true` only when every enabled sink took the batch. A refused or dropped batch, a kill, a wait that ran out, or no sink gives `false`.
- Runtime: the federation plugin never throws into the federation runtime, even when an object that isn't a running collector sits on the page before the host boots.
- Angular adapter: with Crosshairs off, the noop `CrosshairsErrorHandler` takes the same `(mfe, delegate)` arguments and passes every error to `delegate`, and the noop entry now exports `createAngularAdapter` too.
- `crosshairs check --mfe M` and `dashboard --mfe M`: one view for an MFE team. Yours to fix (your own findings and manifest drift), cross-team red (another team's finding that broke you, or their card on a value you read) and amber (a heads-up), needs triage, approvals and health. Only Yours to fix sets exit 4.
- `crosshairs.ignore.json`, with `crosshairs ignore add` and `ignore list`: one fingerprint per entry, the level it was ignored at, an optional expiry date, and a reason for red. Ignored items are counted, and show again when they expire or escalate. The dashboards copy an `ignore add` command from **Ignore selected**; `schemas/crosshairs.ignore.schema.json`.
- `crosshairsGate({ ignore })` and the Playwright fixture's `ignoreFile` read the same file. The gate returns the findings it allowed as `ignored`, and the fixture's annotation counts them. An MFE's gate reads only that MFE's file; a gate with no `mfe`, like the fleet dashboard's `--ignore`, reads only the platform owner's file (scope `fleet`).
- `doctor --dist` adds an info line when the bundle's Module Federation name differs from its MFE id, naming the MFE it maps to.
- A value flag such as `--mfe` no longer takes the next `--flag` as its value, and a value flag with no value exits 2.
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
