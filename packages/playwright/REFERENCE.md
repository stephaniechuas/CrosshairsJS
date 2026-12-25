# @crosshairsjs/playwright reference

For agents. Lists only the public API. Docs for people: https://stephaniechuas.github.io/CrosshairsJS/reference/playwright

## Index

- [`test`](#test): Playwright's `test` with the `crosshairs` option and the `crosshairsTags` fixture
- [`expect`](#expect)
- [Options](#options)
- [Annotations](#annotations)
- [Internal exports](#internal-exports): exported, not for use

## `test`

`import { test } from '@crosshairsjs/playwright'`. Use it in place of `@playwright/test`'s `test`.

Per test:

1. Before any page script: adds an init script that turns Crosshairs on and sets correlation keys `runId`, `scenarioId`, `attempt`, `project`.
2. Keeps each session's snapshot right before `logout()` ends it and when a page unloads.
3. After the test: flushes and reads every open page (limit `timeoutMs` each), runs `crosshairsGate` on each snapshot.
4. Fails a passing test that has findings (`gate: 'fail'`). Under `test.fail()` it only annotates.
5. Attaches `crosshairs-snapshot.json`, `crosshairs-artifacts.json`, `crosshairs-incident.json` when the test or the gate failed (`attach`).

Fixtures:

| Fixture | Type |
|---|---|
| `crosshairs` | option, `CrosshairsOptions` |
| `crosshairsTags` | `{ runId, scenarioId, attempt, project, correlation, journeyId }` |

```ts
import { test, expect } from '@crosshairsjs/playwright';
test.use({ crosshairs: { gate: 'report', mfe: 'remote-cart' } });
```

## `expect`

Playwright's `expect`, re-exported.

## Options

`test.use({ crosshairs })` replaces the whole object. An unknown option or value is ignored and annotated `crosshairs-warning`.

| Option | Type | Default |
|---|---|---|
| `activate` | `boolean` | `true` |
| `gate` | `'fail' \| 'report' \| 'off'` | `'fail'` |
| `mfe` | `string` | none. Gate only this MFE's findings |
| `failOn` | `CardTier[]` | `['yellow', 'red']` |
| `allowFingerprints` | `string[]` | none |
| `allowRules` | `string[]` | none |
| `tolerate` | `{ droppedEvents, budgetExceeded, degraded }` | none |
| `ignoreFile` | `string` | none. Missing, invalid or wrong-scope file fails the gate |
| `attach` | `'on-failure' \| 'always' \| 'never'` | `'on-failure'` |
| `required` | `boolean` | `false`. `true` fails a test with no runtime on the page |
| `journeyFromScenario` | `boolean` | `false` |
| `runId` | `string` | `CROSSHAIRS_RUN_ID`, then the CI run id, then `local-<date>-<pid>` |
| `timeoutMs` | `number` | `5000` |
| `maxAttachmentBytes` | `number` | `1000000` |

## Annotations

| Type | Meaning |
|---|---|
| `crosshairs-scenario` | set by you: names the scenario id |
| `crosshairs-gate` | the gate's findings, with `gate: 'report'` or under `test.fail()` |
| `crosshairs` | run, scenario, attempt, pages read, findings, ignored findings |
| `crosshairs-warning` | an ignored option, a missing runtime, closed pages |

## Internal exports

Exported for tests and other CrosshairsJS packages. Don't call them.

`SCENARIO_ANNOTATION` `crosshairsTeardown` `resolveOptions` `resolveRunId` `scenarioIdFor`
