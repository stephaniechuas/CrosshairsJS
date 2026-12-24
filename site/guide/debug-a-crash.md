# Find the cause of a crash

Use this guide when one micro-frontend crashes and you suspect that another one changed shared state. Run the commands from the folder that holds `.crosshairs/`, or pass `--dir <path>`. The [example output](/examples#debug-a-crash) shows what each command prints for a real crash.

```mermaid
flowchart TB
	E["npx crosshairs explain latest"]
	S{"causalityStatus"}
	T["File it with the writer's team<br/><small>explain latest --ticket</small>"]
	C["Check the write before you blame it<br/><small>tail -n 30</small>"]
	U["See why no owner was found<br/><small>coverage latest</small>"]
	E --> S
	S -->|confirmed| T
	S -->|correlated| C
	S -->|unknown| U
```

## Get the evidence onto disk

The collector sends the first error of a page load to the sink as an incident. You don't need to do anything for a crash.

In local dev, the dev server terminal then prints the first lines of `explain`: the `causalityStatus`, who did it, who broke, and the command for the rest. The same crash again within 30 seconds prints one short line, and at most 5 lines print in a minute. To turn it off, pass `announce: false` to the [dev middleware](/reference/dev-middleware#options).

When nothing crashed and you want the current state, flush it from the browser console:

```js
await window.__CROSSHAIRS__.flush();
```

`flush()` returns `true` when at least one sink confirmed the payload.

## Read the incident

1. Ask `explain` what happened:

	```sh
	npx crosshairs explain latest
	```

	The first line gives the `causalityStatus`:

	- `confirmed`: the crashing micro-frontend read a value that another micro-frontend wrote, in the same chain of calls. The output names the writer's function, file, and line, and suggests a fix for the writer's team.
	- `correlated`: a flagged write came before the crash, but the crashing code never read it. The write may be unrelated.
	- `unknown`: CrosshairsJS blames no one. The output lists the last events before the error. `explain` exits with `3`.

2. If the attribution says `unknown` or `recovered`, ask `coverage` why:

	```sh
	npx crosshairs coverage latest
	```

	`coverage` names the cause, such as a micro-frontend built without the plugin, an `async/await` boundary, Zone.js, a third-party script, or a stylesheet that no micro-frontend tagged. It also gives a lead for each cause.

3. If you need the raw sequence, print the last events before the error:

	```sh
	npx crosshairs tail -n 30
	```

## When the fix location is missing

CrosshairsJS takes the file, line, and function from the build plugin's stamps. It never fetches source maps. When another team's remote is part of the crash, its location depends on how it was built:

- The remote's stamp gives the file, so you see the file, line, and function. Its artifacts say `sourceMapStatus: resolved`.
- The remote is stamped, but the event has no location. You see the micro-frontend and its `buildId`, and no file. Its artifacts say `partial-fleet`.
- The remote has no stamp. You see no owner location, and CrosshairsJS doesn't guess one. Its artifacts say `unavailable`, and `coverage` gives the cause `untagged-mfe`.

In the last two cases, ask the owning team for the code at that `buildId`. The [artifact reference](/reference/artifacts#fixlocation) describes the fields.

## See who else depends on the resource

Run `impact` on the resource from the incident. It shows which micro-frontends read and write it, two steps out by default.

```sh
npx crosshairs impact storage::local::shared:prefs --depth 2
```

`explain` also lists readers that use the same resource but haven't failed yet, under **Also affected**. Pass `--no-also-affected` to leave them out.

## File the fix with the owning team

Print the incident as a ticket:

```sh
npx crosshairs explain latest --ticket
```

The ticket names the owning team, the fix location, the evidence files, and a dedupe key. For a `confirmed` crash, the owning team is the writer's team, not the team whose code crashed.

## Check the fix

1. Before you change the code, save the current snapshot as the baseline:

	```sh
	npx crosshairs prefix-baseline
	```

	It copies `.crosshairs/latest.json` to `.crosshairs/prefix-baseline.json` and prints the session and each build. It won't replace a baseline that's already there unless you pass `--force`. `reset --yes` keeps it.

	If you've already started the fix, stash your changes or check out the commit before the fix, repeat the steps in the app, run `prefix-baseline`, then come back.

2. Rebuild with the fix, repeat the same steps in the app, and flush from the browser console with `await window.__CROSSHAIRS__.flush()`. Hiding or closing the tab flushes too.
3. Compare:

	```sh
	npx crosshairs diff
	```

	With no files, `diff` compares the baseline with `latest.json`. It checks for the baseline first and stops with a hint if there's none. When there's no `latest.json`, it stops and gives you the flush call. It also stops, with the same call, when `latest.json` is still the snapshot you saved, because an empty diff then means the steps didn't run again, not that the fix worked. When the two snapshots come from different journeys, it warns and diffs anyway. Pass one file, `diff before.json`, to use that file as the baseline, or two files to compare any two snapshots.

	`diff` lists findings in the first snapshot that it didn't see in the second under `notSeenInB`. A finding can be missing because no step ran that code path. Close the ticket in your tracker after you confirm the fix.

## When nothing crashed

To see the Yellow and Info cards that the current session raised, run:

```sh
npx crosshairs explain --cards
```

To see the cards across every stored session, grouped by team, run `npx crosshairs report`.
