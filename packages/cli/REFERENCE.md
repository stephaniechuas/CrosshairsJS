# @crosshairsjs/cli reference

For agents. Every command and flag. Docs for people: https://stephaniechuas.github.io/CrosshairsJS/reference/cli

Run as `npx crosshairs <command>` in a workspace that has `@crosshairsjs/cli` installed, else `npx @crosshairsjs/cli <command>`. Offline: no command sends anything, except `request`, which reads from the sink in `--from`. No command calls an LLM.

## Index

- [Global flags](#global-flags)
- [Exit codes](#exit-codes)
- Per incident: [`incident`](#incident) [`explain`](#explain) [`coverage`](#coverage) [`tail`](#tail) [`impact`](#impact) [`map`](#map) [`artifacts`](#artifacts)
- Across sessions: [`report`](#report) [`compliance`](#compliance) [`incidents`](#incidents) [`journey`](#journey) [`diff`](#diff) [`status`](#status) [`dashboard`](#dashboard)
- MFE teams: [`check`](#check) [`ignore`](#ignore) [`manifest`](#manifest) [`init`](#init) [`doctor`](#doctor)
- Platform team: [`permissions`](#permissions)
- Store: [`request`](#request) [`reset`](#reset) [`help`](#help)

## Global flags

| Flag | Value | Default |
|---|---|---|
| `--dir` | store folder | `./.crosshairs` |
| `--json` | none. JSON on stdout, `cliSchemaVersion 2`, `schemas/cli.schema.json` (explain: `schemas/explain.schema.json`) | off |
| `--manifests` | folder searched for `crosshairs.manifest.json` | `.` |
| `--strict` | none. Exit 5 when the evidence is degraded, on `explain --cards`, `report`, `compliance`, `status`, `check` | off |

A value flag with no value is a usage error (exit 2).

## Exit codes

| Code | Meaning |
|---|---|
| `0` | done |
| `1` | not found: no artifact, nothing matched, no session for the MFE, missing file |
| `2` | usage error, or a confirmation missing |
| `3` | `explain`: `causalityStatus` is `unknown` |
| `4` | a check failed: `manifest --check`, `doctor`, `check`, `manifest --write` with skipped entries |
| `5` | degraded evidence with `--strict` |

## `incident`

`crosshairs incident [latest|<id>]`

- Reads: `incident-latest.json` or `incidents/<id>.json`.
- Writes: nothing.
- JSON kind: `incident`.
- Exit: 0, 1.
- Example: `npx crosshairs incident latest --json`

## `explain`

`crosshairs explain [latest|<id>] [--ticket] [--no-also-affected]`
`crosshairs explain --cards`

- Reads: the incident, `latest.json`, manifests under `--manifests`.
- Writes: nothing.
- JSON kind: `explain`. `ticket` with `--ticket`. `explain-cards` with `--cards`.
- Exit: 0, 1, 3. `--cards`: 1 without `latest.json`, 5 with `--strict`.
- Example: `npx crosshairs explain latest --json`

## `coverage`

`crosshairs coverage [latest|<id>]`

- Reads: the incident, and that incident's own session snapshot from the store, else `latest.json` when it is the same session.
- Writes: nothing.
- JSON kind: `coverage`.
- Exit: 0, 1.
- Example: `npx crosshairs coverage latest`

## `tail`

`crosshairs tail [-n N]`

- Reads: `latest.json`. `N` defaults to 20.
- Writes: nothing.
- JSON kind: `tail`.
- Exit: 0, 1.
- Example: `npx crosshairs tail -n 8`

## `impact`

`crosshairs impact <target> [--depth N] [--no-ownership]`

- `target`: a resource id, a function, or an MFE. `--depth` defaults to 2, capped at 6.
- Reads: `latest.json`.
- Writes: nothing.
- JSON kind: `impact`.
- Exit: 0, 1 when nothing matched, 2 without `target`.
- Example: `npx crosshairs impact storage::local::shared:prefs`

## `map`

`crosshairs map`

- Reads: `latest.json`.
- Writes: nothing.
- JSON kind: `map`.
- Exit: 0, 1.
- Example: `npx crosshairs map --json`

## `artifacts`

`crosshairs artifacts [--mfe M] [--fingerprint F] [--since-epoch N] [--route-epoch N] [--limit N]`

- Redacted per-finding artifacts, ordered by fingerprint. `--limit` defaults to 50, max 512.
- Reads: `latest.json`.
- Writes: nothing.
- JSON: `{ schemaVersion, artifacts, matched, truncated }`, `schemas/artifact.schema.json`.
- Exit: 0, 1 when nothing matched, 2 when a number flag isn't a whole number.
- Example: `npx crosshairs artifacts --mfe remote-react --json`

## `report`

`crosshairs report [--all] [--writer M] [--team T] [--rule R] [--ticket]`
`crosshairs report --scenario <id> [--run R] [--all]`

- One row per fingerprint, grouped by team. `--all` adds `correlated` Red records and `observe` rules. A pending window-global request counts as `pendingApproval`, not as a finding. Never marks a finding fixed.
- `--scenario`: one Playwright scenario across runs.
- Reads: the whole store.
- Writes: nothing.
- JSON kind: `report`. `ticket` with `--ticket`. `scenario` with `--scenario`.
- Exit: 0, 1 with an empty store or no session for the scenario, 2 for `--run` without `--scenario`, 5 with `--strict`.
- Example: `npx crosshairs report --team team-cart --json`

## `compliance`

`crosshairs compliance`

- Unstamped or stale remotes, missing manifests, surfaces not fully active.
- Reads: the whole store.
- Writes: nothing.
- JSON kind: `compliance`.
- Exit: 0, 1 with an empty store, 5 with `--strict`.
- Example: `npx crosshairs compliance`

## `incidents`

`crosshairs incidents [--writer M] [--victim M] [--status S] [--journey J]`

- Reads: the store's incident list.
- Writes: nothing.
- JSON kind: `incidents`.
- Exit: 0.
- Example: `npx crosshairs incidents --writer remote-react`

## `journey`

`crosshairs journey <journeyId>`

- Reads: the whole store.
- Writes: nothing.
- JSON kind: `journey`.
- Exit: 0, 1 when no session or incident has the id, 2 without the id.
- Example: `npx crosshairs journey checkout`

## `diff`

`crosshairs diff <a.json> <b.json>`

- Two snapshot files: new writers, findings new in `b`, findings not seen in `b`, new remotes, build changes. Not seen is not fixed.
- Reads: the two files.
- Writes: nothing.
- JSON kind: `diff`.
- Exit: 0, 2 without two valid snapshots.
- Example: `npx crosshairs diff before.json after.json`

## `status`

`crosshairs status [--session <id>]`

- Health at session start and latest, and the registries.
- Reads: `latest.json`, or the newest stored snapshot of `--session`.
- Writes: nothing.
- JSON kind: `status`.
- Exit: 0, 1, 5 with `--strict`.
- Example: `npx crosshairs status`

## `dashboard`

`crosshairs dashboard [--out file.html] [--ignore file]`
`crosshairs dashboard --mfe M [--out file.html] [--ignore file]`

- Static read-only HTML. Fleet view reads only an ignore file with scope `fleet`. `--mfe` view reads `./crosshairs.ignore.json` unless `--ignore`.
- Reads: the whole store, manifests under `--manifests`.
- Writes: `<dir>/dashboard.html`, or `<dir>/dashboard-<mfe>.html`, or `--out`.
- JSON kind: `dashboard-written`.
- Exit: 0, 1 when an `--ignore` file is missing, 2 for a wrong scope.
- Example: `npx crosshairs dashboard --mfe remote-search`

## `check`

`crosshairs check --mfe M [--ignore file] [--no-ignore]`

- What `M` has to fix, cross-team Red and Amber, findings that need triage, drift, approvals, health.
- Reads: the whole store, manifests, `./crosshairs.ignore.json` unless `--ignore` or `--no-ignore`.
- Writes: nothing.
- JSON kind: `mfe-check`.
- Exit: 0, 1 when no session loaded `M`, 2 for an unknown MFE or both ignore flags, 4 for `M`'s own Yellow or Red findings or drift, 5 with `--strict`.
- Example: `npx crosshairs check --mfe remote-search --json`

## `ignore`

`crosshairs ignore add <fp>... [--mfe M] [--reason text] [--expires YYYY-MM-DD] [--ignore file]`
`crosshairs ignore list [--mfe M] [--ignore file]`

- Scope: `M`, or `fleet` without `--mfe`. A Red item needs `--reason`. Each fingerprint must be in the store.
- Reads: the store, manifests, the ignore file.
- Writes: `add` writes `./crosshairs.ignore.json` or `--ignore`. `list` writes nothing.
- JSON kind: `ignore-add`, `ignore-list`.
- Exit: 0, 1 for a fingerprint not in the store or a missing file on `list`, 2 for a missing reason, a bad date or a wrong scope.
- Example: `npx crosshairs ignore add fp-e72c0f7bc229 --mfe remote-search --reason CART-12 --expires 2027-01-31`

## `manifest`

`crosshairs manifest --check [--mfe M]`
`crosshairs manifest --check --write --mfe M [--host-policy file]`

- `--check`: observed reads and writes against `approved.*` and `globals.*`. A request with an empty reason counts as rejected. Lists `unusedGlobals`.
- `--write`: adds `M`'s undeclared reads and writes with an empty reason each, prints the diff. Restores a global archived within the retention window.
- Reads: the whole store, manifests.
- Writes: `--write` edits `M`'s `crosshairs.manifest.json`. `--check` writes nothing.
- JSON kind: `manifest-check`, `manifest-write`.
- Exit: 0, 1 with an empty store, 2 for `--write` without `--mfe`, 4 for drift, a rejected request, no manifest, or skipped entries on `--write`.
- Example: `npx crosshairs manifest --check --mfe remote-wishlist`

## `init`

`crosshairs init --mfe M --team T [--repository URL] [--host] [--force]`

- `--mfe`: letters, digits, `@ / . _ -`, 1 to 80 characters. `repository` from `--repository`, else `package.json`, else the git `origin`. `--host` writes `"role": "host"`.
- Writes: `<--manifests>/crosshairs.manifest.json`. Refuses an existing file without `--force`.
- JSON kind: `init`.
- Exit: 0, 2 when the file exists or a flag is missing.
- Example: `npx crosshairs init --mfe remote-search --team team-search`

## `doctor`

`crosshairs doctor [--mfe M] [--dist dir] [--base ref] [--host-policy file]`

- Checks the manifest, stamps in `--dist`, plugin version, archived globals and their retention window, globals dropped since `--base`, dormant host grants with `--host-policy`. Warns when `repository` is missing.
- Reads: manifests, the build output, the store when present, `git` for `--base` (default `origin/$GITHUB_BASE_REF`, else `origin/HEAD`).
- Writes: nothing.
- JSON kind: `doctor`.
- Exit: 0, 4 on a failed check, 1 or 2 for a missing or invalid `--host-policy` file.
- Example: `npx crosshairs doctor --mfe remote-search --dist dist`

## `permissions`

`crosshairs permissions list [--mfe M] [--state S] [--host-policy file]`
`crosshairs permissions approve <key> --mfe M --host-policy file [--access A] [--ref <repository>@<sha>] [--ticket-ref ID]`
`crosshairs permissions deny <key> --mfe M --host-policy file [--access A] [--ticket-ref ID]`
`crosshairs permissions archive <key> --mfe M [--base ref]`
`crosshairs permissions restore <key> --mfe M [--host-policy file]`
`crosshairs permissions prune --mfe M [--host-policy file]`

- `--state`: `pending`, `partial`, `approved`, `host-allowed`, `denied`, `revoked`, `no-justification`. `unknown` without `--host-policy`.
- `--access`: `read`, `write`, `readwrite`. Default: what the request asks. Never more.
- `approve` pins the grant to a 40-character commit SHA from `--ref` or the request's `repoRef`. `--ticket-ref` is stored as `ticketRef`.
- Retention window: 90 days, or the host policy's `archiveRetentionDays`.
- Reads: manifests, the host policy file.
- Writes: `approve` and `deny` write the host policy JSON. `archive`, `restore`, `prune` write `M`'s manifest. `list` writes nothing.
- JSON kind: `permissions-list`, `permissions-decide`, `permissions`.
- Exit: 0, 1 when the MFE, key or file isn't found, 2 for a usage error or a refused decision.
- Example: `npx crosshairs permissions approve __CART_TOTAL__ --mfe cart --host-policy src/host-policy.json --ticket-ref PLAT-123`

## `request`

`crosshairs request --from <sink URL> [--header "Name: value"]...`

- `--header` repeats. `--header @file` reads one header per line. `CROSSHAIRS_TOKEN` goes as `Authorization: Bearer <token>`. Headers only over HTTPS, or HTTP to `localhost`.
- Reads: `GET <from>/artifacts` and each file it lists.
- Writes: the files into `--dir`.
- JSON kind: `request`.
- Exit: 0, 1 when nothing was copied, 2 for a bad header.
- Example: `npx crosshairs request --from https://sink.example.internal/__crosshairs`

## `reset`

`crosshairs reset --yes`

- Writes: deletes `.json`, `.jsonl` and dashboard files in `--dir`, `incidents/` and `sessions/`.
- JSON kind: `reset`.
- Exit: 0, 2 without `--yes`.
- Example: `npx crosshairs reset --yes`

## `help`

`crosshairs help`, or no command. Prints the usage. Exit 0. An unknown command prints the usage and exits 2.
