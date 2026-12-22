# Journeys

Pick the row that matches your work and follow its link.

| Journey | Who | What you get | Start with |
|---|---|---|---|
| Debug a crash in local dev | A developer whose MFE crashed on the dev server | The writer's MFE, team, file, line, and function, and whether its write caused the crash | [Trace a crash in the sandbox](/tutorial/trace-a-crash), then [find the cause of a crash](/guide/debug-a-crash) |
| Check a remote's health and permissions | An MFE team | Its own findings by fingerprint, the approval state of each resource, and remounts and duplicate copies | [Check your remote's health and permissions](/guide/check-remote-health) |
| Govern the fleet | The platform team that owns the host | Adoption across remotes, findings by team, unknown attribution, old manifests, and evicted events | [Roll it out across teams](/adopt/roll-out), then [govern shared state across teams](/adopt/govern) |
| Test in SIT | QA engineers on a shared SIT environment | Sessions tagged with the test run and scenario. A retry gives the same fingerprints. | [Collect evidence from SIT and UAT](/guide/collect-from-sit-and-uat) |
| Give a coding agent the evidence | A developer whose agent drives the app with Playwright | A small, ordered, redacted slice of findings | [Give a coding agent the evidence](/guide/give-an-agent-the-evidence) |

When another team's MFE has no stamps, CrosshairsJS says so instead of guessing a location.
