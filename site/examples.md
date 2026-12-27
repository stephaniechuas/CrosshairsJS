# Example output

Every block on this page is real output from CrosshairsJS 0.5.0. The sessions were recorded on 21 December 2026 in Chromium, from the sandbox in `examples/mf-sandbox`:

- Two sessions on the `checkout` journey. In each, Cart wrote the string `"USD"` to `shared:prefs` and Checkout crashed reading it.
- One session on the `browse` journey. It loaded the Wishlist remote and a legacy remote that was built without the build plugin.

The CLI commands ran against the store that those three sessions produced. `scripts/update-live-examples.mjs` refreshes every block from a new recording.

## Debug a crash

These commands answer what broke and who caused it. [Find the cause of a crash](/guide/debug-a-crash) shows when to use each one.

### Explain an incident

`explain` names the writer, the crashing code, and a fix for each team.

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

### Print the incident as a ticket

`explain --ticket` gives the same answer as a ticket with a dedupe key.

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

### Show the frozen incident

`incident` shows the first error, its causality, and the last events before it.

<!-- live:incident -->
```text
$ npx crosshairs incident inc-0045-1be9d91e
inc-0045-1be9d91e  TypeError: Cannot read properties of undefined (reading 'toUpperCase')
  session s-1be9d91ee17f8119 · journey checkout · fingerprint fp-018818cd33ee
  source=window.error mfe=remote-angular fn=remote-angular::src/checkout.component.ts#CheckoutComponent.computeTotal component=CheckoutComponent (exact)
  causalityStatus=confirmed card=red enforceable=true
  CONFIRMED: remote-react (team-cart, build unknown) cross-mfe-clobber on storage::local::shared:prefs
    writer fn remote-react::src/Cart.tsx#Cart.savePrefsUsd in Cart at seq 43
    victim remote-angular journey CheckoutComponent read at seq 44

  Last events before freeze:
    #34 lifecycle.detected  mfe=?
    #35 lifecycle.detected  mfe=?
    #36 lifecycle.mount mfe::remote-angular mfe=remote-angular
    #37 storage.read storage::local::shared:prefs mfe=remote-angular after=null
    #38 storage.write storage::local::shared:prefs mfe=remote-angular after={"currency":{"code":"SGD","symbol":"S$"},"locale":"en-SG"}
    #39 css.define css-var::--ra-accent mfe=remote-angular after=#0a7d32
    #40 css.rule css-rule::remote-angular::button mfe=remote-angular [yellow:css-selector-bleed] after=button
    #41 message.send message::MessagePort mfe=host after=null
    #42 storage.read storage::local::shared:prefs mfe=remote-react after={"currency":{"code":"SGD","symbol":"S$"},"locale":"en-SG"}
    #43 storage.write storage::local::shared:prefs mfe=remote-react [yellow:cross-mfe-clobber] after={"currency":"USD","locale":"en-SG"}
    #44 storage.read storage::local::shared:prefs mfe=remote-angular after={"currency":"USD","locale":"en-SG"}
    #45 error.window.error mfe::remote-angular mfe=remote-angular [red:causal-chain] after=TypeError: Cannot read properties of undefined (reading 'toUpperCase')

  Coverage: storage=active cacheStorage=active windowGlobals=partial css=active asyncContext=partial crossOriginFrames=partial
# exit code 0
```
<!-- /live -->

### Check why attribution failed

`coverage` lists each cause of unknown attribution and a lead to fix it.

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

### See who else depends on a resource

`impact` shows the readers and writers around `shared:prefs`, and the cards on them.

