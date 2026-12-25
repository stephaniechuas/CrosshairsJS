# CLI

`@crosshairsjs/cli` reads the `.crosshairs/` store and answers offline. Install it in the workspace, then run it as `npx crosshairs`. Outside a workspace that has it, run `npx @crosshairsjs/cli`. A bare `npx crosshairs` asks the npm registry for a package named `crosshairs`, which is not CrosshairsJS.

The [example output](/examples) shows what most commands print.

No command calls an LLM or sends data anywhere, except `request`, which reads from a sink that you name.

## Per incident

| Command | Output |
|---|---|
| `incident [latest\|<id>]` | The frozen first-error incident, with its `causalityStatus` and the last events before the error. |
| `explain [latest\|<id>] [--ticket]` | What happened, who wrote the value, who crashed, and where to fix, with file and line. `--ticket` prints a ticket. |
| `explain --cards` | The current Yellow and Info cards, when nothing crashed. |
| `coverage [latest\|<id>]` | Why attribution failed for the incident, by cause. |
| `tail [-n N]` | The last N trail events, with the count of evicted and lost events. |
| `impact <target> [--depth N] [--no-ownership]` | The readers and writers around a resource, function, or micro-frontend. Depth 2 by default, 6 at most. |
| `map` | Which micro-frontend reads and writes each resource, and which resources have several writers. |

## Across sessions

| Command | Output |
|---|---|
| `report [--all] [--writer M] [--team T] [--rule R] [--ticket]` | Findings across every stored session, one row per fingerprint, grouped by team. `--all` adds `correlated` Red records and `observe` rules. |
| `report --scenario <id> [--run R] [--all]` | One test scenario across runs, from sessions the [Playwright fixture](./playwright) tagged: for each finding, in how many runs it appeared, and whether on the first attempt or only on a retry. Sessions with no scenario are left out and counted. Exit 1 when no session has the id, with the nearest ids. |
| `compliance` | Remotes that are unstamped or stale, missing manifests, and seams that aren't fully active. |
| `incidents [--writer M] [--victim M] [--status S] [--journey J]` | The incidents, filtered. |
| `journey <journeyId>` | Everything recorded under one journey, across sessions. |
| `diff <a.json> <b.json>` | New writers, new findings, findings not seen in `b`, new remotes, and build changes. |
| `status [--session <id>]` | The collector health report at session start and latest, and the registries. |
| `dashboard [--out file.html]` | A static, read-only HTML dashboard from the same data as `report`, `compliance`, and `incidents`. Micro-frontend names link to the `repository` in each manifest, read from `--manifests` (default `.`) and from the manifests the runtime saw. |
| `dashboard --ignore file` | Hides the findings in the platform owner's ignore file, which must have `"scope": "fleet"`. The fleet view never reads an MFE's file. |
| `artifacts [--mfe M] [--since-epoch N] [--route-epoch N] [--fingerprint F] [--limit N]` | The redacted per-finding artifacts, ordered by fingerprint. `--limit` is 50 by default and 512 at most. |

## For micro-frontend teams

| Command | Output |
|---|---|
| `init --mfe M --team T [--repository URL] [--host] [--force]` | Writes `crosshairs.manifest.json` and prints the build plugin setup. With `--host`, the manifest has `role: "host"`. `repository` comes from `--repository`, the micro-frontend's `package.json`, or the git `origin` remote. |
| `doctor [--mfe M] [--dist dir]` | Checks the manifest, the stamps in the build output, and the plugin version. An info line lists requests that the build rejects for want of a reason. Info lines say when the runtime saw the same manifest registered more than once, and, with `--dist`, which Module Federation name the bundle maps to its MFE id. Warns when the manifest has no `repository`. |
| `check --mfe M [--ignore file] [--no-ignore] [--strict]` | What `M` has to fix (its own findings and manifest drift), cross-team red and amber, findings that need triage, approvals and health. Exit 4 only for `M`'s own yellow or red findings or drift. Reads `./crosshairs.ignore.json` unless `--ignore` names another file. |
| `dashboard --mfe M [--out file.html] [--ignore file]` | The same as a static page, `dashboard-M.html`, with check boxes and **Ignore selected**, which copies an `ignore add` command. |
| `ignore add <fp>... [--mfe M] [--reason text] [--expires YYYY-MM-DD] [--ignore file]` | Adds or renews entries in the ignore file (scope `M`, or `fleet` without `--mfe`). Each fingerprint must be an item the artifacts show. A red item needs `--reason`. |
| `ignore list [--mfe M] [--ignore file]` | Each entry, and whether it is `active`, `expired`, `escalated` or `not-seen`. |
| `manifest --check [--mfe M]` | Checks the observed reads and writes against what the manifest asks for: `approved.read` and `approved.write`, and for window globals also `globals.reads`, `globals.writes` and `globals.requestedPermissions`. A request with an empty reason counts as rejected, as it is in the build, and is listed with the reason `no justification`. |
| `manifest --check --write --mfe M` | Opt-in. Adds `M`'s undeclared reads and writes to `M`'s manifest, each with an empty reason, and prints the diff. Window globals go to `globals.requestedPermissions`. A write that another MFE declares, or that has a red or clobber finding from `M`, is listed and not written. The build rejects each new request until the team writes its reason. |

