<!-- Generated from site/reference/playwright.md by scripts/package-references.mjs. Edit that page, then run the script. -->

# Playwright fixture

Reference for `@crosshairsjs/playwright` 0.5.0. The same page is on the [docs site](https://stephaniechuas.github.io/CrosshairsJS/reference/playwright).

`@crosshairsjs/playwright` replaces the harness that SIT suites write by hand: open the page with Crosshairs on, set the correlation keys, read the snapshot, run `crosshairsGate` after each test and attach the artifacts when something fails. It's opt-in: the runtime is unchanged, and teams without Playwright never install it.

```ts
import { test, expect } from '@crosshairsjs/playwright';

test('checkout pays with a saved card', async ({ page }) => {
  await page.goto('/#/checkout');
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page.getByText('Paid')).toBeVisible();
});
```

Each test then:

1. Adds an init script to the browser context, so in every page and popup, before any page script runs, Crosshairs is on in SIT and the session carries `runId`, `scenarioId`, `attempt` and `project` as correlation keys.
2. Right before each `logout()` ends a session (through the runtime's `onBeforeLogout` hook), and when a page unloads, keeps the session's snapshot, so findings from before a logout or a navigation are still gated. After a logout it tags the new session again at once. After the test, reads every open page (it flushes first, with a time limit), and runs `crosshairsGate` on each snapshot.
3. Fails a passing test that has findings (under `test.fail()` it only annotates them, so a finding can't stand in for the failure the test expects), and attaches `crosshairs-snapshot.json`, `crosshairs-artifacts.json` and `crosshairs-incident.json` when the test or the gate failed.

## Options

Set them in the config's `use`, or per file with `test.use`:

```ts
// playwright.config.ts
export default defineConfig({
  use: { crosshairs: { gate: 'report', mfe: 'remote-cart' } },
});
```

| Option | Default | Description |
|---|---|---|
| `gate` | `'fail'` | `fail` fails the test on a finding. `report` only adds a `crosshairs-gate` annotation, for a trial run before you turn failing on. `off` skips the gate. |
| `mfe`, `failOn`, `allowFingerprints`, `allowRules`, `tolerate` | as `crosshairsGate` | Passed straight through to `crosshairsGate`. `mfe` gates only that MFE's findings. |
| `ignoreFile` | none | Path of a `crosshairs.ignore.json`. Its active entries are allowed, as in `check --mfe`, and counted in the `crosshairs` annotation. Its scope must be `mfe`, or `fleet` when `mfe` isn't set. A missing, invalid or wrong-scope file fails the gate. |
| `attach` | `'on-failure'` | `always` or `never`. |
| `required` | `false` | Fail the test when no page has the runtime, for example an off build. Otherwise it's a warning annotation. |
| `journeyFromScenario` | `false` | Use the scenario id as the journey id, set before boot, so `crosshairs journey <scenarioId>` works. |
| `runId` | worked out | See below. |
| `timeoutMs` | `5000` | How long teardown waits for each page's flush and read. |
| `maxAttachmentBytes` | `1000000` | A larger attachment is replaced by a short note. |
| `activate` | `true` | `false` turns the fixture off for a test. |

`test.use({ crosshairs })` replaces the whole object from the config, so repeat the options you want to keep. An unknown option or value is ignored, and a `crosshairs-warning` annotation says so.

## Run and scenario ids

**`runId`** is the `runId` option, then `CROSSHAIRS_RUN_ID`, then the CI run: `GITHUB_RUN_ID` with `GITHUB_RUN_ATTEMPT`, `CI_PIPELINE_ID`, `BUILDKITE_BUILD_ID`, `CIRCLE_WORKFLOW_ID`, `BUILD_BUILDID`, `BITBUCKET_BUILD_NUMBER`, `BUILD_TAG`, `BUILD_ID`. Every worker and shard of a CI run shares it. Locally it's `local-<date>-<pid of the Playwright runner>`, the same for every worker of one run. In UI mode every run in one session gets the same id, so set `CROSSHAIRS_RUN_ID` there.

**`scenarioId`** is a slug of the test's describe blocks and title plus an 8-character hash of its whole title path, file included, like `checkout-pays-with-a-saved-card-3f2a91c0`. A title change gives a new id. To keep one, name it (an id that looks like an email or a key is refused, because the runtime would scrub it):

```ts
test('checkout pays with a saved card', { annotation: { type: 'crosshairs-scenario', description: 'checkout-saved-card' } }, async ({ page }) => {
  // ...
});
```

The tags are in the `crosshairsTags` fixture: `{ runId, scenarioId, attempt, project, correlation, journeyId }`.

## One scenario across runs

```sh
crosshairs report --scenario checkout-saved-card
```

```
Scenario checkout-saved-card · 3 run(s) · 4 session(s)
  2 of 3   YELLOW undeclared-write       storage::local::cart:items · checkout · 9c1e… (first attempt in 2)
  1 of 3   YELLOW undeclared-write       storage::local::co:step · cart · 41aa… (first attempt in 0, 1 only on retry)
```

A finding on every first attempt is real. One that shows only on retries is likely timing. Add `--run <runId>` for one run, and `--all` for the records `report --all` adds. See the [CLI reference](https://stephaniechuas.github.io/CrosshairsJS/reference/cli).

## Update the manifest from the tests

The sessions your tests store also show what each micro-frontend read and wrote. `crosshairs manifest --check --write --mfe <id>` adds the undeclared ones to that micro-frontend's manifest, each with an empty reason for the team to fill in. The build rejects a request until its reason is written. See [add what the tests saw to your manifest](https://stephaniechuas.github.io/CrosshairsJS/guide/check-remote-health#add-what-the-tests-saw-to-your-manifest).

## What it doesn't do

- Every test gets a page, because the fixture reads pages at teardown. An API-only spec that never uses `page` still opens a blank one, which is skipped.
- It tags only the browser context Playwright gives the test. A context you make yourself with `browser.newContext()` isn't tagged.
- A page the test closed isn't read at teardown. Its evidence is in the sink if it flushed, and a warning annotation says how many closed.
- In an off build, `window.__CROSSHAIRS__` holds the queued keys, which nothing reads.
