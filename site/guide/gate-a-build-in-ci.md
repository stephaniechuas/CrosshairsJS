# Gate a build in CI

Use this guide to fail a micro-frontend's pipeline when its build is set up wrong or when its own code raises a finding. A gate on one team's findings never fails on another team's findings.

```mermaid
flowchart LR
	B["Build with ENABLE_CROSSHAIRS=true"]
	D["npx crosshairs doctor<br/><small>stamps and manifest in the output</small>"]
	T["Playwright with crosshairsGate<br/><small>new Yellow or Red from your own code</small>"]
	M["npx crosshairs manifest --check<br/><small>exit code 4 on drift</small>"]
	S["--strict<br/><small>exit code 5 on degraded evidence</small>"]
	B --> D --> M --> T --> S
```

## Check the build output

Run `doctor` after the build step, with `ENABLE_CROSSHAIRS=true` set for the build:

```sh
npx crosshairs doctor --mfe remote-search --dist dist
```

`doctor` exits with `4` when the manifest is missing or invalid, when the build output has no stamps, or when the plugin version doesn't match the runtime. It reads the built files, so it works on minified output. See [example `doctor` output](/examples#check-the-build-output).

## Check the observed reads and writes against the manifest

After a test run that stored sessions in `.crosshairs/`, run:

```sh
npx crosshairs manifest --check --mfe remote-search
```

It exits with `4` when the micro-frontend read or wrote a resource that its manifest doesn't approve. See [example `manifest --check` output](/examples#check-the-manifest-against-what-the-app-did).

## Fail on the team's own findings in Playwright

1. Read the snapshot at the end of each test and pass it to `crosshairsGate`:

	```ts
	import { crosshairsGate } from '@crosshairsjs/runtime';

	test.afterEach(async ({ page }) => {
		const snapshot = await page.evaluate(() => (window as any).__CROSSHAIRS__.snapshot());
		const result = crosshairsGate(snapshot, { mfe: 'remote-search' });
		expect(result.failures).toEqual([]);
	});
	```

	By default, the gate fails on Yellow and Red cards that `remote-search` wrote. It also fails when the collector dropped events, went over its time or memory budget, or marked the evidence as degraded. A `correlated` Red record never fails the gate.

2. To accept a known finding for now, pass its fingerprint from `crosshairs report`:

	```ts
	crosshairsGate(snapshot, { mfe: 'remote-search', allowFingerprints: ['fp-e72c0f7bc229'] });
	```

3. To accept a health condition that a test causes on purpose, pass `tolerate`:

	```ts
	crosshairsGate(snapshot, { mfe: 'remote-search', tolerate: { droppedEvents: true } });
	```

In a SIT build, the collector starts only when the tab opts in. Open the page with `?crosshairs=1` in the test.

## Fail on degraded evidence in CLI steps

Add `--strict` to a CLI command to make it exit with `5` when the evidence is degraded:

```sh
npx crosshairs report --writer remote-search --strict
```

The evidence is degraded when the collector dropped events, failed to deliver a payload, or could not attribute more than 60% of governance events. The [CLI reference](/reference/cli#exit-codes) lists every exit code.
