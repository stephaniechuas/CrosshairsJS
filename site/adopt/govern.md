# Govern shared state across teams

Use this guide to answer questions about the whole fleet. Each scenario gives the question, the evidence, the next action, and the command.

```mermaid
flowchart LR
	M["map<br/><small>who reads and writes</small>"]
	I["impact<br/><small>who a change affects</small>"]
	MC["manifest --check<br/><small>contract drift</small>"]
	INC["incidents and explain<br/><small>crashes across teams</small>"]
	D["diff<br/><small>one release against another</small>"]
	R["report<br/><small>findings by team</small>"]
	T["report --ticket<br/><small>each team's backlog</small>"]
	M --> I
	M --> MC
	I --> R
	MC --> R
	D --> R
	INC --> T
	R --> T
```

Run the commands in a folder that holds a store with several sessions, such as a [copy of the SIT store](/guide/collect-from-sit-and-uat#query-the-store-from-your-machine).

| Reads every stored session | Reads the newest snapshot only |
|---|---|
| `report`, `compliance`, `incidents`, `journey`, `manifest --check` | `map`, `impact`, `status`, `artifacts` |

## Map reads and writes

**Question.** Which micro-frontends read or write each shared resource, and which resources have more than one writer?

**Evidence.** The reads and writes of each micro-frontend, and the **Contested** list at the end. A contested resource has more than one writer. `map` counts contested writers on storage, cache, window globals, and CSS.

**Next action.** For each contested resource, decide which team owns it. Add the other writers to `multiWriter` in the owner's manifest, or ask them to move to their own key.

```sh
npx crosshairs map
```

See [example `map` output and a diagram of it](/examples#map-who-reads-and-writes-what).

## Assess the blast radius of a change

**Question.** Before a team changes a shared resource, who reads it, who writes it, and what depends on those readers?

**Evidence.** The micro-frontends and functions that read or write the resource, and the resources they own in turn. Shared helpers are marked and not expanded.

**Next action.** Tell the reading teams before the change ships. When a reader can't take the new shape, keep the old shape or move the new value to a new key.

```sh
npx crosshairs impact storage::local::shared:prefs --depth 2
```

`--depth` goes up to 6. See [example `impact` output](/examples#see-who-else-depends-on-a-resource).

## Find contract drift

**Question.** Does each micro-frontend still read and write what its manifest declares?

**Evidence.** Undeclared reads and writes, each with a fix, and approvals that no session used.

**Next action.** Ask the team to add each real access to its manifest, or to stop it. Remove the approvals that no session used, so that the manifest stays a true contract.

```sh
npx crosshairs manifest --check --mfe remote-wishlist
```

It exits with `4` when anything doesn't match. Leave out `--mfe` to check every manifest. See [example `manifest --check` output](/examples#check-the-manifest-against-what-the-app-did).

## Investigate contested resources

**Question.** Which micro-frontend keeps overwriting a value that another one wrote, and who reads the result?

**Evidence.** The `cross-mfe-clobber` findings with their writer, subkey, session count, and fix location. Then the incidents where that writer's value crashed another micro-frontend.

**Next action.** File the finding with the writer's team. Ask the readers' teams to harden their reads only when the incident shows a crash.

```sh
npx crosshairs report --rule cross-mfe-clobber
npx crosshairs incidents --writer remote-react
```

## Trace an incident across teams

**Question.** Which team wrote the value, which team's code crashed, on which resource, and how sure is CrosshairsJS?

**Evidence.** The writer, the victim, the resource, and the `causalityStatus`. Only `confirmed` means that the victim read the writer's value in the same chain of calls.

**Next action.** For `confirmed`, file the ticket with the writer's team. For `correlated`, check the write before you blame it. For `unknown`, run `coverage` to see why.

```sh
npx crosshairs incidents
npx crosshairs explain inc-0045-1be9d91e --ticket
npx crosshairs impact storage::local::shared:prefs
```

See [example `explain` output](/examples#explain-an-incident).

## Spot lifecycle and routing risks

**Question.** Which micro-frontends leave work running after they unmount, or keep state across a route change?

**Evidence.** These rules:

- `retained-handle`: a listener, timer, or observer still alive after unmount and the teardown grace period.
- `zombie-write`: a write after unmount and the teardown grace period.
- `esm-singleton-bleed`: a module singleton that kept state across a route change.
- `esm-singleton-not-reset`: a module singleton that is not back to its default state after unmount.

Then check `seam.epochRace` on each artifact. `true` means that the finding came shortly after an overlapping mount or an unmatched unmount, so the timing may be wrong.

**Next action.** Ask the owning team to clean up in its unmount function. Treat a finding with `epochRace: true` as a lead, and confirm it before you file it.

```sh
npx crosshairs report --rule retained-handle
npx crosshairs report --rule zombie-write
npx crosshairs report --rule esm-singleton-bleed
npx crosshairs artifacts --json | jq '.artifacts[] | select(.seam.epochRace)'
```

## Find duplicate instances

**Question.** Is any micro-frontend loaded twice on one page?

**Evidence.** `latest.stage1.dualInstance` lists the micro-frontends that stamped two `buildId` values, or registered one singleton from two module copies. `latest.stage1.runtimeCopies` lists extra copies of the CrosshairsJS runtime. On each artifact, `seam.dualInstance` marks findings from such a micro-frontend.

**Next action.** Check the Module Federation `shared` config of that micro-frontend. Two copies usually come from a shared chunk that is split or aliased.

```sh
npx crosshairs status --json | jq '.latest.stage1 | { dualInstance, runtimeCopies }'
```

The same build loaded under two URLs is not detected in 0.5.0.

## Investigate CSS and layout conflicts

**Question.** Which micro-frontends restyle each other, or escape their layout?

**Evidence.** These rules, each with the writer and the selector or variable:

- `css-selector-bleed`: an unscoped selector.
- `css-var-collision`: a redefined CSS custom property.
- `css-class-collision`: new styles for a class another micro-frontend styles.
- `layout-portal-escape`: a portal outside `layout.allowedPortalSelectors`.
- `layout-zindex-budget`: a `z-index` above `layout.maxZIndex`.

**Next action.** Ask the team to scope its selectors with its `css.scopePrefix`, and to rename shared variables with that prefix.

```sh
npx crosshairs report --rule css-selector-bleed
npx crosshairs report --rule css-var-collision
npx crosshairs report --rule layout-portal-escape
npx crosshairs explain --cards
```

`explain --cards` gives a fix for each card. See [example `explain --cards` output](/examples#list-the-cards-when-nothing-crashed).

## Compare releases

**Question.** What did a new release change in shared state?

**Evidence.** New writers, new findings, findings that the second snapshot didn't see, new remotes, and build changes.

**Next action.** Ask each team with a new finding to look at it before the release goes further. A finding that is no longer seen may not have run in the new snapshot, so close its ticket only after the team confirms the fix.

```sh
npx crosshairs diff before.json after.json
```

Take each snapshot from the same journey, such as `.crosshairs/latest.json` after each run. See [example `diff` output](/examples#compare-two-snapshots).

## Review SIT scenarios

**Question.** Which findings came from a given test scenario?

**Evidence.** Each artifact carries `meta.runId` and `meta.scenarioId` when the test sets them. [Tag sessions with a run and a scenario](/guide/collect-from-sit-and-uat#tag-sessions-with-a-run-and-a-scenario) shows how.

**Next action.** Compare the scenario's findings across runs. The same fingerprint in every run is a real finding. One that appears once may depend on timing.

```sh
npx crosshairs artifacts --json | jq '.artifacts[] | select(.meta.scenarioId == "checkout-pays-in-usd")'
```

`artifacts` reads the newest snapshot only. To see a scenario across many sessions, also set the scenario as the `journeyId`, then run `npx crosshairs journey checkout-pays-in-usd`.
