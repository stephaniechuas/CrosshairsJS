# Gate a build in CI

CrosshairsJS never blocks app code. The runtime only records what each micro-frontend does. To stop a change before it merges, add the checks on this page to a micro-frontend's pipeline. Each check fails the pipeline step with a non-zero exit code or a failed test.

| Check | What it catches | When to run it |
|---|---|---|
| `crosshairs doctor` | A build that ships without stamps or a manifest, with a plugin version that doesn't match the runtime, or with a request that has no reason | After the build step |
| `crosshairs manifest --check` | Reads and writes of shared state that the manifest doesn't declare, and requests that have no reason | After the tests store sessions |
| `crosshairsGate` | New Yellow and Red findings from the team's own code | In each Playwright test |
| `--strict` | Evidence too degraded to trust | On any CLI step |

A gate on one team's findings never fails on another team's findings.

## Catch a build without stamps or a manifest

A remote that ships without stamps still loads, but CrosshairsJS can't name its functions. Run `doctor` after the build step, with `ENABLE_CROSSHAIRS=true` set for the build:

```sh
npx crosshairs doctor --mfe remote-search --dist dist
```

A build that passes prints an `ok` line for each check. This excerpt shows three of them:

```text
$ npx crosshairs doctor --mfe remote-react --manifests remote-react --dist dist-sit/remote-react
Doctor for remote-react: OK
  ok   manifest present: found for remote-react
  ok   stamps in build output: stamp format 1, plugin 0.5.0 in ./dist-sit/remote-react
  ok   plugin up to date: plugin 0.5.0, runtime 0.5.0
```

`doctor` exits with `4` when the manifest is missing or invalid, when the build output has no stamps, when the plugin version doesn't match the runtime, or when a request that `manifest --check --write` added still has an empty reason. It reads the built files, so it works on minified output. The [example output](/examples#check-the-build-output) shows every line.

## Catch reads and writes that the manifest doesn't approve

The manifest is the team's contract for shared state. When code drifts from it, other teams lose track of who writes what. After a test run that stored sessions in `.crosshairs/`, run:

```sh
npx crosshairs manifest --check --mfe remote-search
```

It exits with `4` when the micro-frontend read or wrote a resource that its manifest doesn't declare: `approved.read` and `approved.write`, and for window globals `globals.reads`, `globals.writes` and `globals.requestedPermissions`. It also exits with `4` while a request that `--write` added has an empty reason. See [example `manifest --check` output](/examples#check-the-manifest-against-what-the-app-did), and [add what the tests saw to your manifest](check-remote-health#add-what-the-tests-saw-to-your-manifest).

## Catch new findings from your own code

The gate fails a Playwright test when the team's own code raises a Yellow or Red finding, such as an overwrite of a value that another team wrote.


The [Playwright fixture](../reference/playwright) runs this gate after every test and turns the tab on, with the same options: `test.use({ crosshairs: { mfe: 'remote-search' } })`. Without it:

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
	// or the same list as check --mfe and the dashboard:
	crosshairsGate(snapshot, { mfe: 'remote-search', ignore: JSON.parse(readFileSync('crosshairs.ignore.json', 'utf8')) });
	```

3. To accept a health condition that a test causes on purpose, pass `tolerate`:

	```ts
	crosshairsGate(snapshot, { mfe: 'remote-search', tolerate: { droppedEvents: true } });
	```

In a SIT build, the collector starts only when the tab opts in. Open the page with `?crosshairs=1` in the test.

## Catch degraded evidence

A check that passed on degraded evidence may have missed a finding. Add `--strict` to a CLI command to make it exit with `5` when the evidence is degraded:

```sh
npx crosshairs report --writer remote-search --strict
```

The evidence is degraded when the collector dropped events, failed to deliver a payload, or could not attribute more than 60% of governance events. The [CLI reference](/reference/cli#exit-codes) lists every exit code.
