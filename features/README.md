# Features

One folder per journey from [site/journeys.md](../site/journeys.md), plus `shared` for features that several journeys use. Each feature is one `.md` file named by its typed ID: `feat-NNNN`, `fix-NNNN` or `docs-NNNN`.

Under the title, `PR: #N` names the PR that last changed the feature. When a new PR changes it, move the old line into `## Earlier PRs` as `- #N: what it changed` and put the new number in `PR:`. The 01xx to 05xx numbers follow the journey; `shared` uses 00xx.

## Feature file layout

Copy [TEMPLATE.md](TEMPLATE.md) for a new feature. [feat-0101](1-debug-a-crash/feat-0101.md) is a finished example. Each file has five blocks, about a page in all:

1. **Who and when:** who hits it and what triggers it.
2. **Who handles it:** the part that does the work, and one line of flow that links the related features.
3. **What they see:** in the person's terms.
4. **Four checks:** happy path, fallback, bad input, loading and order, each as what happens to the person. A check with no test says "Not proven."
5. **Where it lives and limits:** where it runs, where its data sits and for how long, the limits that come with that place, integration, and core or opt-in.

A reviewer, person or agent, should be able to check the four checks against the Proof section without reading the code. `pnpm matrix` writes the Proof section. Never edit it by hand.

## Tagging tests

Every Vitest and Playwright test title starts with the IDs it proves, each with the checks it proves:

```ts
it('feat-0014:fallback,order a stuck header function times out ...', ...)
```

Checks: `happy`, `fallback`, `input`, `order`, `integration`, and `docs` for a `docs-` ID. A test can carry several IDs.

## The matrix

```sh
pnpm matrix          # runs Vitest, writes MATRIX.md and each feature's Proof section
pnpm matrix --e2e    # also runs Playwright (needs Chromium and a sandbox build)
pnpm matrix --no-run # rebuilds from the last results in .matrix/
pnpm matrix --pr 20  # writes MATRIX-PR20.md with only the features that PR #20 changed
```

The `test-ids` skill (`.claude/skills/test-ids`) is the short version of the tagging rules for test writers. The walkthrough skill (`.claude/skills/feature-walkthrough`) goes through it with you one feature at a time.
