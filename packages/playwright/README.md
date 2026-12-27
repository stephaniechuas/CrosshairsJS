# @crosshairsjs/playwright

A Playwright fixture for CrosshairsJS. It turns Crosshairs on in every page of a test, tags each session with the run, the scenario and the attempt, gates the test on findings after it runs, and attaches the evidence to Playwright's report when the test fails.

Part of [CrosshairsJS](../../README.md). Version 0.5.0.

## Setup

```sh
npm i -D @crosshairsjs/playwright
```

Use its `test` in your specs instead of Playwright's:

```ts
import { test, expect } from '@crosshairsjs/playwright';
```

Options, defaults and examples are in the [Playwright fixture reference](https://stephaniechuas.github.io/CrosshairsJS/reference/playwright).
