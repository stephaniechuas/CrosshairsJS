# @crosshairsjs/cli

The CrosshairsJS CLI. It reads the `.crosshairs/` store and answers, offline: what broke and why (`explain`), who owns a resource (`impact`, `map`), what each team should fix across many sessions (`report`, `compliance`, `dashboard`), and whether a team's build and manifest are set up right (`init`, `doctor`, `manifest --check`). Every command has `--json` (`cliSchemaVersion 2`, `schemas/cli.schema.json`).

Part of [CrosshairsJS](../../README.md). Version 0.5.0. No command calls an LLM or sends anything anywhere, except `request`, which reads from a sink that you name.

## Install

```sh
npm i -D @crosshairsjs/cli
```

Install it in the workspace first. `npx crosshairs` runs the `crosshairs` binary from this package only when the package is installed in that workspace; anywhere else, npx looks on the npm registry for a package named `crosshairs`, which is not this CLI. Without installing, use the scoped name, for example `npx @crosshairsjs/cli report`.

## Commands

Run these from the workspace that holds `.crosshairs/`, or pass `--dir`.

| Command | What it answers |
|---|---|
| `npx crosshairs incident [latest\|<id>]` | The frozen first-error incident, with `causalityStatus` and the last events before the freeze. |
| `npx crosshairs explain [latest\|<id>] [--ticket]` | What happened, who caused it, who broke, and where to fix, with file and line. `--ticket` prints a paste-ready ticket. |
| `npx crosshairs explain --cards` | The current Yellow and Info cards, when nothing has crashed. |
| `npx crosshairs coverage [latest\|<id>]` | Why attribution failed for an incident (untagged MFE, async boundary, Zone, third-party script, stylesheet), using that incident's own session. |
| `npx crosshairs tail [-n N]` | The last N trail events, with ring truncation and loss. |
| `npx crosshairs impact <target> [--depth N] [--no-ownership]` | The seam graph around a resource, function or MFE (depth 2 by default, capped at 6). |
| `npx crosshairs map` | Which MFE reads and writes which resource, and which resources have several writers. |
| `npx crosshairs report [--all] [--writer M] [--team T] [--rule R] [--ticket]` | Findings across every stored session, one row per fingerprint, grouped by team (requests waiting for the host are counted as pending approval, not as findings), with first and last seen, the writer build it was last seen on, and whether it is in the writer's latest session. |
| `npx crosshairs report --scenario <id> [--run R] [--all]` | One test scenario across runs, from sessions the Playwright fixture tagged: in how many runs each finding appeared, on the first attempt or only on a retry. |
| `npx crosshairs compliance` | Adoption: unstamped or stale remotes, missing manifests, surfaces that aren't fully active. |
| `npx crosshairs incidents [--writer M] [--victim M] [--status S] [--journey J]` | The incident list, filtered. |
| `npx crosshairs journey <journeyId>` | Everything recorded under one journey, across sessions. |
| `npx crosshairs diff <a.json> <b.json>` | New writers, new and no-longer-seen violations, new remotes and build changes between two snapshots (for checking a fix). |
| `npx crosshairs status` | The collector health report (session start and latest) and the registries. |
| `npx crosshairs dashboard [--out file.html]` | A static, read-only fleet dashboard built from the same data as `report`, `compliance` and `incidents`. MFE names link to the `repository` in each manifest. |
| `npx crosshairs check --mfe M` | What one MFE has to fix, cross-team red and amber, drift, approvals and health. Exit 4 only for the MFE's own findings or drift. |
| `npx crosshairs dashboard --mfe M` | The same as a static page, with **Ignore selected**. |
| `npx crosshairs ignore add <fp>... [--mfe M]`, `ignore list` | Note findings in `crosshairs.ignore.json`, and list them. |
| `npx crosshairs manifest --check [--mfe M]` | Do the observed reads and writes match what the manifest declares: `approved.*`, and `globals.*` for window globals? Requests with an empty reason count as rejected (no justification). Declared globals nothing touched are listed with an archive command. |
| `npx crosshairs manifest --check --write --mfe M` | Opt-in: adds `M`'s undeclared reads and writes to its manifest with an empty reason each, and prints the diff. The build rejects each one until the team writes its reason. A global archived within the retention window is put back instead. |
| `npx crosshairs permissions list [--state pending]`, `permissions approve\|deny <key> --mfe M --host-policy file` | For the platform team: every window-global request with its state, and the decision written into the host policy JSON. |
| `npx crosshairs permissions archive\|restore <key> --mfe M`, `permissions prune --mfe M` | Archive a window global the MFE no longer needs, with the date; put it back within 90 days; delete archived entries after that. |
| `npx crosshairs init --mfe M --team T [--repository URL]` | Writes a `crosshairs.manifest.json`, with `repository` from `--repository`, `package.json` or the git origin, and prints the build plugin setup. |
| `npx crosshairs doctor [--mfe M] [--dist dir]` | Checks the manifest, the stamps in the build output and the plugin version. Info lines say when the same manifest was registered more than once, and which federation name the bundle maps to its MFE id. Warns when the manifest has no `repository`. Checks archived globals and their retention window, warns about globals dropped since `--base`, and with `--host-policy` lists dormant host grants. |
| `npx crosshairs request --from <sink URL> [--header "Name: value"]` | Copies the store that a sink serves into `--dir` for offline queries. Sends `CROSSHAIRS_TOKEN`, if set, as a bearer token. |
| `npx crosshairs reset --yes` | Deletes the artifacts in `--dir`. |

