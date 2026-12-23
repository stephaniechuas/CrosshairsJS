# CLI

`@crosshairsjs/cli` reads the `.crosshairs/` store and answers offline. Install it in the workspace, then run it as `npx crosshairs`. Outside a workspace that has it, run `npx @crosshairsjs/cli`. A bare `npx crosshairs` asks the npm registry for a package named `crosshairs`, which is not CrosshairsJS.

The [example output](/examples) shows what most commands print.

No command calls an LLM or sends data anywhere, except `request`, which reads from a sink that you name.

## Per incident

| Command | Output |
|---|---|
| `incident [latest\|<id>]` | The frozen first-error incident, with its `causalityStatus` and the last events before the error. |
| `explain [latest\|<id>] [--ticket]` | What happened, who wrote the value, who crashed, and where to fix, with file and line. `--ticket` prints a ticket. |
| `explain --cards` | The current Yellow and Info cards, when nothing crashed. |
| `coverage [latest\|<id>]` | Why attribution failed for the incident, by cause. |
| `tail [-n N]` | The last N trail events, with the count of evicted and lost events. |
| `impact <target> [--depth N] [--no-ownership]` | The readers and writers around a resource, function, or micro-frontend. Depth 2 by default, 6 at most. |
| `map [--mfe-registry]` | Which micro-frontend reads and writes each resource, and which resources have several writers. With `--mfe-registry`, it also lists every micro-frontend in the runtime's registries, including ones that touched nothing shared, and where the runtime saw each one. |

## Across sessions

| Command | Output |
|---|---|
| `report [--all] [--writer M] [--team T] [--rule R] [--ticket]` | Findings across every stored session, one row per fingerprint, grouped by team. `--all` adds `correlated` Red records and `observe` rules. |
| `compliance` | Remotes that are unstamped or stale, missing manifests, and seams that aren't fully active. |
| `incidents [--writer M] [--victim M] [--status S] [--journey J]` | The incidents, filtered. |
| `journey <journeyId>` | Everything recorded under one journey, across sessions. |
| `diff <a.json> <b.json>` | New writers, new findings, findings not seen in `b`, new remotes, and build changes. |
| `status [--session <id>]` | The collector health report at session start and latest, and the registries. |
| `dashboard [--out file.html]` | A static, read-only HTML dashboard from the same data as `report`, `compliance`, and `incidents`. Micro-frontend names link to the `repository` in each manifest, read from `--manifests` (default `.`) and from the manifests the runtime saw. |
| `artifacts [--mfe M] [--since-epoch N] [--route-epoch N] [--fingerprint F] [--limit N]` | The redacted per-finding artifacts, ordered by fingerprint. `--limit` is 50 by default and 512 at most. |

## For micro-frontend teams

| Command | Output |
|---|---|
| `init --mfe M --team T [--repository URL] [--host] [--force]` | Writes `crosshairs.manifest.json` and prints the build plugin setup. `repository` comes from `--repository`, the micro-frontend's `package.json`, or the git `origin` remote. |
| `doctor [--mfe M] [--dist dir]` | Checks the manifest, the stamps in the build output, and the plugin version. Fails when the manifest has no `repository`. |
| `manifest --check [--mfe M]` | Checks the observed reads and writes against `approved.read` and `approved.write`. |

## Hosted SIT and UAT

| Command | Output |
|---|---|
| `request --from <sink URL> [--header "Name: value"]` | Copies the store that a sink serves into `--dir`. `--header` can repeat, and `--header @file` reads one header per line. `CROSSHAIRS_TOKEN`, if set, goes as `Authorization: Bearer <token>`. Headers go only over HTTPS, or over HTTP to `localhost`. |
| `reset --yes` | Deletes the artifacts in `--dir`. |

## Options

| Option | Description |
|---|---|
| `--dir <path>` | The store folder. The default is `./.crosshairs`. |
| `--json` | JSON output, `cliSchemaVersion 2`. `explain --json` follows `schemas/explain.schema.json`. Every other command follows `schemas/cli.schema.json`. |
| `--manifests <dir>` | Where to look for `crosshairs.manifest.json` files. The default is the current folder. |
| `--strict` | Exit with `5` when the evidence is degraded. |
| `--no-also-affected` | `explain` only. Leaves out readers that haven't failed yet. |
| `--no-ownership` | `impact` only. Leaves out the edges from a micro-frontend to everything it owns. |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Done. |
| `1` | No artifact found, or `impact` matched nothing. |
| `2` | A usage error, or a missing confirmation such as `reset --yes`. |
| `3` | `explain` found an incident whose `causalityStatus` is `unknown`. |
| `4` | A check failed: `manifest --check` or `doctor`. |
| `5` | The evidence is degraded and `--strict` was passed. |

## Report fields

`report` states what it observed. It never decides whether a finding is fixed.

| Field | Meaning |
|---|---|
| `firstSeen`, `lastSeen` | The session and sequence where the finding was first and last recorded. |
| `sessions`, `occurrences` | The number of stored sessions with the finding, and the total count. |
| `lastSeenBuildId` | The writer's `buildId` in the session where the finding was last seen. |
| `latestBuildId` | The writer's `buildId` in its newest stored session. |
| `seenInLatestSession` | Whether the finding is in the writer's newest stored session. |

## Older artifacts

The CLI migrates 0.2.0 artifacts, `schemaVersion 1`, as it reads them. It refuses an artifact with a newer schema and prints a message.

## How `explain` works

`explain` uses no LLM. Every sentence is a template that `explain` fills from the incident, `latest.json`, and the `crosshairs.manifest.json` files that it finds. The same incident always gives the same output, offline, and `explain` sends nothing anywhere.

- **What happened:** depends on `causalityStatus`. Confirmed names the write and says the victim read it in the same chain of calls. Correlated says the write came first but was never read, so it may be unrelated. Unknown blames nobody and lists the last events before the error.
- **Shape change:** when the recorded before and after values are JSON, explain says when a value changed type at the clobbered subkey, for example from an object to a string. It says nothing when the preview was truncated or the compared part was redacted.
- **Fixes:** each governance rule maps to fixed patterns, such as keeping the previous shape, moving to the writer's own key, or scoping a selector. Diff lines show the recorded write and a filled-in alternative; explain never invents values the artifacts don't contain.
- **Lines:** the line is where the wrapped function starts, as stamped by the build plugin, not the exact statement.

For a written code change, pass `explain --json` to a model of your choice. CrosshairsJS never calls one.

## Example outputs

The examples below are fixed: they run against fixtures committed in `packages/cli/test/fixtures` (recorded with 0.2.0 and migrated as they are read), so the output is the same on every run, and `scripts/update-cli-readme-examples.mjs --check` fails when it drifts. All are real output. Each example shows the exact command, with `--dir` pointing at a fixture, so running it from `examples/mf-sandbox` gives the same output. In your own app, leave `--dir` out to read `.crosshairs/`.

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