<!-- live:impact -->
```text
$ npx crosshairs impact storage::local::shared:prefs --depth 2
Impact of storage::local::shared:prefs (depth 2)
- [resource] storage::local::shared:prefs
  - [mfe] mfe::remote-angular  <- wrote (reverse) storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.ngOnInit  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.resetPrefs  <- writes (reverse) storage::local::shared:prefs
  - [function] remote-react::src/Cart.tsx#readPrefs  <- reads (reverse) storage::local::shared:prefs
  - [function, helper] remote-wishlist::src/Wishlist.tsx#readJson  <- reads (reverse) storage::local::shared:prefs  (shared helper, not expanded)
    - [resource] css-rule::remote-angular::button  <- writes mfe::remote-angular
    - [resource] css-var::--ra-accent  <- writes mfe::remote-angular
    - [mfe] mfe::remote-react  <- owns (reverse) remote-react::src/Cart.tsx#readPrefs
    - [resource] remote::remote-angular  <- writes mfe::remote-angular

Governance cards:
  YELLOW css-selector-bleed   css-rule::remote-angular::button  mfe=remote-angular team=team-checkout fn=(stylesheet) seq=40
  INFO   undeclared-read      storage::local::rr:cart  mfe=remote-wishlist team=team-wishlist fn=remote-wishlist::src/Wishlist.tsx#readJson seq=42
  YELLOW undeclared-write     storage::local::rr:cart  mfe=remote-wishlist team=team-wishlist fn=remote-wishlist::src/Wishlist.tsx#Wishlist.resetCartCount seq=45

Coverage: storage=active cacheStorage=active windowGlobals=partial css=active asyncContext=partial crossOriginFrames=partial
# exit code 0
```
<!-- /live -->

### List the cards when nothing crashed

`explain --cards` explains each Yellow and Info card, with a fix for the owning team. This output shows the first 5 of 7 cards.

<!-- live:explain-cards head=31 -->
```text
$ npx crosshairs explain --cards --manifests .
7 card(s), Yellow first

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

YELLOW undeclared-write · storage::local::rr:cart
  remote-wishlist (team-wishlist) wrote localStorage key "rr:cart", outside the keys its manifest approves (null to {"items":0}).
  At src/Wishlist.tsx#Wishlist.resetCartCount, function at line 38 · confidence exact
  Fix (owner: team-wishlist): Write remote-wishlist's value to its own localStorage key "wl:cart" instead of localStorage key "rr:cart".
    - localStorage.setItem('rr:cart', '{"items":0}')
    + localStorage.setItem('wl:cart', '{"items":0}')

YELLOW undeclared-write · win::__CART_COUNT__
  remote-wishlist (team-wishlist) wrote window.__CART_COUNT__, outside the keys its manifest approves (undefined to 0).
  At src/Wishlist.tsx#Wishlist.globalOverride, function at line 62 · confidence exact
  Fix (owner: team-wishlist): Write to a key in remote-wishlist's approved namespace instead of window.__CART_COUNT__.

YELLOW css-var-collision · css-var::--rr-accent
  remote-wishlist (team-wishlist) redefined CSS variable --rr-accent on :root, which remote-react had set (#fb7185 to #7c3aed).
  At src/Wishlist.tsx#addStyle, function at line 8 · confidence exact
  Fix (owner: team-wishlist): Stop redefining --rr-accent: it carries remote-react's rr prefix. Use a --wl- variable of remote-wishlist's own.
…
```
<!-- /live -->

### Read the last events

`tail` prints the newest events in the trail. These sessions were recorded with an earlier 0.5.0 build, so the output says `ring capacity 200`. The current runtime holds 512 events.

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

### Map who reads and writes what

`map` shows each micro-frontend's reads and writes, and the resources with several writers.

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

The text output is short enough for a coding agent to turn into a diagram. This Mermaid diagram draws the same map.

::: tip How to read the diagram
Solid arrows are writes. Dotted arrows are reads. Thick arrows are writes to a contested resource.
:::

