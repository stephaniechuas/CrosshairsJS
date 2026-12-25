# Check your remote's health and permissions

Use this guide when your team owns one remote and wants to see what it does to shared state, before the platform team or another team reports it. Run the commands from the folder that holds `.crosshairs/` after a test run, or after you [copy a SIT store](/guide/collect-from-sit-and-uat#query-the-store-from-your-machine).

## See everything for your remote at once

One command shows what your team has to fix, what links you to other teams, your manifest drift, approvals and health:

```sh
npx crosshairs check --mfe remote-search
npx crosshairs dashboard --mfe remote-search   # the same, as .crosshairs/dashboard-remote-search.html
```

- **Yours to fix:** findings your remote wrote, and manifest drift. Only these set exit code 4, so `check --mfe` can run in your CI without failing on another team's bug.
- **Cross-team red:** another team's finding that broke your remote (a confirmed causal chain), or their yellow or red card on a value you read. The fix is on their side; the dedupe key is their ticket.
- **Cross-team amber:** a heads-up, such as another team writing the same value, with no break seen yet.
- **Needs triage:** findings with no known writer on values you use.

To stop seeing a finding you have already noted, add it to `crosshairs.ignore.json` in your repo. On the page, tick the items and press **Ignore selected**, which copies the command:

```sh
npx crosshairs ignore add fp-e72c0f7bc229 --mfe remote-search --reason "CART-12, fixed in the next release" --expires 2027-01-31
npx crosshairs ignore list --mfe remote-search
```

A red item needs a reason. An ignored item shows again after its expiry date (the end of that day, in UTC), or when its finding gets worse. The page and `check` always show how many items are hidden; `--no-ignore` shows them all. Manifest drift can't be ignored. [Gate a build in CI](/guide/gate-a-build-in-ci) reads the same file.

## See your own findings

Filter the report to findings that your remote wrote:

```sh
npx crosshairs report --writer remote-search
```

Each row is one fingerprint, with the sessions it appeared in and whether it is in your remote's latest session. See [example `report` output](/examples#report-findings-by-team).

## Check reads and writes against your manifest

```sh
npx crosshairs manifest --check --mfe remote-search
```

`manifest --check` lists each undeclared read and write with the fix: add it to the manifest or stop the access. It also lists approvals that the sessions never used. It exits with `4` when anything doesn't match.

## Add what the tests saw to your manifest

After your Playwright tests store sessions, `--write` adds each undeclared read and write to your manifest instead of you editing the JSON by hand:

```sh
npx crosshairs manifest --check --write --mfe remote-search
```

It prints what it added:

```text
Manifest write · remote-search · remote-search/crosshairs.manifest.json

+ approved.write: storage::local::search:recent, approved.reasons ""
+ approved.read: storage::local::shared:locale, approved.reasons ""
+ globals.requestedPermissions: __THEME__ (read), reason ""

Not written (decide these by hand):
  storage::local::shared:prefs (write): shell declares this write; agree on one writer, or list it in multiWriter

No reason yet for 3 request(s): storage::local::search:recent, storage::local::shared:locale, win::__THEME__.
The build rejects each one, with the reason "no justification", until you write why the MFE needs it. Review the diff and commit.
```

Each new entry gets an empty reason. Write why your micro-frontend needs it in `approved.reasons`, or in the `reason` of its `globals.requestedPermissions` entry. Until you do, the build rejects the request with the reason `no justification`. It leaves the request out of the shipped manifest and prints one line, for example:

```text
[crosshairs] rejected 1 request(s), reason: no justification: win::__THEME__. Write why in crosshairs.manifest.json to request them.
```

The build still succeeds. A rejected request is not requested, so the access shows up as undeclared, `manifest --check` lists it under `rejected`, and `doctor` adds an info line.

`--write` only adds. It never removes an entry, never edits the host's manifest, and never writes a pattern with `*`. A window global goes to `globals.requestedPermissions`, because the host still decides. `--write` leaves these out and lists them for you to decide:

- A write that another micro-frontend's manifest declares, unless a `multiWriter` pattern covers it.
- A resource with a red or clobber finding from your micro-frontend. Fix the finding, or add the access by hand if you mean it.

The sessions hold at most 512 events each. When a session dropped older events, `--write` warns that some accesses may be missing.

## See which globals the host has approved

A remote's manifest only requests access to window globals. The host decides. Print your remote's findings as artifacts to see the host's decision on each one:

```sh
npx crosshairs artifacts --mfe remote-search --json
```

Read `governance.approvalState` on each artifact:

| `approvalState` | Meaning |
|---|---|
| `unmanifested` | The runtime has no manifest for your remote. |
| `pending-review` | Your manifest requests this access, and the host hasn't approved it yet. |
| `approved-partial` | The host approved some access to this resource for your remote. |
| `host-default` | The host's default applies. `governance.hostDecision` says `denied` or `revoked` when the host turned the request down. |

To request a global, list it in `globals.reads`, `globals.writes`, or `globals.requestedPermissions` in your manifest. `manifest --check` then counts it as declared. Then ask the platform team to approve it in the host policy. They see your request with `crosshairs permissions list --state pending`, and approve it with `permissions approve`. The [manifest reference](/reference/manifest#window-globals-need-the-host-s-approval) explains the approval rules.

The approval state is not part of the fingerprint. A finding keeps its fingerprint and its ticket when the host approves the access.

When your remote stops using a global, archive it so a revert can bring the approval back:

```sh
npx crosshairs permissions archive __THEME__ --mfe remote-wishlist
```

`doctor` reminds you when a global is gone from your manifest but not archived, and `manifest --check` lists declared globals that no session touched. Within 90 days, `permissions restore` puts the global back with its grant. The [CLI reference](/reference/cli#archive-a-global-the-mfe-no-longer-needs) explains the retention window.

## Check for remounts and duplicate copies

Two conditions make findings harder to trust. Each artifact flags them in `seam`:

- `seam.epochRace` is `true` when the finding happened shortly after an overlapping mount or an unmount that didn't match a mount. React `StrictMode` causes this in dev.
- `seam.dualInstance` is `true` when your remote stamped two `buildId` values on one page, or registered one singleton from two module copies. This happens when a shared chunk is split or aliased.

The health report counts both. Run `npx crosshairs status --json` and read `latest.stage1.epochRaces` and `latest.stage1.dualInstance`.

## Check the policy version

When the host sets `hostPolicy.policyVersion`, each artifact carries it in `meta.policyVersion`. A finding recorded under an older policy version may predate the host's latest approval. Check the version before you file the finding. The policy version never changes a fingerprint.

## Stop new findings in CI

When your findings are under control, gate your pipeline on them. [Gate a build in CI](/guide/gate-a-build-in-ci) has the steps.
