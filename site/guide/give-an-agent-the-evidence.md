# Give a coding agent the evidence

Use this guide when a coding agent drives your app with Playwright and needs to know what broke. The agent gets a small, redacted, and ordered slice of findings instead of the whole event buffer, which can hold 512 events.

The agent's loop starts with a test:

```mermaid
flowchart TB
	T["1. Write or run a Playwright test for the journey"]
	F["2. The test fails, or the agent sees a bug"]
	X["3. Call exportArtifacts() on the page<br/><small>or npx crosshairs artifacts --json on the store</small>"]
	R["4. Read each finding<br/><small>fixLocation, violatedContract, fingerprint</small>"]
	Q["5. Is fixLocation in the agent's own MFE?"]
	C["Change the code"]
	K["File a ticket for the owning team<br/><small>npx crosshairs explain --ticket</small>"]
	P["6. Run the test again until it passes"]
	T --> F --> X --> R --> Q
	Q -->|Yes| C --> P
	Q -->|No| K
	classDef question fill:#ffffff,stroke:#dadce0,color:#1f2937
	class Q question
```

## Read the artifacts from the page

With the [Playwright fixture](/reference/playwright), a failing test already has `crosshairs-artifacts.json`, `crosshairs-snapshot.json` and `crosshairs-incident.json` attached to it in the report. Without it, in the Playwright test or script that the agent runs, call `exportArtifacts` on the page after the steps that reproduce the problem:

```ts
const result = await page.evaluate(() =>
	(window as any).__CROSSHAIRS__.exportArtifacts({ mfeId: 'remote-react', limit: 20 }),
);
```

The result is `{ schemaVersion, artifacts, matched, truncated }`. `matched` counts every artifact that fits the filter. `truncated` is `true` when the `limit` cut the list.

In SIT, open the page with `?crosshairs=1`, or the collector doesn't start.

## Read the artifacts from the store

When the sessions are already in `.crosshairs/`, the agent can run the CLI instead:

```sh
npx crosshairs artifacts --mfe remote-react --limit 20 --json
```

The CLI reads `latest.json` and returns the same result shape.

## Filter the slice

| Filter | CLI flag | Keeps |
|---|---|---|
| `mfeId` | `--mfe` | Artifacts owned by this micro-frontend. |
| `fingerprint` | `--fingerprint` | One finding. |
| `sinceEpoch` | `--since-epoch` | Artifacts from this mount epoch or later. |
| `routeEpoch` | `--route-epoch` | Artifacts from exactly this route epoch. |
| `limit` | `--limit` | The first N artifacts. The default is 50 and the maximum is 512. |

A filter that matches nothing returns `artifacts: []`, `matched: 0`, and `truncated: false`. It never throws.

To check only what happened after the agent's last fix, remount the micro-frontend and filter on the new mount epoch with `sinceEpoch`.

## Give the agent the fields it needs

Each artifact is one finding. The fields that an agent uses most are:

- `fixLocation`: the file, line, and function to change.
- `violatedContract`: the rule, the manifest field it concerns, and a one-sentence summary.
- `sink`: the resource and the mount and route epochs.
- `fingerprint`: a stable id, so the agent can tell whether a finding is new.

The [artifact reference](/reference/artifacts) lists every field.

## Why the output is stable

Artifacts are ordered by fingerprint, then by artifact id. The same steps give the same artifacts in the same order. An agent can diff two runs to see what its change fixed.

Artifacts carry keys and types only, never values. URLs are reduced to parameterized paths. The `redaction` field on each artifact records both policies.
