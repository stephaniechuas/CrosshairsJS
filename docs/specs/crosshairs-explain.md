# Spec: `crosshairs explain` (shipped in 0.2.0)

Status: implemented in 0.2.0 (20 Dec 2026). Usage and real example output are in `packages/cli/README.md`.

Differences from the plan as written:

- Lines are where the wrapped function starts (build-plugin metadata), not the exact statement.
- Hardening is offered only for confirmed incidents, since in a correlated incident the crashing code never read the value.
- Error events no longer add edges to the `impact` graph, because they name an MFE, not a shared resource.
- Golden tests use real incidents captured from the sandbox (`packages/cli/test/fixtures`, regenerated with `CAPTURE_FIXTURES=1 npx playwright test --project=tools`).

## Goal

Turn one frozen incident into a short, plain-language root-cause explanation that names who caused it, who broke, and what to change, with the exact file and line. `impact` answers "what is connected to this resource"; `explain` answers "why did this incident happen and what should change".

## Decisions

- **Deterministic, no LLM.** The same incident file always gives byte-identical output. It works offline and sends nothing anywhere. Anyone who wants a written code diff can pass `explain --json` to their own model; Crosshairs never calls one.
- **Templates fed only by the incident artifact** (plus `latest.json` and `crosshairs.manifest.json` files when present). No source files are read in 0.2.0.
- **Fix suggestions are patterns, not generated code.** Each rule maps to fixed fix patterns; the template fills in names, keys, values, files and lines.
- **Redaction stays on.** Output goes through `scrubArtifact` like `incident` and `impact`. Secret values never appear, including in before/after.
- **Versioning.** Ships in `0.2.0`, together with the live-check fixes. `cliSchemaVersion` stays `1`; the new JSON shape is additive.

## Command

```
crosshairs explain [latest|<incident-id>] [--dir <path>] [--json] [--no-also-affected]
crosshairs explain --cards            # no incident: explain the current Yellow/Info cards instead
```

- Reads `.crosshairs/incident-latest.json` or `.crosshairs/incidents/<id>.json` (id sanitised exactly like `incident`).
- Exit codes: `0` explained, `1` incident not found, `2` usage error, `3` incident present but `causalityStatus: unknown` (explained, nothing to blame).
- `--cards` reads `latest.json` and explains each Yellow and Info card (no causality, see below).

## Text output (sections, in order; empty sections are omitted)

1. **Header:** incident id, error name, MFE and owner team of the failing code, `causalityStatus`.
2. **What happened:** 2 to 4 sentences from the templates below.
3. **Who did it:** writer MFE, team, build, `offendingSymbol`, file and line, `attributionConfidence`, and the card (colour, rule, resource, subKey).
4. **Who broke:** victim MFE, team, failing symbol, file and line, confidence.
5. **Suggested fix (owner: writer team):** the rule's primary fix pattern, filled in.
6. **Hardening (optional, owner: victim team):** the rule's defensive pattern, filled in.
7. **Also affected:** other functions and MFEs that read the same resource in the trail (one hop only, no ownership fan-out), marked "not failed yet".
8. **Coverage:** the coverage line plus any limitation that applies to this incident (for example `asyncContext: partial` when the chain crossed an await).

The example in the 20 Dec chat (Cart's `savePrefsUsd` replacing Checkout's currency object) is the reference output for the confirmed case.

## Templates by causalityStatus

| causalityStatus | What happened says | Who did it | Fix section |
|---|---|---|---|
| confirmed | "X crashed reading K. Y wrote K N ms earlier (before → after). X then read that value in the same chain of calls." | yes | yes |
| correlated | "X crashed. Y wrote K N ms earlier, but X never read K in the same chain, so this may be unrelated." | yes, labelled "possible cause" | patterns shown as "if related" |
| unknown | "X crashed. No earlier Yellow write is linked to it." Then the last 5 events of the trail. | no | no, exit code 3 |

N ms comes from the `t` difference between the writer event and the error. "Same chain" comes from `causalRecord.relation === 'consumed'`.

## Shape-change detection (deterministic)

Parse the before and after previews when both are JSON. If the value at `subKey` changes type (object to string, array to object, number to string, present to missing), say so: "currency changed from an object with code and symbol to the string \"USD\"". Previews are already capped (depth 2, 10 fields, 120 chars); if a preview is truncated or redacted, say "shape unknown" and skip this sentence.

## Fix patterns by rule