### Report facts, not status

`report` states what was observed and never decides whether a finding is fixed. That is set by people in your tracker (such as Jira), because a finding missing from a new build may just not have been exercised.

| Field | Meaning |
|---|---|
| `firstSeen`, `lastSeen` | The session and sequence where the finding was first and last recorded. |
| `sessions`, `occurrences` | How many stored sessions it appears in, and how many times in all. |
| `lastSeenBuildId` | The writer's `buildId` in the session where it was last seen. |
| `latestBuildId` | The writer's `buildId` in its newest stored session. |
| `seenInLatestSession` | Whether it appears in the writer's newest stored session. |
| `pendingApproval` | Whether it is only a window-global request that the host hasn't decided yet. Counted per team as `pendingApproval`, not as a finding. |

`diff a.json b.json` lists findings that are in `a` and not seen in `b` as `notSeenInB`, which is also not a fix.

A causal-chain finding belongs to the MFE that wrote the value, not the one that crashed: it is fingerprinted, escalated and reported under the writer, with the writer's fix location.

### Options

| Option | Description |
|---|---|
| `--dir <path>` | Read or reset artifacts here instead of `.crosshairs/`. |
| `--json` | Machine-readable output, `cliSchemaVersion 2`. `explain --json` follows `schemas/explain.schema.json`; every other command follows `schemas/cli.schema.json`. |
| `--manifests <dir>` | Where to look for `crosshairs.manifest.json` files (default: the current directory). |
| `--strict` | Exit 5 when the evidence is degraded (drops, sink failures, too much unknown attribution). |
| `--no-ownership` | `impact` only: skip the edges from an MFE to everything it owns. |
| `--no-also-affected` | `explain` only: leave out other readers that haven't failed yet. |

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Done. |
| `1` | No artifact found, or `impact` matched nothing. |
| `2` | Usage error, or a confirmation such as `reset --yes` is missing. |
| `3` | `explain` found an incident whose `causalityStatus` is `unknown`. |
| `4` | A check failed (`manifest --check`, `doctor`). |
| `5` | The evidence is degraded and `--strict` was passed. |

Artifacts from 0.2.0 (`schemaVersion 1`) are migrated as they are read; a newer schema than the CLI knows is refused with a message rather than misread.

## How explain works

`explain` is deterministic and uses no LLM. Every sentence is a template filled only from the incident, `latest.json` and any `crosshairs.manifest.json` files it finds, so the same incident always gives the same output, offline, and nothing is sent anywhere.

- **What happened:** depends on `causalityStatus`. Confirmed names the write and says the victim read it in the same chain of calls. Correlated says the write came first but was never read, so it may be unrelated. Unknown blames nobody and lists the last events before the error.
- **Shape change:** when the recorded before and after values are JSON, explain says when a value changed type at the clobbered subkey, for example from an object to a string. It says nothing when the preview was truncated or the compared part was redacted.
- **Fixes:** each governance rule maps to fixed patterns, such as keeping the previous shape, moving to the writer's own key, or scoping a selector. Diff lines show the recorded write and a filled-in alternative; explain never invents values the artifacts don't contain.
- **Lines:** the line is where the wrapped function starts, as stamped by the build plugin, not the exact statement.

If you want a written code change, pass `explain --json` to a model of your choice. Crosshairs itself never calls one.

## Live session examples

