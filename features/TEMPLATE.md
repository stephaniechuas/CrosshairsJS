# feat-NNNN Title in sentence case

PR: #N

## Who and when

Who hits it and what triggers it, in one or two sentences.

## Who handles it

The part that does the work: the runtime collector in the browser, a CLI command run with `npx crosshairs`, the build plugin at compile time, the dev middleware on the dev server, or the Playwright fixture.

Flow: one line that names each step and links the features that do the other steps, for example "the collector freezes the incident, the sink stores it, `npx crosshairs explain` reads it (feat-0102)".

## What they see

What the person sees, in their own terms: a console line, CLI output, a file, an exit code, a failed build. Quote real output where it helps.

## Four checks

- **Happy path.** What happens to the person when it works.
- **Fallback.** What happens when a part is missing or fails.
- **Bad input.** What happens with wrong, empty or hostile input.
- **Loading and order.** What happens before and after it in the journey, and with steps that repeat, reverse or get cut off.

Write each check so that a reviewer can tell from the tagged tests whether it is proven. Where no test proves it, start the line with "Not proven." and say what the code does.

## Where it lives and limits

- **Runs:** where the code runs.
- **Data:** where its data sits and for how long.
- **Limits:** what that place costs: memory, storage caps, page reloads, cross-origin, lifecycle.
- **Integration:** what it plugs into in the host app, and that it doesn't duplicate it.
- **Core or opt-in:** core, or an opt-in option or plug-in point, and whether you confirmed it.

## Earlier PRs

None yet.

## Proof

<!-- proof:start (written by pnpm matrix) -->
<!-- proof:end -->
