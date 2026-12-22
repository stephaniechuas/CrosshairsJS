# Journeys

CrosshairsJS serves five kinds of work. Find yours below and follow the link to the page that walks through it.

## Debug a crash in local dev

**Who:** a developer whose micro-frontend crashed on the dev server, with source for their own micro-frontend and only the builds of the others.

**What you get:** the writer's micro-frontend, team, file, line, and function, and whether its write caused the crash. When another team's micro-frontend has no stamps, CrosshairsJS says so instead of guessing a location.

**Start with:** [Trace a crash in the sandbox](/tutorial/trace-a-crash), then [find the cause of a crash](/guide/debug-a-crash).

## Check your remote's health and permissions

**Who:** a micro-frontend team that wants to know what its remote does to shared state, and which of its window globals the host has approved.

**What you get:** the team's own findings, grouped by fingerprint, with the approval state of each resource and the remounts and duplicate copies that make findings harder to read.

**Start with:** [check your remote's health and permissions](/guide/check-remote-health).

## Govern the fleet

**Who:** the platform team that owns the host.

**What you get:** adoption across every remote, findings by team for your tracker, the share of unknown attribution, manifests on an unsupported schema version, and evicted events.

**Start with:** [roll it out across teams](/adopt/roll-out), then [govern shared state across teams](/adopt/govern).

## Test in SIT

**Who:** QA engineers who run scenarios against a shared SIT environment.

**What you get:** sessions tagged with the test run and the scenario, so that you can filter findings by scenario. A retry of the same scenario gives the same fingerprints.

**Start with:** [collect evidence from SIT and UAT](/guide/collect-from-sit-and-uat).

## Give a coding agent the evidence

**Who:** a developer whose coding agent drives the app with Playwright and fixes what it finds.

**What you get:** a small, ordered, redacted slice of findings that the agent can read without the whole event buffer.

**Start with:** [give a coding agent the evidence](/guide/give-an-agent-the-evidence).
