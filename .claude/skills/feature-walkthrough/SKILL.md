---
name: feature-walkthrough
description: Walk Stephanie through the proof matrix one feature at a time (Stage 4 Track B of the prompt development checklist), with a suggestion at each feature on what is covered, what is missing and what could be designed differently. Use when she asks for the walkthrough, a feature review, or to go through a journey or feature ID.
---

# Feature walkthrough

She decides; you suggest. Never tick a check or record a decision for her.

## Commands

```sh
pnpm matrix            # run Vitest, rebuild features/MATRIX.md and each feature's Proof section
pnpm matrix --e2e      # also run Playwright, when Chromium and a sandbox build are there
pnpm matrix --no-run   # rebuild from the last results in .matrix/
pnpm matrix --pr N     # write features/MATRIX-PR<N>.md for the features PR #N changed
```

Run `pnpm matrix` once at the start, unless she says the results are fresh.

## Input

- A PR number (`PR 20`, `#20`): run `pnpm matrix --pr 20` and walk every feature in `MATRIX-PR20.md`.
- A feature ID (`feat-0014`): that feature only.
- A journey (`2`, `remote-health`, `2-remote-health`, or `shared`): every feature in `features/<journey>/`, in ID order.
- `all` or nothing: every journey in folder order, `shared` last.

## Depth by ID prefix

- `feat-` and `fix-`: the four checks, then integration, then core or opt-in.
- `docs-`: does the doc match the code today. Read the doc and the code it describes; don't run the four checks.

## Per feature

1. Say what the feature does in one line, from the file's **Who and when**, **Who handles it** and **What they see** blocks, and which PR last changed it (`PR:` line). Feature files follow `features/TEMPLATE.md`.
2. For each check (happy path, fallback, bad input, loading and order), show the spec line from the feature file and the proof from its Proof section: test names, status, links.
3. Give your suggestion for that check:
   - covered: the proof shows the spec;
   - thin: proof exists but misses part of the spec (say which part);
   - gap: no proof, with the smallest test that would close it;
   - design: the behaviour works but you'd design it differently, and why.
4. Loading and order covers what comes before and after in the journey, what shows while it loads, and reversed, repeated or interrupted steps.
5. Limits: read **Where it lives and limits** aloud in a line, and flag a limit the four checks don't cover.
6. Integration: does it reuse the host app's existing hooks, frameworks and libraries, or duplicate one? Name what it plugs into.
7. Core or opt-in: core means automated and in the main workflow; otherwise an opt-in option or plug-in point developers can extend or swap. Give your proposal and one reason.
8. Stop and wait for her ticks, flags and decisions before the next feature.

## Output template (one feature)

```md
### feat-NNNN Title
What it does: <one line>

| Check | Proof | Suggestion |
|---|---|---|
| Happy path | ✅ 3 tests (links) | covered |
| Fallback | gap | add: <smallest test> |
| Bad input | ✅ 1 | thin: <missing part> |
| Loading and order | ✅ 2 | design: <what and why> |
| Integration | <what it plugs into> | reuses / duplicates <x> |

Core or opt-in: <proposal>, because <reason>.
Your call: tick or flag each row, and confirm core or opt-in.
```

After her answers, append to the feature file under `## Walkthrough <date>`: her ticks and flags, her core or opt-in call, fixes she asked for (each as a new `fix-NNNN` file in the same journey), and decisions to record in the ADR.

## Skip

- Implementation details below the test names, unless she asks.
- Cells marked ⏸️ (not run): say they need `pnpm matrix --e2e` and move on.
- `features/MATRIX.md` and the Proof sections: never edit by hand; `pnpm matrix` writes them.
