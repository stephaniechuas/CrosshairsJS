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

| Tier | Meaning |
|---|---|
| `exact` | A stamped function from the micro-frontend was on the call stack. |
| `inherited` | The code ran in a callback that a stamped function scheduled, and the micro-frontend was still mounted. |
| `recovered` | The owner came from a weaker source: the React owner fiber, the DOM element of the event, or a callback that ran after its micro-frontend unmounted or after a route change. |
| `unknown` | CrosshairsJS found no owner. |

An `unknown` owner always comes with a cause, such as `untagged-mfe`, `async-boundary`, `zone`, `third-party-script`, or `unattributed-stylesheet`. `crosshairs coverage` prints the cause and a lead for each one.

Some surfaces can't be seen at all: closed shadow roots, cross-origin stylesheets, and native `async/await` continuations. CrosshairsJS lists these under `coverage.limitations`. They are never findings.

## Cards rate each finding

Each rule raises a card:

- **Info** marks behavior that the platform team may want to know about, such as a read of a resource that the manifest doesn't declare.
- **Yellow** marks a risk to another team, such as an overwrite of a value that another micro-frontend wrote.
- **Red** marks a credential in shared state, or a crash that follows a Yellow write.

Each finding has a fingerprint made from the rule, the resource, the writer micro-frontend, and the subkey. The function is not part of it, so moving code inside a micro-frontend doesn't open a new ticket.

## Causality has three states

When an error happens, the runtime freezes the first one as an incident and decides its `causalityStatus`:

- `confirmed`: in the error's chain of calls, the crashing micro-frontend read a resource whose value came from a Yellow write by a different micro-frontend. The chain includes callbacks that the code scheduled.
- `correlated`: a Yellow write came before the error, but the crashing code didn't read it.
- `unknown`: no Yellow write came before the error.

Every error that follows a Yellow write gets a Red record. Only a `confirmed` Red record is enforceable. It counts in the Red total and becomes a ticket for the writer's team. A `correlated` record stays in the evidence so that you can judge it, and `crosshairs report` hides it unless you pass `--all`.

CrosshairsJS uses this rule because time order alone blames too much. A write 50 ms before a crash is suspicious, but a read of that write in the same chain of calls is evidence.

## Evidence quality is part of the answer

Each session carries a health report. It lists which hooks are installed, chained through Zone.js, or tripped, how many events were dropped, and how much attribution is unknown and why.

The runtime marks the evidence as degraded when it dropped events, failed to deliver a payload, or couldn't attribute more than 60% of governance events after at least 20 of them. A failed boot, the kill switch, or a hook that another script removed mid-session also marks it degraded. The console says so, and `--strict` turns it into exit code `5`.
