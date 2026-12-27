---
name: test-ids
description: How to name and tag a CrosshairsJS test so pnpm matrix picks it up. Use when writing or renaming any Vitest or Playwright test, or adding a feature file.
---

# Test IDs

## Title format

```ts
it('feat-0014:fallback,order a stuck header function times out', ...)
test('feat-0201:happy feat-0007:happy secrets in Web Storage are carded without the value', ...)
```

- Starts with one or more `ID:checks` tokens, then a space and the plain title.
- Several IDs when one test proves several features.
- Template titles keep the tag at the start of the literal: `` `feat-0102:happy ${name}: ...` ``.

## IDs

| Prefix | Use for | Checks |
|---|---|---|
| `feat-NNNN` | a feature | `happy`, `fallback`, `input`, `order`, `integration` |
| `fix-NNNN` | a bug fix | same as `feat` |
| `docs-NNNN` | docs that must match the code | `docs` |

Numbers: `00xx` shared, `01xx` to `05xx` for journeys 1 to 5. The ID must have a file at `features/<journey>/<ID>.md`; add one (copy a sibling's layout) for a new feature or fix.

Each feature file has `PR: #N` under its title for the PR that last changed it. When your PR changes a feature, move the old line to `## Earlier PRs` as `- #N: what it changed` and set `PR:` to your PR.

## Checks

- `happy`: what the user does and sees when everything works.
- `fallback`: a dependency, network call or config is missing or fails.
- `input`: missing, empty, malformed or out-of-range values.
- `order`: before and after in the journey, while loading, reversed, repeated or interrupted steps.
- `integration`: fit with the host app's existing hooks, frameworks and libraries.

## Check

```sh
pnpm matrix --no-run   # quick: rebuild from the last results
pnpm matrix --pr N     # MATRIX-PR<N>.md for the features your PR changed
pnpm matrix            # runs Vitest; the Summary must show 0 untagged and no "Tags with no feature file"
```
