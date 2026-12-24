# Check your remote's health and permissions

Use this guide when your team owns one remote and wants to see what it does to shared state, before the platform team or another team reports it. Run the commands from the folder that holds `.crosshairs/` after a test run, or after you [copy a SIT store](/guide/collect-from-sit-and-uat#query-the-store-from-your-machine).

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

To request a global, list it in `globals.reads`, `globals.writes`, or `globals.requestedPermissions` in your manifest. `manifest --check` then counts it as declared. Then ask the platform team to approve it in the host policy. The [manifest reference](/reference/manifest#window-globals-need-the-host-s-approval) explains the approval rules.

The approval state is not part of the fingerprint. A finding keeps its fingerprint and its ticket when the host approves the access.

## Check for remounts and duplicate copies

Two conditions make findings harder to trust. Each artifact flags them in `seam`:

- `seam.epochRace` is `true` when the finding happened shortly after an overlapping mount or an unmount that didn't match a mount. React `StrictMode` causes this in dev.
- `seam.dualInstance` is `true` when your remote stamped two `buildId` values on one page, or registered one singleton from two module copies. This happens when a shared chunk is split or aliased.

The health report counts both. Run `npx crosshairs status --json` and read `latest.stage1.epochRaces` and `latest.stage1.dualInstance`.

## Check the policy version

When the host sets `hostPolicy.policyVersion`, each artifact carries it in `meta.policyVersion`. A finding recorded under an older policy version may predate the host's latest approval. Check the version before you file the finding. The policy version never changes a fingerprint.

## Stop new findings in CI

When your findings are under control, gate your pipeline on them. [Gate a build in CI](/guide/gate-a-build-in-ci) has the steps.