| Rule | Primary fix (writer team) | Hardening (victim team) |
|---|---|---|
| cross-mfe-clobber | Keep the previous shape at `subKey` (show the before shape), or move the writer's value to its own namespaced key (`<prefix>:<name>` from its manifest's approved writes) | Guard the read: check the type at `subKey` before use |
| undeclared-write | Write to a key in the writer's approved namespace, or add the key to the writer's `approved.write` and agree it with the owner team | none |
| undeclared-read | Add the key to `approved.read`, or get the value through a shared contract the owner publishes | none |
| zombie-write | Clear the timer, listener or subscription in the unmount path of `enclosingComponent` | Ignore writes whose epoch is not the active epoch |
| secret-write | Remove the write; keep tokens in memory or an httpOnly cookie | none |
| css-var-collision | Rename the variable with the writer's prefix (`--<prefix>-*`), or stop defining it on `:root` | Read a prefixed variable with a fallback |
| css-class-collision | Scope the selector with the writer's `css.scopePrefix` | Scope the victim's selector too |
| css-selector-bleed | Prefix the selector with the writer's `css.scopePrefix` | none |
| event-cycle / event-depth-exceeded | Stop re-dispatching the event type from its own handler | none |

Each pattern is a fixed sentence plus a placeholder line such as `- localStorage.setItem('<key>', <after>)` and `+ localStorage.setItem('<own key>', <after>)`. It never invents values the incident doesn't contain.

## JSON output (`--json`, cliSchemaVersion 1, additive)

```
{
  "cliSchemaVersion": 1,
  "kind": "explain",
  "incidentId": "inc_7",
  "causalityStatus": "confirmed",
  "summary": ["...", "..."],
  "writer": { "mfe", "ownerTeam", "buildId", "symbol", "file", "line", "attributionConfidence", "card", "rule", "resource", "subKey", "before", "after" },
  "victim": { "mfe", "ownerTeam", "symbol", "file", "line", "attributionConfidence", "error": { "name", "message" } },
  "shapeChange": { "subKey", "from", "to" } | null,
  "fixes": [ { "owner": "team-cart", "kind": "primary", "rule": "cross-mfe-clobber", "pattern": "keep-shape", "text": "...", "diff": ["- ...", "+ ..."] } ],
  "alsoAffected": [ { "mfe", "symbol" } ],
  "coverage": { ... },
  "limitations": ["..."]
}
```

Keys are sorted like every other CLI output. A JSON Schema goes in `schemas/explain.schema.json`, validated by the dev-middleware tests.

## Runtime changes needed

1. **File and line on events.** `FnMeta` already has `file` and `line`, but trail events only carry `offendingSymbol`. Add optional `offendingFile` and `offendingLine` to attribution, trail events, violations and `causalRecord.writer`, and add the victim's line to `incident.error`. Additive schema change.
2. **Writer `t` in `causalRecord`.** Add the writer event's `t` so "N ms earlier" doesn't need a trail lookup (the writer event may have left the 150-event ring buffer).

## Impact fixes in the same release

Found while reviewing `impact` output on 20 Dec:

- `--depth` above 6 is silently capped. Print "depth capped at 6 (asked 10)" in text output and add `requestedDepth` to JSON.
- From depth 2 down, `impact` follows MFE ownership edges and pulls in everything an MFE owns (CSS variables, message ports, the host theme). Add `--no-ownership` to skip `owns` and `wrote` edges, and make it the default for `explain`'s "Also affected".
- A shared helper (for example `readJson`) links every key it reads. Show helper nodes once and mark them "helper" when the same symbol reads 3 or more resources.
- Cards from stylesheets loaded with the page show `fn=?`. Print `fn=(stylesheet)` instead when the event came from a style node with no function frame.

## Tests (acceptance)

- Unit: golden text and JSON for the four sandbox incidents: confirmed clobber (Cart → Checkout), correlated (unrelated host crash), unknown, and Angular ErrorHandler confirmed. Byte-identical across two runs.
- Unit: shape-change detection for object→string, missing key, truncated and redacted previews.
- Unit: every rule in the fix table renders without placeholders left unfilled.
- E2E (Playwright SIT): trigger the clobber crash, flush, run `crosshairs explain latest --json`, check writer, victim, lines and fix pattern; and run `--cards` after the planted-cards check.
- Redaction: canary secrets never appear in explain text or JSON.
- `impact`: depth-cap notice, `--no-ownership`, `fn=(stylesheet)`.

## Out of scope for 0.2.0

- Any LLM call, prompt or API key.
- Reading source files or producing real code diffs.
- DevTools panel, overlay HUD and Vue/Svelte/Lit adapters (still MVP 2).
