# Attribution and causality

This page explains how CrosshairsJS decides who wrote a value, how sure it is, and whether that write caused a crash. It helps you read `explain` and `coverage` output and judge how far to trust it.

## Stamps come from the build

A crash report is only as good as its owner data. CrosshairsJS gets that data at compile time, not from source maps at runtime.

The build plugin wraps each function and stamps it with seven fields: `mfe`, `ownerTeam`, `buildId`, `file`, `line`, `symbol`, and `enclosingComponent`. It also wraps the callbacks that code passes to timers, promises, `requestAnimationFrame`, and event handlers, so that the stamp travels with the callback. Each bundle also pushes one stamp record with its plugin version when it loads.

Runtime source maps were the alternative. CrosshairsJS doesn't fetch them, because a fetch is slow, is often blocked, and can expose source to the page.

## Writes are recorded at the seams

The runtime hooks the browser APIs where micro-frontends share state:

- Web Storage and Cache Storage.
- Window globals that a manifest declares, plus a diff at checkpoints for undeclared ones.
- CSS custom properties, `insertRule`, `replaceSync`, `adoptedStyleSheets`, and open shadow roots.
- `CustomEvent` dispatch, `MessagePort`, `BroadcastChannel`, and `Worker` sends.
- Module Federation container `init` and `get`.

At each read or write, the runtime looks at the stamped functions on the current call stack. It records the resource, the operation, and the owner.

The hooks keep the original function's name, length, return value, and `this` binding. If Zone.js patches an API after CrosshairsJS, the runtime chains through the Zone.js patch instead of replacing it.

## Each owner has a confidence tier

The runtime tries each source in order and keeps the first that answers:

```mermaid
flowchart TB
	S["Is a stamped function from the MFE on the call stack?"]
	A["Did a stamped function schedule this callback while its MFE was mounted?"]
	R["Does the React owner fiber, the event's DOM element, or the scheduling MFE give an owner?"]
	EX["exact"]
	IN["inherited"]
	RE["recovered"]
	UN["unknown, with a cause"]
	S -->|Yes| EX
	S -->|No| A
	A -->|Yes| IN
	A -->|No| R
	R -->|Yes| RE
	R -->|No| UN
	classDef tier fill:#e3f2fd,stroke:#a8c7fa,color:#0b2a4a
	classDef question fill:#ffffff,stroke:#dadce0,color:#1f2937
	class EX,IN,RE,UN tier
	class S,A,R question
```

An `unknown` owner always comes with a cause, such as `untagged-mfe`, `async-boundary`, `zone`, `third-party-script`, or `unattributed-stylesheet`. `crosshairs coverage` prints the cause and a lead for each one.

Some APIs can't be seen at all: closed shadow roots, cross-origin stylesheets, and native `async/await` continuations. CrosshairsJS lists these under `coverage.limitations`. They are never findings.

## Cards rate each finding

Each rule raises a card:

- **Info** marks behavior that the platform team may want to know about, such as a read of a resource that the manifest doesn't declare.
- **Yellow** marks a risk to another team, such as an overwrite of a value that another micro-frontend wrote.
- **Red** marks a credential in shared state, or a crash that follows a Yellow write.

Each finding has a fingerprint made from the rule, the resource, the writer micro-frontend, and the subkey. The function is not part of it, so moving code inside a micro-frontend doesn't open a new ticket.

## Causality has three states

When an error happens, the runtime freezes the first one as an incident and decides its `causalityStatus`. The chain of calls includes callbacks that the code scheduled.

```mermaid
flowchart TB
	E["The first error in an MFE"]
	Q1["Did a Yellow write by another MFE come before the error?"]
	Q2["Did the crashing MFE read that value in the error's chain of calls?"]
	U["unknown"]
	C["correlated<br/><small>Red record, not enforceable</small>"]
	F["confirmed<br/><small>Red record and a ticket for the writer's team</small>"]
	E --> Q1
	Q1 -->|No| U
	Q1 -->|Yes| Q2
	Q2 -->|No| C
	Q2 -->|Yes| F
	classDef contested fill:#fde7e9,stroke:#f28b96,color:#7a1020
	classDef question fill:#ffffff,stroke:#dadce0,color:#1f2937
	class F contested
	class Q1,Q2 question
```

Every error that follows a Yellow write gets a Red record. Only a `confirmed` Red record is enforceable. It counts in the Red total and becomes a ticket for the writer's team. A `correlated` record stays in the evidence so that you can judge it, and `crosshairs report` hides it unless you pass `--all`.

CrosshairsJS uses this rule because time order alone blames too much. A write 50 ms before a crash is suspicious, but a read of that write in the same chain of calls is evidence.

## Explain fills templates

`crosshairs explain` calls no model and sends nothing anywhere. Each sentence is a template that the CLI fills from the incident, `latest.json`, and the `crosshairs.manifest.json` files it finds. The same incident always gives the same answer, offline.

- **What happened.** The sentence depends on `causalityStatus`. A `confirmed` answer names the write and says that the crashing MFE read it in the same chain of calls. A `correlated` answer says that the write came first but nobody read it, so it may be unrelated. An `unknown` answer blames nobody and lists the last events before the error.
- **Shape change.** When the recorded values before and after the write are JSON, the answer says when the value at the overwritten subkey changed type, for example from an object to a string. It says nothing when the preview was truncated or the compared part was redacted.
- **Fixes.** Each rule maps to fixed patterns, such as keeping the earlier shape, moving to the writer's own key, or scoping a selector. The diff lines show the recorded write and an alternative filled in from it. Explain never makes up a value that the artifacts don't hold.
- **Lines.** A line number is where the wrapped function starts, as the build plugin stamped it, not the statement that ran.

For a written code change, give `explain --json` to a model of your choice. [Give an agent the evidence](/guide/give-an-agent-the-evidence) shows how.

## Evidence quality is part of the answer

Each session carries a health report. It lists which hooks are installed, chained through Zone.js, or tripped, how many events were dropped, and how much attribution is unknown and why.

The runtime marks the evidence as degraded when it dropped events, failed to deliver a payload, or couldn't attribute more than 60% of governance events after at least 20 of them. A failed boot, the kill switch, or a hook that another script removed mid-session also marks it degraded. The console says so, and `--strict` turns it into exit code `5`.
