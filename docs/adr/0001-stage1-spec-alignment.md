# ADR-0001: Align CrosshairsJS 0.5.0 with the Stage 1 tech design and proof matrix

- **Status:** Accepted for 0.5.0, with the decisions marked **Confirm** waiting on the product owner and tech lead
- **Date:** 21 Dec 2026
- **Inputs:**
  - The v1 requirements spec (§1–§13) that 0.5.0 was built from.
  - The tech lead's *Stage 1 Frontend Platform Specification* (the "tech design").
  - The *Agent-Ready Implementation Spec & Proof Matrix* (the "proof matrix").
- **Supersedes:** nothing. It extends [docs/0.5.0-decisions.md](../0.5.0-decisions.md), which still holds for everything this ADR doesn't change.

## Context

The tech design and the proof matrix arrived after 0.5.0 was built from the v1 requirements. They agree with the v1 spec on most of the goal: attribute, govern and explain, fail-open, never block. They differ on several contracts that are hard to change later:

- the ring size
- the kill-switch default
- the fingerprint
- the artifact envelope
- who approves window globals
- how confidence tiers are assigned

They also add four incident classes that 0.5.0 didn't cover:

1. retention
2. global pollution
3. ESM singleton bleed
4. layout interference

This ADR records:

- every conflict, the choice made and why;
- what was missing and is now built;
- the outcome of three adversarial reviews;
- what is still open.

It exists so that the next review starts from these answers instead of rediscovering them.

## Decisions on conflicts

**Confirm** marks a choice that the product owner or tech lead should confirm. Until they do, the default below is what ships. **Settled** marks a choice that one spec decides and the other doesn't contradict.