```mermaid
flowchart TB
	subgraph Teams["Ownership map · s-97b687f2fc3b3898"]
		direction LR
		H["host<br/><small>team-platform · host-2026.12.20</small>"]
		RA_N["remote-angular<br/><small>team-checkout · build unknown</small>"]
		RR_N["remote-react<br/><small>team-cart · build unknown</small>"]
		RW_N["remote-wishlist<br/><small>team-wishlist · wl-2026.12.20</small>"]
	end

	subgraph Shared["Shared resources"]
		direction TB
		subgraph Contested["Contested: several writers"]
			direction TB
			BRAND["css-var::--brand-color"]
			RR_ACC["css-var::--rr-accent"]
			BRAND ~~~ RR_ACC
		end
		subgraph Other["Other resources"]
			direction TB
			SURFACE["css-var::--surface"]
			MSG["message::MessagePort"]
			WIN_THEME["win::__SHARED_THEME__"]
			RA_BTN["css-rule::remote-angular::button"]
			RA_ACC["css-var::--ra-accent"]
			PREFS["storage::local::shared:prefs"]
			RR_CART["storage::local::rr:cart"]
			WIN_CART["win::__CART_COUNT__"]
			WL_ITEMS["storage::local::wl:items"]
			SURFACE ~~~ WIN_THEME ~~~ RA_ACC ~~~ RR_CART ~~~ WL_ITEMS
			MSG ~~~ RA_BTN ~~~ PREFS ~~~ WIN_CART
		end
	end

	H ==> BRAND
	H --> SURFACE
	H --> MSG
	H --> WIN_THEME

	RA_N --> RA_BTN
	RA_N --> RA_ACC
	RA_N --> PREFS

	RR_N ==> BRAND
	RR_N ==> RR_ACC
	RR_N --> MSG

	RW_N ==> RR_ACC
	RW_N --> MSG
	RW_N --> RR_CART
	RW_N --> WIN_CART

	RA_N -.-> PREFS
	RR_N -.-> PREFS
	RW_N -.-> RR_CART
	RW_N -.-> PREFS
	RW_N -.-> WL_ITEMS

	classDef team fill:#e3f2fd,stroke:#a8c7fa,color:#0b2a4a
	classDef contested fill:#fde7e9,stroke:#f28b96,stroke-width:1.5px,color:#7a1020
	class H,RA_N,RR_N,RW_N team
	class BRAND,RR_ACC contested
```

`map` counts several writers as contested only on storage, cache, window globals, and CSS. That is why it doesn't list `message::MessagePort`, though three micro-frontends send on it.

## Check a team's setup

These commands help a micro-frontend team get its build and manifest right. [Gate a build in CI](/guide/gate-a-build-in-ci) shows how to run them in a pipeline.

### Write a first manifest

<!-- live:init -->
```text
$ npx crosshairs init --mfe remote-search --team team-search --manifests <tmp>
Created <tmp>/crosshairs.manifest.json

Build plugin setup:
// rsbuild.config.ts
import { pluginCrosshairs } from '@crosshairsjs/build-plugin/rsbuild';
export default defineConfig({
  plugins: [pluginCrosshairs({ mfe: 'remote-search', ownerTeam: 'team-search', buildId: process.env.BUILD_ID ?? 'local', env: 'sit' })],
});
// webpack: plugins: [crosshairsWebpack({ mfe: 'remote-search', ownerTeam: 'team-search', buildId })] from '@crosshairsjs/build-plugin'
// The plugin reads crosshairs.manifest.json, registers it from the bundle and copies it next to remoteEntry.js; build with ENABLE_CROSSHAIRS=true for dev/SIT only.

Then verify with: npx crosshairs doctor --dist <build output dir>
# exit code 0
```
<!-- /live -->

### Check the build output

<!-- live:doctor -->
```text
$ npx crosshairs doctor --mfe remote-react --manifests remote-react --dist dist-sit/remote-react
Doctor for remote-react: OK
  ok   manifest present: found for remote-react
  ok   manifest valid: mfe, ownerTeam and patterns are valid
  ok   write patterns declared: 6 approved.write pattern(s)
  ok   stamps in build output: stamp format 1, plugin 0.5.0 in ./dist-sit/remote-react
  ok   plugin up to date: plugin 0.5.0, runtime 0.5.0
  ok   manifest emitted with the bundle: crosshairs.manifest.json is in the build output
  ok   runtime saw stamps: attribution registry: ok, plugin 0.5.0, 2 module(s)
# exit code 0
```
<!-- /live -->

