<!-- Generated from site/reference/cli.md by scripts/package-references.mjs. Edit that page, then run the script. -->

# CLI

Reference for `@crosshairsjs/cli` 0.5.0. The same page is on the [docs site](https://stephaniechuas.github.io/CrosshairsJS/reference/cli).

`@crosshairsjs/cli` reads the `.crosshairs/` store and answers offline. Install it in the workspace, then run it as `npx crosshairs`. Outside a workspace that has it, run `npx @crosshairsjs/cli`. A bare `npx crosshairs` asks the npm registry for a package named `crosshairs`, which is not CrosshairsJS.

The [example output](https://stephaniechuas.github.io/CrosshairsJS/examples) shows what most commands print.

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
| `report [--all] [--writer M] [--team T] [--rule R] [--ticket]` | Findings across every stored session, one row per fingerprint, grouped by team. `--all` adds `correlated` Red records and `observe` rules. A window global that a remote requested and the host hasn't decided yet is counted per team as `pendingApproval`, not as a finding. |
| `report --scenario <id> [--run R] [--all]` | One test scenario across runs, from sessions the [Playwright fixture](https://stephaniechuas.github.io/CrosshairsJS/reference/playwright) tagged: for each finding, in how many runs it appeared, and whether on the first attempt or only on a retry. Sessions with no scenario are left out and counted. Exit 1 when no session has the id, with the nearest ids. |
| `compliance` | Remotes that are unstamped or stale, missing manifests, and seams that aren't fully active. |
| `incidents [--writer M] [--victim M] [--status S] [--journey J]` | The incidents, filtered. |
| `journey <journeyId>` | Everything recorded under one journey, across sessions. |
| `diff <a.json> <b.json>` | New writers, new findings, findings not seen in `b`, new remotes, and build changes. |
| `status [--session <id>]` | The collector health report at session start and latest, and the registries. |
| `dashboard [--out file.html]` | A static, read-only HTML dashboard from the same data as `report`, `compliance`, and `incidents`. The violation leaderboard shows pending requests in their own **Pending approval** column. Micro-frontend names link to the `repository` in each manifest, read from `--manifests` (default `.`) and from the manifests the runtime saw. |
| `dashboard --ignore file` | Hides the findings in the platform owner's ignore file, which must have `"scope": "fleet"`. The fleet view never reads an MFE's file. |
| `artifacts [--mfe M] [--since-epoch N] [--route-epoch N] [--fingerprint F] [--limit N]` | The redacted per-finding artifacts, ordered by fingerprint. `--limit` is 50 by default and 512 at most. |

## For micro-frontend teams

| Command | Output |
|---|---|
| `init --mfe M --team T [--repository URL] [--host] [--force]` | Writes `crosshairs.manifest.json` and prints the build plugin setup. With `--host`, the manifest has `role: "host"`. `repository` comes from `--repository`, the micro-frontend's `package.json`, or the git `origin` remote. |
| `doctor [--mfe M] [--dist dir] [--base ref] [--host-policy file]` | Checks the manifest, the stamps in the build output, and the plugin version. An info line lists requests that the build rejects for want of a reason. Info lines say when the runtime saw the same manifest registered more than once, and, with `--dist`, which Module Federation name the bundle maps to its MFE id. Warns when the manifest has no `repository`. For [archived globals](#archive-a-global-the-mfe-no-longer-needs), it fails on an invalid `globals.archived` entry or one past the retention window, and warns from 15 days before the window ends. It warns about each window global that the manifest on `--base` declares and this manifest neither declares nor archives, with the `permissions archive` command. With `--host-policy`, an info line lists the host's grants for globals that the manifest doesn't declare. |
| `check --mfe M [--ignore file] [--no-ignore] [--strict]` | What `M` has to fix (its own findings and manifest drift), cross-team red and amber, findings that need triage, approvals and health. Exit 4 only for `M`'s own yellow or red findings or drift. Reads `./crosshairs.ignore.json` unless `--ignore` names another file. |
| `dashboard --mfe M [--out file.html] [--ignore file]` | The same as a static page, `dashboard-M.html`, with check boxes and **Ignore selected**, which copies an `ignore add` command. |
| `ignore add <fp>... [--mfe M] [--reason text] [--expires YYYY-MM-DD] [--ignore file]` | Adds or renews entries in the ignore file (scope `M`, or `fleet` without `--mfe`). Each fingerprint must be an item the artifacts show. A red item needs `--reason`. |
| `ignore list [--mfe M] [--ignore file]` | Each entry, and whether it is `active`, `expired`, `escalated` or `not-seen`. |
| `manifest --check [--mfe M]` | Checks the observed reads and writes against what the manifest asks for: `approved.read` and `approved.write`, and for window globals also `globals.reads`, `globals.writes` and `globals.requestedPermissions`. A request with an empty reason counts as rejected, as it is in the build, and is listed with the reason `no justification`. Declared window globals that no session touched are listed as `unusedGlobals`, with the `permissions archive` command. They never fail the check. |
| `manifest --check --write --mfe M` | Opt-in. Adds `M`'s undeclared reads and writes to `M`'s manifest, each with an empty reason, and prints the diff. Window globals go to `globals.requestedPermissions`. A write that another MFE declares, or that has a red or clobber finding from `M`, is listed and not written. The build rejects each new request until the team writes its reason. A global in `globals.archived` within the retention window is put back instead of requested again. `--host-policy file` sets the window. |
| `permissions archive <key> --mfe M [--base ref]` | Moves the window global `key` from `M`'s `globals.reads`, `globals.writes` or `globals.requestedPermissions` to `globals.archived`, with today's UTC date. If the team already deleted it, the entry comes from the manifest on `--base`. |
| `permissions restore <key> --mfe M [--host-policy file]` | Puts the newest archived entry for `key` back in the list it came from, at the end. It's refused after the retention window. |
| `permissions prune --mfe M [--host-policy file]` | Deletes the archived entries that are past the retention window. |

## For the platform team

These commands read the manifests under `--manifests` and the host policy JSON that the host imports into `boot({ hostPolicy })`. Run them in the host repo.

| Command | Output |
|---|---|
| `permissions list [--mfe M] [--state S] [--host-policy file]` | Every window global that the remotes request in `globals.reads`, `globals.writes`, `globals.requestedPermissions`, or as a `win::` entry in `approved.read` or `approved.write`, with its state. The counts cover every state for the MFE in `--mfe`, or for all MFEs. `--state pending` lists only the requests that wait for the host. Without `--host-policy`, the state is `unknown`. |
| `permissions approve <key> --mfe M --host-policy file [--access A] [--ref <repository>@<sha>] [--ticket-ref ID]` | Writes an approved grant for `M`'s request into the host policy file. |
| `permissions deny <key> --mfe M --host-policy file [--access A] [--ticket-ref ID]` | Writes a denial into the host policy file. Where the same access was approved, the grant is `revoked`. |

## Decide permission requests

List the requests that wait for the host:

```sh
npx crosshairs permissions list --state pending --manifests remotes --host-policy src/host-policy.json
```

Each request has one of these states:

| State | Meaning |
|---|---|
| `pending` | No grant decides the request yet. |
| `partial` | The host approved part of the access, for example the read of a `readwrite` request. |
| `approved` | A grant pinned to a commit SHA approves every access the request asks for. |
| `host-allowed` | The host's `allow` list covers the global. |
| `denied`, `revoked` | A grant denies or revokes the access. A denial wins over any approval. |
| `no-justification` | The request has an empty reason, so the build rejects it. |
| `unknown` | No `--host-policy` was given. |

For a pattern request such as `app.*`, the runtime decides each key on its own. When the host has a grant for a key that the pattern covers, the row's note names it.

To approve a request, run:

```sh
npx crosshairs permissions approve __CART_TOTAL__ --mfe cart --host-policy src/host-policy.json --ticket-ref PLAT-123
```

The grant is pinned to the request's `repoRef`. If the request has no `repoRef`, pass `--ref <repository>@<40-character commit SHA>`. The runtime ignores an approval without a full commit SHA. `--access` approves less than the request asks for, never more. The command refuses a global that `M` doesn't request, and a request that the build rejects for want of a reason.

The new grant replaces the earlier grants for the same MFE, key, and access. A grant for the other access stays, so denying the write of a key keeps its read approval. The runtime reads an approved write as covering the read. So approving the write also drops a read denial. A deny of only the read is refused while a write approval stands, exact or by a pattern, because an approved write covers the read. Nothing is written. A denial on a pattern that covers the key still wins, and the command prints a warning. `--ticket-ref` records the ticket of the decision as `ticketRef` on the grant, and `permissions list` shows it. The runtime ignores `ticketRef`.

Commit the host policy file in the host repo. The runtime reads the new grants on the next page load.

## Archive a global the MFE no longer needs

The host approves a window global for a remote in a grant. The remote's manifest decides whether the grant still counts: the runtime counts a grant only while the manifest declares the global. When the remote stops using a global, archive it instead of deleting the line:

```sh
npx crosshairs permissions archive __CART_TOTAL__ --mfe cart
```

The entry moves to `globals.archived` with the date and the grant's commit reference. If a revert brings the global back within 90 days, `permissions restore` or `manifest --check --write` puts the entry back, and the host's grant counts again. After 90 days `doctor` fails until you run `permissions prune`, and the remote has to request the global again. The host sets another window with `archiveRetentionDays` in its policy. The runtime never reads a clock for this. `doctor` checks the dates in the remote's CI.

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
| `--base <ref>` | `doctor` and `permissions archive`. The git branch or commit to compare the manifest with. The default is `origin/$GITHUB_BASE_REF` on GitHub Actions, else `origin/HEAD`. Outside a git work tree there is nothing to compare. |
| `--host-policy <file>` | `doctor`, `permissions` and `manifest --write`. The host's policy as JSON, the object the host passes to `boot({ hostPolicy })`. Its `archiveRetentionDays` sets the retention window. `permissions approve` and `deny` write to it. |
| `--state <state>` | `permissions list` only. Lists only the requests in this state, for example `pending`. |
| `--access <read\|write\|readwrite>` | `permissions approve` and `deny`. The access to decide. The default is the access the request asks for. |
| `--ref <repository>@<sha>` | `permissions approve` only. The commit to pin the approval to, when the request has no `repoRef`. |
| `--ticket-ref <id>` | `permissions approve` and `deny`. The ticket of the decision, written as `ticketRef` on the grant. |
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
| `pendingApproval` | Whether the finding is only a window-global request that the host hasn't decided yet, in the newest session that recorded it. `byTeam` counts these rows as `pendingApproval` and leaves them out of `findings`, `red`, `yellow`, and `info`. A denied or revoked request stays a finding. |

## Older artifacts

The CLI migrates 0.2.0 artifacts, `schemaVersion 1`, as it reads them. It refuses an artifact with a newer schema and prints a message.