| # | Conflict | v1 spec says | Tech design says | Choice | Why | |
|---|---|---|---|---|---|---|
| D1 | Kill switch default | Dev always on; SIT and UAT opt-in per tab | `enabled: boolean`, default `false` until verified | New `enabled` option. `enabled: false` never boots. When the option is absent, dev stays on and SIT/UAT need the tab's opt-in. `setEnabled()` switches mid-session; `kill()` is permanent. | Off-by-default in SIT/UAT already holds. Making dev off too would make the local loop silent for every developer. | **Confirm** |
| D2 | Ring size | About 200 events | N = 512, FIFO | 512, a true circular FIFO (O(1) push), with the flush watermark at 75% (384). | The tech design is the stricter, later contract, and memory stays bounded (see the proof). | Settled |
| D3 | Raw values in the buffer | Previews (≤120 chars, redacted) so `explain` can show what changed | No raw state values pre-buffer | **Changed after review 3; Stephanie can override.** Only local dev keeps previews by default. SIT and UAT store keys and types only (`payloadPolicySource: 'default'`). A SIT tab can opt back in with `?crosshairs-previews=1` (remembered for the tab) or sessionStorage `crosshairs:previews` = `1`; the host's `payloadPolicy` boot option overrides both ways. UAT ignores the tab opt-in. Artifacts never carry values, whatever the buffer policy. | Review 3 showed names, phone numbers and IDs reaching the ring in SIT and leaving the page with a flush; the earlier rationale (flushes carry no previews) was wrong. Sandbox specs that assert before/after values opt in. | **Confirm** |
| D4 | Schema versions | Snapshot `schemaVersion: 2` (integer) | Artifact envelope `"1.0.0"`, manifest semver `1.x` | All three coexist. The snapshot stays integer 2 (with migration). The new per-finding artifact envelope is `"1.0.0"`. Manifests carry a semver `schemaVersion`; absent means `1.0.0`. | They version different things, and renaming the snapshot version would break every stored 0.5.0 artifact. | Settled |
| D5 | Fingerprint | `fp-` + 12 hex of SHA-1 (report dedupe) | `sha256(canonicalJson({...}))` over the listed fields | Both. `fp-` stays the CLI and report key. `artifactFingerprint` (`sha256:` + 64 hex, exactly the tech design's fields, `confidenceTier` included, line bucket 10) goes on every finding and artifact. | Changing `fp-` would re-open every tracked finding. The sha256 one is the Jira dedupe key the tech design asks for. | **Confirm** which becomes canonical in 1.0 |
| D6 | `recovered` tier | Fiber and DOM owner recovery | Also post-unmount and route-expired continuations | Both meanings. DOM `data-mfe-id` lookup is not built (open question Q8). | — | Settled |
| D7 | T_grace | — | e.g. 250 ms | 250 ms default, with a per-manifest `lifecycle.teardownGraceMs`. Tombstones are kept 60 s (at most 200). | — | Settled |
| D8 | Rule taxonomy | 12 rules (storage, cache, CSS, events, causality…) | 4 incident classes | Every 0.5.0 rule maps into a class: storage, cache, events and causal-chain are class 2; CSS is class 4; zombie-write is class 1. `unstamped-remote` is a compliance finding, not an incident. Six new rules cover the classes' new sinks. | Keeps everything 0.5.0 already detects. | Settled |
| D9 | Who approves globals | The MFE's manifest `approved.*` | The host owns the default allowlist; MFEs only request, via SHA-pinned `requestedPermissions` and a CI approval | For **window globals**, a remote's manifest is a request (`pending-review`, Info card). Only the host's `allow` list, its own manifest, or an approved host grant pinned to a full 40-hex commit SHA clears it. Denied or revoked always wins. Storage, cache and CSS keep manifest-declared semantics. | The tech design's rule is about globals. Extending it to storage would turn every existing manifest into findings overnight. | **Confirm** whether storage should follow (Q6) |
| D10 | ExportFilter | — | `sinceEpoch`, `routeEpoch`, `mfeId`, `fingerprint`, `limit` | `sinceEpoch` means `mountEpoch ≥ value`. `routeEpoch` is an exact match. `limit` defaults to 50 (max 512). Results are ordered by fingerprint, then artifactId. An empty match gives `[]` with `truncated: false`. Also available as `crosshairs artifacts`. | — | Settled |
| D11 | `tabId` | Sessions are per tab | `sessionId` and `tabId` | `meta.tabId = sessionId`. | One id per tab already. | Settled |
| D12 | `hookTiming` | — | Explicit `pre-host` / `post-host` | Derived from boot phase: Zone.js already present at boot means `post-host`. | — | Settled |
| D13 | Pre-boot queue | Stamps buffered in `__CROSSHAIRS_STAMPS__` | `window.__CROSSHAIRS__` queue, never overwritten | Both. The queue holds the earliest 256 calls; overflow is counted. Only `registerManifest`, `registerSingleton`, `setJourney`, `setCorrelation` and `registerStamp` are queueable. Host policy can never be queued. | — | Settled |
| D14 | Source maps | Build-time stamps | `sourceMapStatus` and `mapOrigin` | Compile-time stamps stand in for runtime source maps. `resolved` means *stamp-resolved* (the file, line and symbol come from the build plugin). `partial-fleet` means the owner is stamped but the location is missing. `unavailable` means no stamp. No source map is ever fetched at runtime. | Fetching maps at runtime is slow, often blocked, and a privacy risk. | Settled |
| D15 | Package layout | `packages/*` | `packages/host`, `adapters/*`, `sandbox/*` | Keep the existing layout. | Moving packages is churn with no behaviour change. | Settled |
| D16 | Attribution providers | One (build stamps + async context) | Registry comparing `ast-esm`, `async-zone`, `proxy-seam` | Only our provider is built and measured (Experiment 1). `proxy-seam` is not built because it breaks identity, which is banned. `async-zone` belongs to the host app, not to us. | — | **Confirm** with the tech lead |
| D17 | Extra 0.5.0 features | Storage, CSS, causality, fleet CLI | Not mentioned | Kept and mapped into the classes. | — | Settled |
| D18 | Remote kill switch | Poll once after boot | Halt at ingest and hook gate | Poll once, plus optional `killSwitch.pollMs` (minimum 30 s). | — | Settled |
| D19 | `dualInstance` | — | Split or aliased chunks | Raised when one MFE stamps two `buildId`s, or when one singleton is registered from two module instances. A second runtime copy is recorded in `health.stage1.runtimeCopies`; its `boot()` returns `null`, starts nothing, and lists the boot options it ignored in a console warning and `coverage.limitations` (changed after review 3). A copy booted with `enabled: false` or a kill switch registers nothing. | — | Settled |
| D20 | `epochRace` | — | Overlapping mount/teardown | Set on findings in the window after an overlapping mount or a mismatched unmount, and counted in `health.stage1.epochRaces`. An overlapping mount also tombstones the epoch it replaces. | — | Settled |
| D21 | Sandbox typecheck | — | `tsc --noEmit` is gate 1 | Fixed four pre-existing type errors in `planted-cards.spec.ts`. | — | Settled |
| D22 | Skew noop vs secrets | — | Major skew means a noop ruleset | `secret-write` still reports under skew. | A secret in storage is never acceptable, whatever the manifest version. | Settled |
| D23 | Retention false positives | — | `once` listeners are not leaks | Listeners with `once` or an `AbortSignal` aren't tracked. A listener on a node that has been detached is not a leak. Handles are held through `WeakRef` only. | — | Settled |
| D24 | Unattributed globals | — | — | A new or deleted global that no MFE frame wrote is an Info finding with owner `__unknown__`, never blamed on an MFE. | — | Settled |
| D25 | Confidence tiers | The tier described how the *calling component* was found | The tier describes *ownership* | Ownership: a build-stamped frame on the stack is `exact` (component or not). A live continuation is `inherited`. A frame or continuation after unmount + T_grace, or after a route change, is `recovered`. `unknown` means no owner. | This follows the tech design's transition table. `callingComponent` and `attributionSource` still say how the component was found. | Settled |
| D26 | Page-visible API | `window.__CROSSHAIRS__` was the collector itself | Host-owned policy; the queue is never overwritten | The global is now a frozen **facade**: read, record and register methods, plus a queue-compatible `push`. `setHostPolicy`, `kill`, `setEnabled`, `reset` and `__debug` live only on the object `boot()` returns to the host. Fault injection is exposed on the global only in dev or under the Playwright harness. | Keeps accidental or casual governance changes off the page. It is not a sandbox against hostile same-origin code, which can always patch the page. | **Confirm** |
| D27 | Manifest replacement | — | Scoped by `(mfeId, buildId)` | Outside dev, a manifest registered for an `(mfe, buildId)` can't be replaced at runtime. **Tightened after review 3:** a runtime registration with a new `buildId` is accepted only for a build seen on the page (stamps, fn metadata, mounts, remote descriptors), is stored per `(mfe, buildId)` only, and never replaces the MFE's manifest, team or `buildId`. Skew is keyed by `mfe@buildId`, and manifest lookups use the running frame's build. A runtime manifest whose team disagrees with the build stamp is refused; a different second manifest for the same build is refused and counted as `manifestContested`. Only boot options can set `role: 'host'`. | Page code can't be authenticated: before any stamp arrives, the first registration for a build wins. That case is surfaced (`manifestContested`, contract errors), not prevented. Hosts that need it closed pass remote manifests in boot options. | Settled |

## What was missing and is now built

Slice numbers are the proof matrix's.

- **Slice 1:**
  - `Symbol.for('crosshairs.host.v1')` host key and the `__CROSSHAIRS__` pre-boot queue, both accessors that never throw on assignment.
  - Bounded queue drain.
  - `enabled` flag, `setEnabled()`, and remote kill-switch polling.
  - 512-event ring with two-level storm coalescing: per resource, plus a per-(kind, op, MFE) family budget, so a storm over distinct keys can't evict a rare event.
  - Pre-buffer key redaction: tokens, emails and long hex or base64 strings in storage, cache, global and event names; cache URLs lose their query.
  - Cardinality caps on every ledger.
- **Slice 2:**
  - `mountEpoch` and `routeEpoch` on every event and finding.
  - T_grace tombstones.
  - Ownership tiers per D25.
  - `seamReason`, `epochRace`, `dualInstance`, `hookTiming`, `rootKind`.
- **Slice 3a:**
  - Manifest `schemaVersion` with major-skew noop (`manifest_schema_skew`).
  - `(mfeId, buildId)` registry.
  - `mfeId` and `team` aliases.
  - The new manifest sections: `globals`, `vendorAllowlist`, `lifecycle`, `state.esmSingletons`, `layout`, `crossRouteRetention`, `role`.
  - Experiment 1 (Playwright, `tests/tools/stage1-experiments.spec.ts`).
- **Slice 3b:**
  - Host policy (`allow`, SHA-pinned grants, deny/revoke precedence, `policyVersion`).
  - `approvalState` and `hostDecision`.
  - The sha256 fingerprint and artifact envelope 1.0.0 with deterministic `exportArtifacts(filter)`.
  - `schemas/artifact.schema.json`.
  - `crosshairs artifacts`.
  - Experiment 2 (`scripts/proof-exp2-fingerprints.mjs`).
- **Slice 4:**
  - **Class 1:** retained listeners, timers, intervals, observers and declared subscriptions after unmount + T_grace.
  - **Class 2:** global writes, defines and deletes against host policy.
  - **Class 3:** ESM singleton bleed across routes and missing reset on unmount. Keys are hashed, values never stored.
  - **Class 4:** body portals outside declared roots, and z-index over budget.
  - All four run end to end in the Module Federation sandbox (`tests/sit/stage1.spec.ts`).

## Adversarial reviews

### Review 1: earlier BLOCK on the 0.5.0 code (before this work)

Each finding was checked against the code with a test:

| Finding | Outcome | Evidence |
|---|---|---|
| P0: `defineProperty` on window outside try/catch | Was open; fixed | `stage1-boot-collision.test.ts` |
| P0: `deliver().finally()` with no rejection handler | Was open; fixed | Test "P0 transport.ts" |
| P1: ring 200, not 512 | Fixed | D2 and the Gate 6 tests |
| P1: no host symbol or pre-boot queue | Fixed | Slice 1 tests |
| P1: second runtime copy silent; no `dualInstance`/`epochRace` | Fixed | D19, D20, "runtime copies" test |
| P1: no route epoch or T_grace | Fixed | Gate 1 and Gate 4 tests |
| P1: unbounded ledgers | Fixed | "P1 ledgers" test; caps listed in health |
| P1: `registerManifest` self-approval | Fixed | D9, D26, D27; "P1 self-authorization" test |
| P1: `String(args[0])` outside the catch | Fixed | Every guarded hook now catches its own errors and behaves natively; object keys are left unobserved ("P1 storage keys", "C2" tests) |
| P2: partial fleet could invent peer symbols | Fixed | D14; symbols only from stamps ("P2 partial fleet" test) |
| Vitest ESM config error in their workspace | Not a finding | The reviewer's environment, per the product owner |

### Review 2: fresh-context auditor on the Stage 1 diff (verdict BLOCK)

The auditor ran 21 reproductions. Fixed means the reproduction now passes and is a regression test in `stage1.test.ts` (describe "Fresh-context audit").

| Finding | Outcome |
|---|---|
| P0 A1: `__CROSSHAIRS__` read-only after boot, so a late MFE's `window.__CROSSHAIRS__ = window.__CROSSHAIRS__ \|\| []` throws in strict ESM | Fixed: accessor; assigning an array drains it as queue calls |
| P1 B1: `__CROSSHAIRS__.push()` hit the private ring write and could forge events | Fixed: the internal method is `record`; the facade's `push` only dispatches allowlisted queue calls |
| P1 A3/A4/A5: any MFE could self-skew to noop, overwrite another MFE's manifest, or call `setHostPolicy`/`kill`/`setEnabled`/`__debug` | Fixed: D26 and D27. Grants now need a full 40-hex SHA. |
| P1 A2: hostile manifest getter threw into the caller | Fixed: the manifest parser is fail-open; boot's re-entry loops are guarded |
| P1 A12: `wrapMethods` and the emitted `__cxM` threw on frozen prototypes | Fixed in both the runtime and the build plugin |
| P1 B2: stale closure after unmount attributed `exact` | Fixed for unmounted MFEs (D25) and, after review 3, for remounts: a wrapped listener registered only in epochs that have ended is attributed to that epoch as `recovered` (and raises `zombie-write`) when it fires after a remount. Listeners are still not wrapped, so `removeEventListener` keeps working. |
| P1 B3: tier inversion (live timer `unknown`, expired timer `recovered`) | Fixed (D25) |
| P1 A7: distinct-key storm evicted the rare event | Fixed: family budget; the old `clear()` reset is replaced by pruning only expired windows |
| P1 A8: disabled path still wrote lifecycle events and scheduled timers | Fixed: `mount`, `unmount` and `lifecycle` short-circuit when inactive |
| P1 B4: orphaned epochs and singletons unbounded | Fixed: overlapping mount tombstones the replaced epoch; at most 64 tracked epochs and 128 singletons |
| P1 C1/A10: tokens and emails in key names reached the ring and artifacts | Fixed: key redaction at id construction |
| P1 A11: previews hold raw values in dev and SIT | **Disagree, kept as D3** (Confirm). Emails are now scrubbed from previews. |
| P1 C2: object keys collapsed into a false clobber | Fixed: object keys are unobserved and counted (`unobservedStorageKeys`) |
| P1: runtime-copy re-entry silent | Fixed: D19 |
| P2: `confidenceTier` in the fingerprint can differ across retries | **Kept**, because the tech design lists it (Q2) |
| P2: `hookTiming` defaults to `pre-host` for legacy snapshots | Kept. Only 0.2.0 snapshots lack it, and they were all booted pre-host. |
| P2: card hashed into `artifactId` and sitting under `violatedContract` | Fixed: the card moved to `governance`; `artifactId` excludes governance |
| P2: rest-array allocation on the disabled path | Disagree. A native call already allocates its arguments. The tech design's "zero allocation" is met by the single boolean check before any collector work. |
| P2: `preBootQueueLimit` doc said the oldest are dropped | Fixed |
| P2: `resolved` means stamp-resolved | Documented (D14) |
| Missing proof: Playwright, bundle size, overhead, heap, Experiments 1 and 2 | Now produced; see Proof below |

### Review 3: fresh-context auditor on the fixed diff

Verdict BLOCK: 1 P0 and 5 P1. All six are fixed; see [Review 3 outcome](#review-3-outcome).

## Open questions

| # | Question | Owner |
|---|---|---|
| Q1 | Tune T_grace per framework? The 250 ms default may be short for Angular's change-detection teardown. | Tech lead |
| Q2 | Keep `confidenceTier` in the fingerprint? It makes a timer firing just before or after T_grace two tickets. | Tech lead |
| Q3 | Is a 256-call pre-boot queue enough for the largest host? | Platform |
| Q4 | Jira and governance-service contracts: payloads, ETag staleness, who owns `policyVersion`. | Platform |
| Q5 | Which fingerprint is canonical in 1.0 (D5)? | Tech lead and product owner |
| Q6 | Should host approval extend to storage and cache (D9)? | Tech lead and product owner |
| Q7 | The payload policy in SIT (D3)? | Product owner |
| Q8 | Should a `data-mfe-id` DOM lookup count as `exact` for delegated events? | Tech lead |
| Q9 | ~~Per-listener epoch tagging for the remount case (Review 2, B2)?~~ Closed after review 3: tracked listener handles carry their epoch, so no wrapping is needed. | Tech lead |
| Q10 | `vendorAllowlist` is accepted and validated but not yet enforced. Vendor writes are already never blamed on an MFE (D24); enforcing it would also silence their unattributed Info findings. | Tech lead |

## Consequences

- Stored 0.5.0 artifacts still load: the snapshot stays version 2, and every new field is optional.
- Remote manifests that list a window global under `approved.write` now get an Info `pending-review` finding until the host grants it. The sandbox host shows the grant shape in `examples/mf-sandbox/host/src/bootstrap.ts`.
- Code that called host controls through `window.__CROSSHAIRS__` must use the object `boot()` returns.
- A second runtime copy's `boot()` now returns `null` instead of the page facade (review 3).
- SIT stores keys and types only unless the tab or host opts in to previews (D3, review 3).
- `crosshairs report` rows have no `status`; they carry `seenInLatestSession`, `lastSeenBuildId` and `latestBuildId`. `diff`'s `resolvedViolations` is now `notSeenInB` (review 3, Stephanie's decision: status lives in Jira).
- `zombie-write` findings past T_grace now report `recovered` instead of `exact`/`inherited`.

## Proof

`bash scripts/proof-stage1.sh` writes the raw outputs to `docs/proof/stage1/` on your machine. They aren't committed, because they hold local paths and session ids from the machine that ran them, and `.gitignore` excludes the folder. The Proof workflow in `.github/workflows/proof.yml` runs the script on every pull request and push to main, and keeps the outputs as a build artifact. The script writes:

- `metrics.json`: Experiment 1, which covers:
  - attribution accuracy
  - p50/p99 overhead per call
  - heap over 100 route cycles with and without Crosshairs
  - the size of every collector store
  - gzip bundle delta
- `exp2.json`: Experiment 2.
- One file per proof-matrix gate output: typecheck, build, bundle, unit and invariant tests, Playwright.


## Review 3 outcome

Review 3 (fresh-context auditor on `006f482`) returned **BLOCK** with 1 P0 and 5 P1. Each is fixed with a regression test in `packages/runtime/test/review3.test.ts` that fails before its fix. The final check was a targeted re-test of these findings only, as Stephanie asked: the auditor's own probes re-run on the fixed code, plus the new tests. No fourth full review was run.

| Finding | Outcome | Re-test result | Where |
|---|---|---|---|
| P0: manifest globs built a backtracking regex; `*a*…*b` hung for minutes and another remote's `multiWriter` slowed every declared write | Fixed: linear two-pointer matcher | Pathological pattern 190 s → under 1 ms; declared write with a hostile `multiWriter` 1081 ms → 4 ms | `ids.ts` `matchResource` |
| P1: storm fold returned another resource's event, so violations, ledger and fingerprints carried the wrong symbol | Fixed: folds only same resource, MFE and function; other events keep their own attribution, unrecorded and counted as coalesced | Rare write's violation names its own symbol, file and line; cross-MFE clobber names the clobbering writer | `collector.ts` `record()` |
| P1 (A3/A4): a runtime registration with a new `buildId` replaced the MFE's manifest, team and build, and could skew it into noop | Fixed (D27) | Unseen build refused, victim's findings kept, no skew suppression. Squat with a matching build: refused when it disagrees with the stamp, otherwise reported as `manifestContested` | `registerManifestUnsafe` |
| P1: a second runtime copy got the facade cast as the collector; host calls threw and its options were dropped silently | Fixed: returns `null`, honours `enabled: false` and kill switch, records ignored options | `boot()` returns null; ignored options in console and `coverage.limitations` | `index.ts` `boot()` |
| P1 (D3): SIT previews carried names, phone numbers and IDs out of the page | Fixed by Stephanie's decision: SIT keys and types only, tab or host opt-in | No values in the SIT snapshot; follow-up fix: shape previews now scrub key names too (found by the re-test) | D3, `redact.ts` |
| P1 (Q9): a listener leaked before a remount was `exact` in the new epoch | Fixed: runs in its ended epoch as `recovered`, raising `zombie-write` | Leaked listener → epoch 1, recovered, zombie; fresh listener → epoch 2, exact | wrapFn |

P2s fixed: key scrubbing for subKeys and shapes (UUIDs, phone numbers, long digit runs), kill path (no wrapping, stamping or queueing after a kill), pre-boot queue restored when install fails, facade calls never throw into page code, `watchGlobal` skips accessor and read-only globals, caps on profiler, CSS variables and baseline globals.

P2s left open, as documented limits:

- **B4, one MFE mounted in two slots:** one active epoch per MFE, so the first instance's handles can read as `retained-handle` and its handler as the second epoch. Fixing it needs epochs per mount instance. Owner: tech lead.
- **dualInstance by URL:** the same build loaded twice under two URLs is not detected (two builds of one MFE are).
- **Facade breadth:** `mount`, `unmount` and `logout` stay on the page facade because the adapters and the sandbox host call them; any MFE can therefore call them for another MFE.
- **Experiment 1 coverage:** still 7 synchronous cases; storm, async and unknown cases are covered by unit tests, not by the browser experiment.

Also changed after review 3 (Stephanie's decision): the CLI never marks findings `resolved` or `quiet`; it reports first and last seen, the last-seen and latest writer build, and whether the finding is in the writer's latest session. Status is set by people in Jira.

**Proof on the final commit.** Typecheck, build, unit tests (217) and Experiment 2 were re-run on the final commit. The browser gates (Playwright SIT and gating, the off build, Experiment 1 and the bundle-size table) could not run on this machine, because browser downloads are blocked here; their outputs came from the `006a169` run. Re-run `bash scripts/proof-stage1.sh` where Chromium is available before merging.