These are real outputs from `examples/mf-sandbox/tests/tools/live-examples.spec.ts`: three sessions in Chromium against the sandbox (two tabs on the `checkout` journey where the Cart remote overwrote `shared:prefs` and Checkout crashed, and one `browse` session where the Wishlist remote overwrote Cart's keys and a remote built without the plugin loaded), persisted by the dev middleware, then each command run on the store. Session ids and times change on every run. Re-record with:

```sh
cd examples/mf-sandbox && LIVE_EXAMPLES=1 npx playwright test --project=tools tests/tools/live-examples.spec.ts
node ../../scripts/update-readme-live.mjs
```

### Fleet report

<!-- live:report -->
```text
$ npx crosshairs report
Violation report · 9 finding(s) by fingerprint
Scope: 3 session(s) · 2 incident(s)

By team
  team-cart            3 finding(s)  red 1 · yellow 2 · info 0  (remote-react)
  team-wishlist        4 finding(s)  red 0 · yellow 3 · info 1  (remote-wishlist)
  team-checkout        1 finding(s)  red 0 · yellow 1 · info 0  (remote-angular)
  team-platform        1 finding(s)  red 0 · yellow 1 · info 0  (remote-legacy)

Findings
  RED    causal-chain         storage::local::shared:prefs
         fp-aecfe453115a · not in latest session · remote-react (team-cart) · 2x in 2 session(s) · incidents inc-0045-1be9d91e, inc-0045-9f39686f
         fix at src/Cart.tsx:29 (Cart.savePrefsUsd) · confidence exact
  YELLOW cross-mfe-clobber    storage::local::shared:prefs [currency]
         fp-e72c0f7bc229 · not in latest session · remote-react (team-cart) · 2x in 2 session(s) · incidents inc-0045-1be9d91e, inc-0045-9f39686f
         fix at src/Cart.tsx:29 (Cart.savePrefsUsd) · confidence exact
  YELLOW css-var-collision    css-var::--brand-color
         fp-15f2fef416a6 · in latest session · remote-react (team-cart) · 3x in 3 session(s)
         fix at (no function on the stack) · confidence unknown
  YELLOW css-selector-bleed   css-rule::remote-angular::button
         fp-f6fcfb97153a · in latest session · remote-angular (team-checkout) · 3x in 3 session(s)
         fix at (no function on the stack) · confidence inherited
  YELLOW undeclared-write     win::__CART_COUNT__
         fp-0c3d1e931c37 · in latest session · remote-wishlist (team-wishlist) · 1x in 1 session(s)
         fix at src/Wishlist.tsx:62 (Wishlist.globalOverride) · confidence exact
  YELLOW css-var-collision    css-var::--rr-accent
         fp-1666bd17ca12 · in latest session · remote-wishlist (team-wishlist) · 1x in 1 session(s)
         fix at src/Wishlist.tsx:8 (addStyle) · confidence exact
  YELLOW undeclared-write     storage::local::rr:cart
         fp-347122b0ddf8 · in latest session · remote-wishlist (team-wishlist) · 1x in 1 session(s)
         fix at src/Wishlist.tsx:38 (Wishlist.resetCartCount) · confidence exact
  YELLOW unstamped-remote     remote::remote-legacy
         fp-b075bd3e6f03 · in latest session · remote-legacy (team-platform) · 1x in 1 session(s)
         fix at (no function on the stack) · confidence exact
  INFO   undeclared-read      storage::local::rr:cart
         fp-dc82ec0c8e2e · in latest session · remote-wishlist (team-wishlist) · 1x in 1 session(s)
         fix at src/Wishlist.tsx:4 (readJson) · confidence exact
# exit code 0
```
<!-- /live -->

### Paste-ready ticket for one finding

<!-- live:report-ticket -->
```text
$ npx crosshairs report --ticket --rule cross-mfe-clobber
[Crosshairs] YELLOW cross-mfe-clobber: remote-react on localStorage key "shared:prefs"

Team: team-cart · MFE: remote-react
Violated contract: crosshairs.manifest.json of remote-react: rule cross-mfe-clobber on storage::local::shared:prefs (previous writer remote-angular)
Seen: 2x in 2 session(s); first 2026-12-21T08:54:04.668Z (s-1be9d91ee17f8119), last 2026-12-21T08:54:06.150Z (s-9f39686fda56cabb) on build unknown; not present in the writer's latest session (build unknown)
Incidents: inc-0045-1be9d91e, inc-0045-9f39686f (2 confirmed)
Suggested fix location: src/Cart.tsx:29 (Cart.savePrefsUsd) (attribution exact). How to fix is the owning team's call.
Evidence:
- sessions/s-1be9d91ee17f8119/i-ae0c04c25569b8d7.json (session s-1be9d91ee17f8119, journey checkout, seq 43)
- sessions/s-9f39686fda56cabb/i-be2ed8d3d2d3bba8.json (session s-9f39686fda56cabb, journey checkout, seq 43)
Dedupe key: fp-e72c0f7bc229
Reproduce offline: npx crosshairs report --json | (filter fingerprint fp-e72c0f7bc229); npx crosshairs explain inc-0045-1be9d91e
# exit code 0
```
<!-- /live -->

### Explain one incident

<!-- live:explain -->
```text
$ npx crosshairs explain inc-0045-1be9d91e --manifests .
Incident inc-0045-1be9d91e · TypeError in remote-angular (team-checkout) · causalityStatus: confirmed

What happened
  remote-angular (team-checkout) crashed with TypeError: Cannot read properties of undefined (reading 'toUpperCase') in CheckoutComponent.computeTotal.
  remote-react (team-cart) wrote localStorage key "shared:prefs" 55 ms earlier: currency changed from an object with code, symbol to the string "USD".
  remote-angular then read that value in the same chain of calls.

Who did it
  remote-react (team-cart) · src/Cart.tsx#Cart.savePrefsUsd, function at line 29 · confidence exact
  Card: YELLOW cross-mfe-clobber on storage::local::shared:prefs, subkey currency

Who broke
  remote-angular (team-checkout) · src/checkout.component.ts#CheckoutComponent.computeTotal, function at line 48 · confidence exact

Suggested fix, owner team-cart
  Keep the shape remote-angular wrote: write currency as an object with code, symbol, not the string "USD".
    - localStorage.setItem('shared:prefs', '{"currency":"USD","locale":"en-SG"}')
    + localStorage.setItem('shared:prefs', '<same value with currency as an object with code, symbol>')
  Or keep remote-react's value in its own localStorage key "rr:prefs" and stop writing localStorage key "shared:prefs".
    - localStorage.setItem('shared:prefs', '{"currency":"USD","locale":"en-SG"}')
    + localStorage.setItem('rr:prefs', '{"currency":"USD","locale":"en-SG"}')

Hardening (optional), owner team-checkout
  Check that currency is an object with code, symbol before using it, and fall back when it isn't.

Also affected (not failed yet)
  remote-wishlist · readJson also reads localStorage key "shared:prefs"

Coverage
  storage=active cacheStorage=active windowGlobals=partial css=active asyncContext=partial crossOriginFrames=partial
  Property-style Storage access (localStorage.key = value) bypasses Storage.prototype and is not observed.
  Native async/await continuations are not instrumented; writes after an await report attributionConfidence "unknown".
# exit code 0
```
<!-- /live -->

### Explain as a ticket

<!-- live:explain-ticket -->
```text
$ npx crosshairs explain inc-0045-1be9d91e --ticket --manifests .
[Crosshairs] Confirmed cause of TypeError in remote-angular: remote-react cross-mfe-clobber on localStorage key "shared:prefs"

Team: team-cart
What happened: remote-angular (team-checkout) crashed with TypeError: Cannot read properties of undefined (reading 'toUpperCase') in CheckoutComponent.computeTotal. remote-react (team-cart) wrote localStorage key "shared:prefs" 55 ms earlier: currency changed from an object with code, symbol to the string "USD". remote-angular then read that value in the same chain of calls.
Violated contract: crosshairs.manifest.json of remote-react: cross-mfe-clobber on storage::local::shared:prefs (sub-key currency)
Suggested fix location: src/Cart.tsx:29 (Cart.savePrefsUsd). How to fix is the owning team's call.
Option: Keep the shape remote-angular wrote: write currency as an object with code, symbol, not the string "USD".
Option: Or keep remote-react's value in its own localStorage key "rr:prefs" and stop writing localStorage key "shared:prefs".
Evidence:
- incidents/inc-0045-1be9d91e.json (session s-1be9d91ee17f8119, journey checkout)
Dedupe key: fp-018818cd33ee
Reproduce offline: npx crosshairs explain inc-0045-1be9d91e
# exit code 0
```
<!-- /live -->

### Coverage for that incident

<!-- live:coverage -->
```text
$ npx crosshairs coverage inc-0045-1be9d91e
Coverage for inc-0045-1be9d91e · causalityStatus confirmed · ticket: none
  Attribution worked for inc-0045-1be9d91e (exact); nothing to fix in coverage.

Error attribution: remote-angular · CheckoutComponent.computeTotal · exact

Why events were unattributed
  unattributed-stylesheet × 4: A stylesheet without a data-crosshairs-mfe attribute or a tracked insert defined it.
    Coverage lead: inject the stylesheet through the MFE build (pluginCrosshairs tags it).
# exit code 0
```
<!-- /live -->

### Incidents by writer, and one journey

<!-- live:incidents -->
```text
$ npx crosshairs incidents --writer remote-react
inc-0045-1be9d91e confirmed  writer=remote-react victim=remote-angular journey=checkout · TypeError: Cannot read properties of undefined (reading 'toUpperCase')
inc-0045-9f39686f confirmed  writer=remote-react victim=remote-angular journey=checkout · TypeError: Cannot read properties of undefined (reading 'toUpperCase')
# exit code 0
```
<!-- /live -->

<!-- live:journey -->
```text
$ npx crosshairs journey checkout
Journey checkout · 2 session(s) · 2 incident(s) · 92 trail event(s)
  inc-0045-1be9d91e confirmed  TypeError: Cannot read properties of undefined (reading 'toUpperCase')
  inc-0045-9f39686f confirmed  TypeError: Cannot read properties of undefined (reading 'toUpperCase')

Findings
  RED    causal-chain         storage::local::shared:prefs · remote-react · fp-aecfe453115a
  YELLOW cross-mfe-clobber    storage::local::shared:prefs · remote-react · fp-e72c0f7bc229
  YELLOW css-var-collision    css-var::--brand-color · remote-react · fp-15f2fef416a6
  YELLOW css-selector-bleed   css-rule::remote-angular::button · remote-angular · fp-f6fcfb97153a
# exit code 0
```
<!-- /live -->

### Diff before and after

<!-- live:diff -->
```text
$ npx crosshairs diff session-a.json session-b.json
Diff s-1be9d91ee17f8119#46 -> s-97b687f2fc3b3898#61

New writers
  css-var::--rr-accent: remote-wishlist
  storage::local::rr:cart: remote-wishlist
  win::__CART_COUNT__: remote-wishlist

New violations
  + YELLOW undeclared-write win::__CART_COUNT__ (remote-wishlist) fp-0c3d1e931c37
  + YELLOW css-var-collision css-var::--rr-accent (remote-wishlist) fp-1666bd17ca12
  + YELLOW undeclared-write storage::local::rr:cart (remote-wishlist) fp-347122b0ddf8
  + YELLOW unstamped-remote remote::remote-legacy (remote-legacy) fp-b075bd3e6f03
  + INFO undeclared-read storage::local::rr:cart (remote-wishlist) fp-dc82ec0c8e2e

No longer seen
  - RED causal-chain storage::local::shared:prefs (remote-react) fp-aecfe453115a
  - YELLOW cross-mfe-clobber storage::local::shared:prefs (remote-react) fp-e72c0f7bc229

New remotes: remote-legacy
# exit code 0
```
<!-- /live -->

### Ownership map and the last events

<!-- live:map -->
```text
$ npx crosshairs map
Ownership map · s-97b687f2fc3b3898

host (team-platform, build host-2026.12.20)
  writes:     css-var::--brand-color, css-var::--surface, message::MessagePort, win::__SHARED_THEME__

remote-angular (team-checkout, build unknown)
  writes:     css-rule::remote-angular::button, css-var::--ra-accent, storage::local::shared:prefs
  reads:      storage::local::shared:prefs

remote-react (team-cart, build unknown)
  writes:     css-var::--brand-color, css-var::--rr-accent, message::MessagePort
  reads:      storage::local::shared:prefs

remote-wishlist (team-wishlist, build wl-2026.12.20)
  writes:     css-var::--rr-accent, message::MessagePort, storage::local::rr:cart, win::__CART_COUNT__
  reads:      storage::local::rr:cart, storage::local::shared:prefs, storage::local::wl:items

Contested (several writers)
  css-var::--brand-color: host, remote-react
  css-var::--rr-accent: remote-react, remote-wishlist
# exit code 0
```
<!-- /live -->

<!-- live:tail -->
```text
$ npx crosshairs tail -n 8
Last 8 of 61 held events (ring capacity 200)
  #54 remote.loaded remote::remote-legacy mfe=remote-legacy unknown
  #55 remote.init remote::remote-legacy mfe=remote-legacy unknown
  #56 remote.get remote::remote-legacy mfe=remote-legacy unknown
  #57 message.send message::MessagePort mfe=? unknown after=null
  #58 storage.read storage::local::shared:prefs mfe=? unknown(untagged-mfe) after={"currency":{"code":"SGD","symbol":"S$"},"locale":"en-SG"}
  #59 storage.write storage::local::legacy:seen mfe=? unknown(untagged-mfe) after=60
  #60 storage.write storage::local::shared:prefs mfe=? unknown(untagged-mfe) after={"currency":{"code":"SGD","symbol":"S$"},"locale":"en-SG","banner":"legacy"}
  #61 remote.unstamped remote::remote-legacy mfe=remote-legacy exact [yellow:unstamped-remote]
# exit code 0
```
<!-- /live -->

### Manifest check for one team

<!-- live:manifest-check -->
```text
$ npx crosshairs manifest --check --mfe remote-wishlist --manifests .
Manifest check · MISMATCH · Scope: 3 session(s) · 2 incident(s)

remote-wishlist (team-wishlist): does not match · observed 3 read(s), 3 write(s)
  undeclared write: css-var::--rr-accent  -> add to approved.write or stop writing CSS variable --rr-accent
  undeclared write: storage::local::rr:cart  -> add to approved.write or stop writing localStorage key "rr:cart"
  undeclared write: win::__CART_COUNT__  -> add to approved.write or stop writing window.__CART_COUNT__
  undeclared read:  storage::local::rr:cart  -> add to approved.read
  not observed:     cache::wl-images::* (approved but unused in these artifacts)
  not observed:     css-var::--wl-* (approved but unused in these artifacts)
  not observed:     win::__WISHLIST_COUNT__ (approved but unused in these artifacts)
# exit code 4
```
<!-- /live -->

### Collector health

<!-- live:status -->
```text
$ npx crosshairs status
Session s-97b687f2fc3b3898 · journey browse · instance i-1deedb6089ba7a6d (load 1) · sit · runtime 0.5.0 · seq 61
Start: boot installed (pre-mount)
  hooks: 31 installed
  dropped 0 (ring 0, queue 0, redaction 0) · queue 0/8
  unknown attribution 0/0 (0%)
  hook p50 0ms / p95 0ms (budget 0.5/3) · memory 1086B of 1000000B
  sink dev (enabled): 0 failed attempt(s), 0 undelivered
Latest: boot installed (pre-mount)
  hooks: 26 installed, 5 zone-chained
    zone-chained: Promise.then, queueMicrotask, requestAnimationFrame, setInterval, setTimeout
  dropped 0 (ring 0, queue 0, redaction 0) · queue 0/8
  unknown attribution 8/21 (38.1%): async-boundary 1, unattributed-stylesheet 4, untagged-mfe 3
  hook p50 0ms / p95 0.5ms (budget 0.5/3) · memory 74164B of 1000000B
  sink dev (enabled): 0 failed attempt(s), 0 undelivered
  redaction removed/truncated: record 0/2

Registries v1: 4 stamped MFE(s), 4 manifest(s), 1 sink(s), 2 adapter(s), policy builtin, redaction builtin
# exit code 0
```
<!-- /live -->

### Dashboard

<!-- live:dashboard -->
```text
$ npx crosshairs dashboard
Wrote ./.crosshairs/dashboard.html (3 session(s), 2 incident(s)).
# exit code 0
```
<!-- /live -->

![Fleet dashboard from the live sessions](../../docs/examples/live/dashboard.png)

## Example outputs

The examples below are fixed: they run against fixtures committed in `packages/cli/test/fixtures` (recorded with 0.2.0 and migrated as they are read), so the output is the same on every run and `scripts/update-cli-readme-examples.mjs --check` fails when it drifts. All are real output. Each example shows the exact command, with `--dir` pointing at a fixture, so running it from `examples/mf-sandbox` gives the same output. In your own app, leave `--dir` out to read `.crosshairs/`.

| Command | Availability | Example output |
|---|---|---|
| `npx crosshairs impact storage::local::shared:prefs --depth 10` | Available since 0.1.0 | [Impact example](#impact-example) |
| `npx crosshairs impact storage::local::shared:prefs --depth 10 --no-ownership` | Available since 0.2.0 | [Impact without ownership](#impact-without-ownership) |
| `npx crosshairs explain latest` | Available since 0.2.0 | [Explain example](#explain-example) |
| `npx crosshairs explain latest --json` | Available since 0.2.0 | [Explain JSON example](#explain-json-example) |
| `npx crosshairs explain --cards` | Available since 0.2.0 | [Cards example](#cards-example) |

### Impact example

From depth 2 down, impact follows MFE ownership, so it also lists what each MFE owns, such as its CSS variables. Use `--no-ownership` to keep to what touches the target.

Command, run from `examples/mf-sandbox`:

```sh
npx crosshairs impact storage::local::shared:prefs --depth 10 --dir ../../packages/cli/test/fixtures/confirmed-clobber
```

Output:

```text
Impact of storage::local::shared:prefs (depth 6, capped at 6: asked 10)
- [resource] storage::local::shared:prefs
  - [mfe] mfe::remote-angular  <- wrote (reverse) storage::local::shared:prefs
  - [mfe] mfe::remote-react  <- wrote (reverse) storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.computeTotal  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.ngOnInit  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.resetPrefs  <- writes (reverse) storage::local::shared:prefs
  - [function] remote-react::src/Cart.tsx#Cart.savePrefsUsd  <- writes (reverse) storage::local::shared:prefs
  - [function] remote-react::src/Cart.tsx#readPrefs  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-wishlist::src/Wishlist.tsx#readJson  <- reads (reverse) storage::local::shared:prefs
    - [resource] css-rule::remote-angular::button  <- writes mfe::remote-angular
    - [resource] css-var::--brand-color  <- writes mfe::remote-react
    - [resource] css-var::--ra-accent  <- writes mfe::remote-angular
    - [resource] css-var::--rr-accent  <- writes mfe::remote-react
    - [mfe] mfe::remote-wishlist  <- owns (reverse) remote-wishlist::src/Wishlist.tsx#readJson
    - [function] remote-react::src/mount.tsx#mount  <- owns mfe::remote-react
    - [resource] remote::remote-angular  <- writes mfe::remote-angular
    - [resource] remote::remote-react  <- writes mfe::remote-react
    - [resource] storage::local::wl:items  <- reads remote-wishlist::src/Wishlist.tsx#readJson
      - [resource] message::MessagePort  <- writes remote-react::src/mount.tsx#mount
      - [mfe] mfe::host  <- writes (reverse) css-var::--brand-color
      - [function] remote-wishlist::src/mount.tsx#mount  <- owns mfe::remote-wishlist
      - [resource] remote::remote-wishlist  <- writes mfe::remote-wishlist
        - [resource] css-var::--surface  <- writes mfe::host
        - [function] host::src/App.tsx#mountApp  <- owns mfe::host
        - [function] host::src/App.tsx#Shell.useEffect  <- owns mfe::host
        - [resource] win::__SHARED_THEME__  <- wrote mfe::host

Governance cards:
  YELLOW css-selector-bleed   css-rule::remote-angular::button  mfe=remote-angular team=team-checkout fn=(stylesheet) seq=40
  YELLOW css-var-collision    css-var::--brand-color  mfe=remote-react team=team-cart fn=(stylesheet) seq=14
  YELLOW cross-mfe-clobber    storage::local::shared:prefs  mfe=remote-react team=team-cart fn=remote-react::src/Cart.tsx#Cart.savePrefsUsd seq=43
  RED    causal-chain         storage::local::shared:prefs  mfe=remote-angular team=team-checkout fn=remote-angular::src/checkout.component.ts#CheckoutComponent.computeTotal seq=45

Coverage: storage=active cacheStorage=active windowGlobals=partial css=active asyncContext=partial crossOriginFrames=partial
```

### Impact without ownership

A function that reads three or more resources, such as a shared `readJson` helper, is marked `helper` and not expanded.

Command, run from `examples/mf-sandbox`:

```sh
npx crosshairs impact storage::local::shared:prefs --depth 10 --no-ownership --dir ../../packages/cli/test/fixtures/confirmed-clobber
```

Output:

```text
Impact of storage::local::shared:prefs (depth 6, capped at 6: asked 10, ownership edges skipped)
- [resource] storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.computeTotal  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.ngOnInit  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.resetPrefs  <- writes (reverse) storage::local::shared:prefs
  - [function] remote-react::src/Cart.tsx#Cart.savePrefsUsd  <- writes (reverse) storage::local::shared:prefs
  - [function] remote-react::src/Cart.tsx#readPrefs  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-wishlist::src/Wishlist.tsx#readJson  <- reads (reverse) storage::local::shared:prefs
    - [resource] storage::local::wl:items  <- reads remote-wishlist::src/Wishlist.tsx#readJson

Governance cards:
  YELLOW cross-mfe-clobber    storage::local::shared:prefs  mfe=remote-react team=team-cart fn=remote-react::src/Cart.tsx#Cart.savePrefsUsd seq=43
  RED    causal-chain         storage::local::shared:prefs  mfe=remote-angular team=team-checkout fn=remote-angular::src/checkout.component.ts#CheckoutComponent.computeTotal seq=45

Coverage: storage=active cacheStorage=active windowGlobals=partial css=active asyncContext=partial crossOriginFrames=partial
```

### Explain example

Cart saves the currency as the string "USD" over Checkout's `{ code, symbol }` object, and Checkout then crashes calculating the total.

Command, run from `examples/mf-sandbox`:

```sh
npx crosshairs explain latest --dir ../../packages/cli/test/fixtures/confirmed-clobber
```

Output:

```text
Incident inc-0045 · TypeError in remote-angular (team-checkout) · causalityStatus: confirmed

What happened
  remote-angular (team-checkout) crashed with TypeError: Cannot read properties of undefined (reading 'toUpperCase') in CheckoutComponent.computeTotal.
  remote-react (team-cart) wrote localStorage key "shared:prefs" 188 ms earlier: currency changed from an object with code, symbol to the string "USD".
  remote-angular then read that value in the same chain of calls.

Who did it
  remote-react (team-cart) · src/Cart.tsx#Cart.savePrefsUsd, function at line 29 · confidence exact
  Card: YELLOW cross-mfe-clobber on storage::local::shared:prefs, subkey currency

Who broke
  remote-angular (team-checkout) · src/checkout.component.ts#CheckoutComponent.computeTotal, function at line 48 · confidence exact

Suggested fix, owner team-cart
  Keep the shape remote-angular wrote: write currency as an object with code, symbol, not the string "USD".
    - localStorage.setItem('shared:prefs', '{"currency":"USD","locale":"en-SG"}')
    + localStorage.setItem('shared:prefs', '<same value with currency as an object with code, symbol>')
  Or keep remote-react's value in its own localStorage key "rr:prefs" and stop writing localStorage key "shared:prefs".
    - localStorage.setItem('shared:prefs', '{"currency":"USD","locale":"en-SG"}')
    + localStorage.setItem('rr:prefs', '{"currency":"USD","locale":"en-SG"}')

Hardening (optional), owner team-checkout
  Check that currency is an object with code, symbol before using it, and fall back when it isn't.

Also affected (not failed yet)
  remote-wishlist · readJson also reads localStorage key "shared:prefs"

Coverage
  storage=active cacheStorage=active windowGlobals=partial css=active asyncContext=partial crossOriginFrames=partial
  Property-style Storage access (localStorage.key = value) bypasses Storage.prototype and is not observed.
  Native async/await continuations are not instrumented; writes after an await report attributionConfidence "unknown".
```

### Explain JSON example

The same incident with `--json`. Keys are sorted, and the shape is defined by `schemas/explain.schema.json`. `coverage.limitations` lists every limitation; the top-level `limitations` keeps only the ones that apply to this incident.

Command, run from `examples/mf-sandbox`:

```sh
npx crosshairs explain latest --json --dir ../../packages/cli/test/fixtures/confirmed-clobber
```

Output:

```json
{
  "alsoAffected": [
    {
      "mfe": "remote-wishlist",
      "symbol": "remote-wishlist::src/Wishlist.tsx#readJson"
    }
  ],
  "causalityStatus": "confirmed",
  "cliSchemaVersion": 2,
  "coverage": {
    "asyncContext": "partial",
    "cacheStorage": "active",
    "crossOriginFrames": "partial",
    "css": "active",
    "limitations": [
      "CSS reads are seen only through getPropertyValue on custom properties; class collisions compare plain property values per exact selector.",
      "Cache reads and writes after an await inherit the context of the code that opened that cache (attributionConfidence \"inherited\").",
      "Closed Shadow DOM roots are not inspected (counted only).",
      "MessageChannel, BroadcastChannel and Worker sends are recorded with attribution; receive-side handlers do not inherit the sender context.",
      "Native async/await continuations are not instrumented; writes after an await report attributionConfidence \"unknown\".",
      "Property-style Storage access (localStorage.key = value) bypasses Storage.prototype and is not observed.",
      "Undeclared window globals are detected by checkpoint diff, not at write time; only declared watchGlobals are intercepted.",
      "Zone.js present: ZoneAwarePromise reactions run in Zone's own microtask drain and do not inherit context (reported \"unknown\")."
    ],
    "storage": "active",
    "windowGlobals": "partial"
  },
  "envelope": {
    "instance": {
      "env": "sit",
      "instanceId": "i-legacyaf51e2c2",
      "loadIndex": 1,
      "origin": null,
      "path": null,
      "runtimeVersion": "0.2.0",
      "startedAt": "1970-01-01T00:00:00.000Z",
      "userAgentClass": "unknown"
    },
    "journeyId": "legacy",
    "seq": 45,
    "sessionId": "s-af51e2c25b21bae3"
  },
  "fingerprint": "fp-018818cd33ee",
  "fixes": [
    {
      "diff": [
        "- localStorage.setItem('shared:prefs', '{\"currency\":\"USD\",\"locale\":\"en-SG\"}')",
        "+ localStorage.setItem('shared:prefs', '<same value with currency as an object with code, symbol>')"
      ],
      "kind": "primary",
      "owner": "team-cart",
      "pattern": "keep-shape",
      "rule": "cross-mfe-clobber",
      "text": "Keep the shape remote-angular wrote: write currency as an object with code, symbol, not the string \"USD\"."
    },
    {
      "diff": [
        "- localStorage.setItem('shared:prefs', '{\"currency\":\"USD\",\"locale\":\"en-SG\"}')",
        "+ localStorage.setItem('rr:prefs', '{\"currency\":\"USD\",\"locale\":\"en-SG\"}')"
      ],
      "kind": "primary",
      "owner": "team-cart",
      "pattern": "own-key",
      "rule": "cross-mfe-clobber",
      "text": "Or keep remote-react's value in its own localStorage key \"rr:prefs\" and stop writing localStorage key \"shared:prefs\"."
    },
    {
      "diff": [],
      "kind": "hardening",
      "owner": "team-checkout",
      "pattern": "guard-read",
      "rule": "cross-mfe-clobber",
      "text": "Check that currency is an object with code, symbol before using it, and fall back when it isn't."
    }
  ],
  "incidentId": "inc-0045",
  "kind": "explain",
  "lastEvents": [],
  "limitations": [
    "Property-style Storage access (localStorage.key = value) bypasses Storage.prototype and is not observed.",
    "Native async/await continuations are not instrumented; writes after an await report attributionConfidence \"unknown\"."
  ],
  "shapeChange": {
    "from": "an object with code, symbol",
    "subKey": "currency",
    "to": "the string \"USD\""
  },
  "summary": [
    "remote-angular (team-checkout) crashed with TypeError: Cannot read properties of undefined (reading 'toUpperCase') in CheckoutComponent.computeTotal.",
    "remote-react (team-cart) wrote localStorage key \"shared:prefs\" 188 ms earlier: currency changed from an object with code, symbol to the string \"USD\".",
    "remote-angular then read that value in the same chain of calls."
  ],
  "victim": {
    "attributionConfidence": "exact",
    "error": {
      "message": "Cannot read properties of undefined (reading 'toUpperCase')",
      "name": "TypeError",
      "source": "window.error"
    },
    "file": "src/checkout.component.ts",
    "line": 48,
    "mfe": "remote-angular",
    "ownerTeam": "team-checkout",
    "symbol": "remote-angular::src/checkout.component.ts#CheckoutComponent.computeTotal"
  },
  "writer": {
    "after": "{\"currency\":\"USD\",\"locale\":\"en-SG\"}",
    "attributionConfidence": "exact",
    "before": "{\"currency\":{\"code\":\"SGD\",\"symbol\":\"S$\"},\"locale\":\"en-SG\"}",
    "buildId": null,
    "card": "yellow",
    "file": "src/Cart.tsx",
    "line": 29,
    "mfe": "remote-react",
    "ownerTeam": "team-cart",
    "resource": "storage::local::shared:prefs",
    "rule": "cross-mfe-clobber",
    "subKey": "currency",
    "symbol": "remote-react::src/Cart.tsx#Cart.savePrefsUsd"
  }
}
```

### Cards example

The first two of the nine cards from the planted live check:

Command, run from `examples/mf-sandbox`:

```sh
npx crosshairs explain --cards --dir ../../packages/cli/test/fixtures/cards | head -n 14
```

Output:

```text
9 card(s), Yellow first

YELLOW css-var-collision · css-var::--brand-color
  remote-react (team-cart) redefined CSS variable --brand-color on :root, which host had set (#0057b8 to #e11d48).
  At (stylesheet, no function on the stack) · confidence unknown
  Fix (owner: team-cart): Rename remote-react's variable to --rr-brand-color instead of redefining --brand-color on :root.
    - :root { --brand-color: #e11d48; }
    + :root { --rr-brand-color: #e11d48; }

YELLOW css-selector-bleed · css-rule::remote-angular::button
  remote-angular (team-checkout) added the unscoped selector button, which can style other MFEs.
  At (stylesheet, no function on the stack) · confidence inherited
  Fix (owner: team-checkout): Prefix the selector button with remote-angular's .ra- scope.
```
