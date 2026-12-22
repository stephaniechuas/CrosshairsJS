# Decide whether to adopt CrosshairsJS

This page is for the tech lead who decides whether teams use CrosshairsJS, and how far.

## The problem it solves

In a Module Federation app, each team deploys its micro-frontend on its own schedule, but every micro-frontend shares one page and its browser storage. A change in one journey can break another journey that a different team owns.

```mermaid
flowchart LR
	subgraph Browse["Browse journey · team-search"]
		S["Search MFE<br/><small>ships a new on-sale filter</small>"]
	end
	K["localStorage<br/><small>active_filters = [#quot;on-sale#quot;]</small>"]
	subgraph Deals["Deals journey, later · team-deals"]
		D["Deals MFE<br/><small>has no on-sale filter, so it crashes or shows the wrong items</small>"]
	end
	S -->|writes| K
	K -->|reads| D
	classDef contested fill:#fde7e9,stroke:#f28b96,color:#7a1020
	class K contested
```

The bug shows up in the Deals journey, so team-deals searches its own repository. It finds the read of `active_filters`, but not the write, which is in team-search's repository. CrosshairsJS records both, with the writer's team, file, and line, and says whether the write caused the crash. The [example output](/examples) shows the same pattern in the sandbox, where Cart breaks Checkout through `shared:prefs`.

## See the whole fleet on one page

`npx crosshairs dashboard` writes one static HTML file from the sessions and incidents that you collected. It ranks findings by team, lists the shared state that more than one MFE writes, shows which remotes are stamped, and lists each crash with its writer and victim. It needs no server and sends nothing anywhere.

[![The CrosshairsJS dashboard, with a violation leaderboard by team and a findings table that names each writer and its fix location](/dashboard-top.png)](/dashboard.png)

This is the dashboard from the sandbox's sample sessions. Open [the full dashboard](/dashboard.png) to see every section.

## What it never does

- **It never blocks app code.** Each rule runs in one of three modes: `observe`, `warn`, or `report`. There is no enforce mode, and the runtime ignores an `enforce` override.
- **It never runs in production.** The build plugin removes every wrapper, stamp, and runtime import unless the build sets `ENABLE_CROSSHAIRS=true`. Use it in dev, SIT, and UAT.
- **It never decides that a finding is fixed.** `crosshairs report` states when and on which build it last saw each finding. Your tracker, such as Jira, owns the status. A finding can be missing from a new build because no test ran that code path.
- **It never sends data off the page without a named approval.** A sink on another origin, and every UAT sink, stays blocked until the host config sets `optIn: true` and names the approver in `approvedBy`.

## What it costs the page

The collector has budgets and reports against them in every session:

| Measure | Budget |
|---|---|
| Hook latency, median | 0.5 ms |
| Hook latency, 95th percentile | 3 ms |
| Collector memory | 1 MB |

The in-browser buffer holds 512 events. The collector exports to the sink at 75% full, before the oldest events are evicted. When it drops events anyway, the health report counts them.

The collector also limits its own failures. `boot()` never throws. If a group of hooks throws 25 times, the collector restores that group and reports it as `tripped`. A kill switch stops all recording without a redeploy.

## What it costs each team

Each micro-frontend team does three things:

- Add the build plugin to its bundler config.
- Keep a `crosshairs.manifest.json` that lists the shared resources it reads and writes.
- Wrap its root in the adapter for its framework.

The platform team owns the host. The host boots the collector, sets the policy, runs the dev middleware in dev, and provides a sink for SIT and UAT. `npx crosshairs init` writes a team's first manifest, and `npx crosshairs doctor` checks the team's build before it ships.

A remote that ships without the build plugin still loads. CrosshairsJS reports it as an `unstamped-remote` finding for the platform team, so adoption gaps are visible instead of silent.

## How it handles data

- The collector redacts keys and values that look like credentials or personal data at record time. It redacts again at each boundary: export, bridge, dev middleware, and CLI output.
- In dev, the buffer keeps redacted previews of values, up to 120 characters, so that `explain` can show what changed.
- In SIT and UAT, the buffer keeps keys and types only. A SIT tab can opt in to previews with `?crosshairs-previews=1`. UAT ignores that opt-in.
- A sink with `dataClass: 'metadata'` gets no values at all.
- No CLI command calls an LLM or sends data anywhere, except `request`, which reads from a sink that you name.

## Browser support

The 0.5.0 test suites run in Chromium only. Firefox and WebKit are expected to work with these known gaps:

| Engine | Status | Expected gap |
|---|---|---|
| Chromium, Chrome, Edge | Tested | None known |
| Firefox | Not tested | Stack traces differ, so CrosshairsJS may classify more unknown attribution as `unclassified`. |
| WebKit, Safari, iOS | Not tested | Stack traces differ. iOS may drop the end-of-session beacon when the app goes to the background. |

## Limits in version 0.5.0

- React and Angular have adapters. Vue and Svelte are detected and not instrumented.
- The collector doesn't see property-style storage writes, such as `localStorage.key = value`.
- Each browser tab is its own session. Two tabs that write the same key show up as two sessions.
- Native `async/await` continuations are not instrumented. Their writes report `unknown` attribution, and `crosshairs coverage` says so.

[Defaults and limits](/reference/defaults-and-limits) lists every known limit.

## Decisions that wait for a tech lead

The 0.5.0 architecture decision record marks several choices for the tech lead or the product owner to confirm. Until someone confirms them, the defaults below ship.

| Decision | Default in 0.5.0 |
|---|---|
| Is the collector on in dev by default? | Yes. SIT and UAT need a per-tab opt-in, and `enabled: false` turns it off everywhere. |
| May the SIT buffer hold value previews? | No. SIT keeps keys and types only, unless a tab or the host opts in. |
| Which fingerprint is canonical in 1.0? | Both ship. The `fp-` fingerprint keys reports, and the `sha256:` fingerprint keys tracker dedupe. |
| Who approves storage and cache access? | Each micro-frontend's manifest. The host approves window globals only. |
| Which host controls are on `window.__CROSSHAIRS__`? | None. Policy, kill, enable, and reset are only on the object that `boot()` returns to the host. |

The open questions include the default teardown grace period for Angular, the pre-boot queue size for the largest host, and the payload contracts with Jira. [ADR-0001](https://github.com/stephaniechuas/CrosshairsJS/blob/main/docs/adr/0001-stage1-spec-alignment.md#open-questions) lists each question with its owner.

## Next step

If CrosshairsJS fits, [roll it out across teams](/adopt/roll-out).
