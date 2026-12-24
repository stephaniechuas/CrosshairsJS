# Features

One folder per journey from [site/journeys.md](../site/journeys.md), plus `shared` for features that several journeys use. Each feature is one `.md` file named by its typed ID: `feat-NNNN`, `fix-NNNN` or `docs-NNNN`.

Under the title, `PR: #N` names the PR that last changed the feature. When a new PR changes it, move the old line into `## Earlier PRs` as `- #N: what it changed` and put the new number in `PR:`. The 01xx to 05xx numbers follow the journey; `shared` uses 00xx.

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