### Check the manifest against what the app did

`manifest --check` exits with `4` when the observed reads and writes don't match the manifest.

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

## Govern the fleet

These commands work across every stored session. [Roll it out across teams](/adopt/roll-out) shows how a platform team uses them.

### Report findings by team

`report` groups findings by team and fingerprint. It says whether each finding is in the writer's latest session, and never marks one fixed.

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

### Print a finding as a ticket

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

### Track adoption

`compliance` shows which remotes report stamped evidence. Here, `remote-legacy` was built without the plugin.

<!-- live:compliance -->
```text
$ npx crosshairs compliance
Compliance · 3 of 4 remotes reporting stamped evidence
Scope: 3 session(s) · 2 incident(s)

  remote             stamp             plugin     manifest  tier       findings
  remote-angular     stamped           0.5.0      present   full       ok
  remote-legacy      unstamped         -          missing   unobserved loaded without build-plugin stamps (build-plugin mandate); no crosshairs.manifest.json registered
  remote-react       stamped           0.5.0      present   full       ok
  remote-wishlist    stamped           0.5.0      present   full       ok

Surfaces not fully active
  asyncContext=partial in 3 session(s)
  crossOriginFrames=partial in 3 session(s)
  windowGlobals=partial in 3 session(s)

Health: unknown attribution 32.7% · dropped events 0 · undelivered sink payloads 0
# exit code 0
```
<!-- /live -->

### List incidents by writer

<!-- live:incidents -->
```text
$ npx crosshairs incidents --writer remote-react
inc-0045-1be9d91e confirmed  writer=remote-react victim=remote-angular journey=checkout · TypeError: Cannot read properties of undefined (reading 'toUpperCase')
inc-0045-9f39686f confirmed  writer=remote-react victim=remote-angular journey=checkout · TypeError: Cannot read properties of undefined (reading 'toUpperCase')
# exit code 0
```
<!-- /live -->

### Show one journey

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

### Compare two snapshots

`diff` compares a `checkout` session with the `browse` session. Findings in the first that the second didn't see are listed as no longer seen, which is not a fix.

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

### Check the collector's health

`status` shows the health report at session start and at the latest flush.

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

### Build the dashboard

<!-- live:dashboard -->
```text
$ npx crosshairs dashboard
Wrote ./.crosshairs/dashboard.html (3 session(s), 2 incident(s)).
# exit code 0
```
<!-- /live -->

## In the browser

### Console output

The session opened with `?crosshairs-console=1`. Cart then overwrote `shared:prefs` and Checkout crashed.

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

### `status()` from the page

`window.__CROSSHAIRS__.status()` returns the envelope, the cards, and the health state. This output shows the first 40 lines.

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

## What the dev middleware stores

The three sessions produced this store.

<!-- live:store-layout -->
```text
.crosshairs/
  dashboard.html  (22016 bytes)
  incident-latest.json  (26380 bytes)
  incidents/
    inc-0045-1be9d91e.json  (26374 bytes)
    inc-0045-9f39686f.json  (26380 bytes)
  index.json  (2420 bytes)
  latest.json  (64497 bytes)
  sessions/
    s-1be9d91ee17f8119/
      i-ae0c04c25569b8d7.events.jsonl  (17150 bytes)
      i-ae0c04c25569b8d7.json  (55014 bytes)
    s-97b687f2fc3b3898/
      i-1deedb6089ba7a6d.events.jsonl  (22217 bytes)
      i-1deedb6089ba7a6d.json  (64497 bytes)
    s-9f39686fda56cabb/
      i-be2ed8d3d2d3bba8.events.jsonl  (17155 bytes)
      i-be2ed8d3d2d3bba8.json  (55023 bytes)
```
<!-- /live -->
