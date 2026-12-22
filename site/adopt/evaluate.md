# Decide whether to adopt CrosshairsJS

This page is for the tech lead or platform owner who decides whether teams should use CrosshairsJS, and how far. It covers the problem CrosshairsJS solves, what it costs, how it handles data, and what is still open in version 0.5.0.

## The problem it solves

In a Module Federation app, each team builds and deploys its micro-frontend on its own schedule. At runtime, every micro-frontend shares one page. They share `localStorage`, `sessionStorage`, Cache Storage, window globals, CSS custom properties and selectors, and DOM events.

When Checkout crashes on a value in `localStorage`, the code that wrote the value may be in Cart's repository, built from a commit that Checkout's team has never seen. A search of Checkout's repository finds the read and not the write. The usual result is a long chat between teams to find the writer.

CrosshairsJS closes that gap at runtime. The build plugin stamps each function with its micro-frontend, team, build, file, and line. The runtime records each read and write at the shared seams with that stamp. When a crash happens, the CLI names the writer and says whether the write caused the crash. The [example output](/examples) shows what teams get, from one crash to the whole fleet.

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

The platform team owns the host. The host boots the collector, sets the policy, and runs the dev middleware or a hosted collector. `npx crosshairs init` writes a team's first manifest, and `npx crosshairs doctor` checks the team's build before it ships.

A remote that ships without the build plugin still loads. CrosshairsJS reports it as an `unstamped-remote` finding for the platform team, so adoption gaps are visible instead of silent.

## How it handles data

- The collector redacts keys and values that look like credentials or personal data at record time. It redacts again at each boundary: export, bridge, dev middleware, and CLI output.
- In dev, the buffer keeps redacted previews of values, up to 120 characters, so that `explain` can show what changed.
- In SIT and UAT, the buffer keeps keys and types only. A SIT tab can opt in to previews with `?crosshairs-previews=1`. UAT ignores that opt-in.
- A sink with `dataClass: 'metadata'` gets no values at all.
- No CLI command calls an LLM or sends data anywhere, except `collector`, which listens, and `request`, which reads from a collector that you name.

## Browser support

The 0.5.0 test suites run in Chromium only. Firefox and WebKit are expected to work with these known gaps:

| Engine | Status | Expected gap |
|---|---|---|
| Chromium, Chrome, Edge | Tested | None known |
| Firefox | Not tested | Stack traces differ, so CrosshairsJS may classify more unknown attribution as `unclassified`. |
| WebKit, Safari, iOS | Not tested | Stack traces differ. iOS may drop the end-of-session beacon when the app goes to the background. |

## Limits in version 0.5.0

- The packages are not on npm yet. Teams install them from built tarballs or from your internal registry.
- React and Angular have adapters. Vue and Svelte are detected and not instrumented.
- The collector doesn't see property-style storage writes, such as `localStorage.key = value`.
- Each browser tab is its own session. Two tabs that write the same key show up as two sessions.
- Native `async/await` continuations are not instrumented. Their writes report `unknown` attribution, and `crosshairs coverage` says so.

The [decisions record for 0.5.0](https://github.com/stephaniechuas/CrosshairsJS/blob/release-0.5.0/docs/0.5.0-decisions.md#known-gaps) lists every known gap.

## Decisions that wait for a tech lead

The 0.5.0 architecture decision record marks several choices for the tech lead or the product owner to confirm. Until someone confirms them, the defaults below ship.

| Decision | Default in 0.5.0 |
|---|---|
| Is the collector on in dev by default? | Yes. SIT and UAT need a per-tab opt-in, and `enabled: false` turns it off everywhere. |
| May the SIT buffer hold value previews? | No. SIT keeps keys and types only, unless a tab or the host opts in. |
| Which fingerprint is canonical in 1.0? | Both ship. The `fp-` fingerprint keys reports, and the `sha256:` fingerprint keys tracker dedupe. |
| Who approves storage and cache access? | Each micro-frontend's manifest. The host approves window globals only. |
| Which host controls are on `window.__CROSSHAIRS__`? | None. Policy, kill, enable, and reset are only on the object that `boot()` returns to the host. |

The open questions include the default teardown grace period for Angular, the pre-boot queue size for the largest host, and the payload contracts with Jira. [ADR-0001](https://github.com/stephaniechuas/CrosshairsJS/blob/release-0.5.0/docs/adr/0001-stage1-spec-alignment.md#open-questions) lists each question with its owner.

## Next step

If CrosshairsJS fits, [roll it out across teams](/adopt/roll-out).