## Hosted SIT and UAT

| Command | Output |
|---|---|
| `request --from <sink URL> [--header "Name: value"]` | Copies the store that a sink serves into `--dir`. `--header` can repeat, and `--header @file` reads one header per line. `CROSSHAIRS_TOKEN`, if set, goes as `Authorization: Bearer <token>`. Headers go only over HTTPS, or over HTTP to `localhost`. |
| `reset --yes` | Deletes the artifacts in `--dir`. |

## Options

| Option | Description |
|---|---|
| `--dir <path>` | The store folder. The default is `./.crosshairs`. |
| `--json` | JSON output, `cliSchemaVersion 2`. `explain --json` follows `schemas/explain.schema.json`. Every other command follows `schemas/cli.schema.json`. |
| `--manifests <dir>` | Where to look for `crosshairs.manifest.json` files. The default is the current folder. |
| `--strict` | Exit with `5` when the evidence is degraded. |
| `--no-also-affected` | `explain` only. Leaves out readers that haven't failed yet. |
| `--no-ownership` | `impact` only. Leaves out the edges from a micro-frontend to everything it owns. |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Done. |
| `1` | No artifact found, `impact` matched nothing, or no session loaded the MFE given to `check --mfe`. |
| `2` | A usage error (including an unknown `--mfe`, a value flag with no value, or an invalid ignore file), or a missing confirmation such as `reset --yes`. |
| `3` | `explain` found an incident whose `causalityStatus` is `unknown`. |
| `4` | A check failed: `manifest --check`, `doctor`, or `check --mfe` (only the MFE's own yellow or red findings and manifest drift). |
| `5` | The evidence is degraded and `--strict` was passed. |

## Ignore file

`crosshairs.ignore.json` lists findings a team has already noted. `check --mfe` and `dashboard --mfe` read `./crosshairs.ignore.json` unless `--ignore` names another file; the fleet dashboard reads only a file passed with `--ignore`. Schema: `schemas/crosshairs.ignore.schema.json`.

```json
{
  "ignoreVersion": 1,
  "scope": "remote-search",
  "entries": [
    { "fingerprint": "fp-e72c0f7bc229", "level": "yellow", "reason": "CART-12", "expires": "2027-01-31", "added": "2026-12-25" }
  ]
}
```

| Field | Meaning |
|---|---|
| `scope` | The MFE the file is for, or `fleet` for the platform owner's file. `check --mfe M` and `crosshairsGate({ mfe: M })` read only `M`'s file; the fleet dashboard and a gate with no `mfe` read only `fleet`. |
| `fingerprint` | One finding in one place, the same key as `report --ticket`'s dedupe key. A different rule, or the same problem on another value, is a new fingerprint. |
| `level` | `red`, `yellow`, `amber` or `info`: the level the item was ignored at. It shows again if its finding becomes worse. |
| `reason` | Why. Needed for `red`. |
| `expires` | Optional. The item shows again after the end of this day, in UTC. Renewing an expired entry needs a new date. |

## Report fields

`report` states what it observed. It never decides whether a finding is fixed.

| Field | Meaning |
|---|---|
| `firstSeen`, `lastSeen` | The session and sequence where the finding was first and last recorded. |
| `sessions`, `occurrences` | The number of stored sessions with the finding, and the total count. |
| `lastSeenBuildId` | The writer's `buildId` in the session where the finding was last seen. |
| `latestBuildId` | The writer's `buildId` in its newest stored session. |
| `seenInLatestSession` | Whether the finding is in the writer's newest stored session. |

## Older artifacts

The CLI migrates 0.2.0 artifacts, `schemaVersion 1`, as it reads them. It refuses an artifact with a newer schema and prints a message.
