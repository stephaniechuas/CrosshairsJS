# Roll out CrosshairsJS across teams

This guide is for the platform team that owns the Module Federation host. The rollout has seven steps:

```mermaid
flowchart TB
	subgraph Platform["Platform team"]
		direction LR
		A["Publish the packages<br/><small>internal npm registry</small>"]
		B["Set up the host<br/><small>boot, platform team, sink approver</small>"]
		C["Choose rule modes<br/><small>observe, warn, report</small>"]
		A --> B --> C
	end
	subgraph Teams["Each MFE team"]
		D["Onboard<br/><small>init, build plugin, doctor in CI</small>"]
	end
	subgraph Ongoing["Every week"]
		direction LR
		E["Track adoption<br/><small>compliance, dashboard</small>"]
		F["Send findings to backlogs<br/><small>report --ticket</small>"]
		G["Raise the bar<br/><small>crosshairsGate in Playwright</small>"]
		E --> F --> G
	end
	C --> D --> E
```

## Make the packages available

The six packages are on npm under the `@crosshairsjs` scope. Each team installs them by name and version, as [Add CrosshairsJS to your app](/guide/add-to-your-app#install-the-packages) shows. If your company installs packages only from an internal registry, mirror the `@crosshairsjs` packages there. All six packages share one version number. Upgrade them together.

## Set up the host

1. Add the build plugin, the runtime, and the adapter to the host, as [Add CrosshairsJS to your app](/guide/add-to-your-app) shows.
2. Name the team that receives platform findings, such as `unstamped-remote`. The default is `team-platform`.

	```ts
	boot({
		env: 'sit',
		manifests,
		policy: { platformTeam: 'team-web-platform' },
	});
	```

3. Decide who approves sinks that send data off the page. The 0.5.0 default assumes that it is the platform tech lead. That person's name goes in each sink's `approvedBy`.
4. Run the dev middleware in the shared dev server. For SIT and UAT, provide a sink behind your auth gateway. [Collect evidence from SIT and UAT](/guide/collect-from-sit-and-uat) has the steps.

## Choose how loud each rule is at first

Each rule has a mode per environment:

| Mode | What happens |
|---|---|
| `observe` | The collector records the finding. Nothing else. |
| `warn` | The collector also writes a console warning, once per new fingerprint. |
| `report` | The finding also goes into `crosshairs report`, the dashboard, and tickets. |

By default, in dev, `undeclared-read` is `observe`, `secret-write` and `causal-chain` are `report`, and the other rules are `warn`. In SIT and UAT, every rule is `report`. In SIT and UAT, the console output is off unless the tab opens with `?crosshairs-console=1`.

If the first weeks produce more findings than teams can triage, move the noisy rules to `observe` in SIT:

```ts
boot({
	env: 'sit',
	manifests,
	policy: {
		rules: {
			'undeclared-write': { modes: { sit: 'observe' } },
			'css-selector-bleed': { modes: { sit: 'observe' } },
		},
	},
});
```

The runtime ignores unknown rules and unknown modes. The [rules reference](/reference/rules) lists every rule.

## Onboard each team

Send each micro-frontend team these steps:

1. Run `npx crosshairs init --mfe <name> --team <team>` and commit `crosshairs.manifest.json`. Check that it has the micro-frontend's `repository`.
2. Add the build plugin with `ENABLE_CROSSHAIRS=true` in the dev, SIT, and UAT builds.
3. Ship `crosshairs.manifest.json` next to `remoteEntry.js`.
4. Add `npx crosshairs doctor --dist <build output>` to CI, as [Gate a build in CI](/guide/gate-a-build-in-ci) shows.

## Track adoption

Run `compliance` against the SIT store to see which remotes report stamped evidence:

```sh
npx crosshairs compliance
```

The output lists each remote with its stamp state, plugin version, manifest state, and tier. See [example `compliance` output](/examples#track-adoption). A remote that loads without stamps shows as `unstamped`, with an `unstamped-remote` finding for the platform team.

For a page to share, build the dashboard:

```sh
npx crosshairs dashboard --out crosshairs-dashboard.html
```

The dashboard is one static HTML file. To hide findings the platform team has already noted, keep a `crosshairs.ignore.json` with `"scope": "fleet"` in the platform repo and pass it with `--ignore`. Each MFE team gets its own page with `dashboard --mfe <id>`; see [Check your remote's health](/guide/check-remote-health). It shows a findings leaderboard by team, the contested resources, adoption, collector health per session, and the incidents.

## Watch the fleet's health

Run `npx crosshairs status --json` against a session and read `latest`. These fields matter most to a platform team:

| Field | What it shows |
|---|---|
| `attributionUnknown` | The count and share of events with no owner, with `byCause`. `compliance` shows the same share across sessions. |
| `droppedEvents` | Events lost to buffer overflow, queue overflow, or redaction failure. |
| `stage1.ledger.evicted` | Resources evicted from the last-writer ledger. |
| `stage1.manifestSchemaSkew` | Remotes whose manifest has an unsupported major `schemaVersion`. Their rules run as no-ops, and the other remotes are unaffected. |
| `stage1.manifestContested` | Runtime manifests refused because a different manifest, with another team or other approvals, was already registered for that build. Check who registered the second one. |
| `stage1.hostPolicy.policyVersion` | The host policy version that the session ran under. |

To build the backlog of permission requests, collect each remote's manifest in one folder. Then run `npx crosshairs permissions list --state pending --manifests <folder> --host-policy <your policy JSON>`. Decide each request with `permissions approve` or `permissions deny`, which write the grant into the policy file. [Decide permission requests](/reference/cli#decide-permission-requests) has the steps. On the dashboard, these requests show in the **Pending approval** column, not as findings.

Remotes archive the globals they no longer need, so a grant can outlive its use. Run `npx crosshairs doctor --mfe <id> --host-policy <your policy JSON>` in a remote's repo to list the grants its manifest doesn't declare, then drop them from the host policy. Each remote's `dormant-grant` findings in SIT show the same grants in use. Once no remote has a `dormant-grant` finding, set `requireDeclaration: true` in `hostPolicy` so that a grant counts only while the manifest declares the global.

## Send findings to each team's backlog

1. Print the findings across every stored session, grouped by team:

	```sh
	npx crosshairs report
	```

2. Print a ticket for each finding that you want a team to fix:

	```sh
	npx crosshairs report --writer remote-react --ticket
	```

	Each ticket carries a dedupe key, as in the [example ticket](/examples#print-a-finding-as-a-ticket). The same finding in another session, tab, or build gets the same key, so it maps to one ticket. The finding goes to the team that wrote the value, not to the team whose code crashed.

3. Set the status in your tracker. `crosshairs report` never marks a finding fixed. It shows `seenInLatestSession`, `lastSeenBuildId`, and `latestBuildId`, so the team can confirm a fix before it closes the ticket.

For automation, every command takes `--json`. The output follows `schemas/cli.schema.json`.

## Answer questions about the fleet

Once the teams send evidence, [govern shared state across teams](/adopt/govern) shows how to answer the questions that come up: who owns a contested resource, what a change will break, and what a release changed.

## Raise the bar

When a team has cleared its backlog, add `crosshairsGate({ mfe })` to its Playwright tests, or use the [Playwright fixture](/reference/playwright) with `crosshairs: { mfe }`, which runs the gate after every test. The gate fails on new Yellow and Red findings that the team's own code writes, and on degraded evidence. Accept known findings with `allowFingerprints` while the team works through them.
