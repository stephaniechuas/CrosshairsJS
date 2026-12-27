# Registries and extension points

The runtime keeps its configuration in registries. A registry records what the runtime accepted, what it rejected, and which version of each part is in use.

## See the registries

Call `registries()` on the collector, or read `registries` in a snapshot:

```js
window.__CROSSHAIRS__.registries();
```

`npx crosshairs status` prints a one-line summary, such as `Registries v1: 4 stamped MFE(s), 4 manifest(s), 1 sink(s), 2 adapter(s), policy builtin, redaction builtin`. `npx crosshairs status --json` prints the whole object.

## The registries

| Registry | What it holds | Where it comes from |
|---|---|---|
| `attribution` | The stamp of each bundle: micro-frontend, team, build, stamp format, and plugin version. | The build plugin. |
| `contracts` | Each manifest's summary, the errors of each manifest that the runtime rejected, and how many times each micro-frontend registered the same manifest again (`repeated`, which `doctor` reports). | `boot({ manifests })` and `registerManifest`. |
| `eventSources` | The state of each browser hook: `installed`, `zone-chained`, `rechained`, `lost`, or `tripped`. | The runtime. |
| `sinks` | Each sink's name, URL, state, data class, and approver, and the queue depth. | `boot({ sinkUrl, sinks })`. |
| `policy` | Each rule's card, modes, and escalation, and the platform team. | `boot({ policy })`. |
| `adapters` | Each framework adapter's name, version, and the resolvers it provides. | `registerAdapter()`. |
| `redaction` | The counts of sensitive tokens and pairs, the benign keys, and the size limits. | The built-in policy and `boot({ redaction })`. |
| `bridge` | The bridge protocol, the accepted wire versions and origins, and the counts of accepted and dropped messages. | `boot({ bridgeOrigins })`. |
| `budgets` | The latency and memory budgets, the event and stack depth limits, and the flush watermark. | `boot({ budgets, maxEventDepth, maxStackDepth, flush })`. |
| `hostPolicy` | Whether the host set a policy for window globals, and its version. | `boot({ hostPolicy })`. |

Each registry checks what it receives. An invalid manifest goes to `contracts.errors` and the remote shows as `manifest missing`. An unknown rule or mode stays out of `policy`. A redaction override can add tokens and can't remove the built-in ones. Nothing in a registry can make the runtime block app code.

## Where you can extend CrosshairsJS

CrosshairsJS has three extension points: framework adapters, sinks, and lifecycle hooks for plugins. Everything else is configuration that the host passes to `boot()`.

```mermaid
flowchart LR
	BP["Build plugin stamps"]
	BO["boot() options<br/><small>manifests, policy, sinks, redaction, budgets</small>"]
	AD["registerAdapter()<br/><small>input extension point</small>"]
	REG["Registries<br/><small>registries() or status --json</small>"]
	SK["Sinks<br/><small>output extension point</small>"]
	LH["onBeforeLogout(), onMfeRegistered()<br/><small>lifecycle hooks for plugins</small>"]
	BP --> REG
	BO --> REG
	AD --> REG
	REG --> SK
	REG --> LH
	classDef ext fill:#e3f2fd,stroke:#a8c7fa,color:#0b2a4a
	class AD,SK,LH ext
```

### Input: framework adapters

An adapter tells the runtime which component owns a piece of code when the build stamps can't. The React and Angular adapters use this extension point, and an adapter for another framework would use it too.

The runtime asks adapters only as a fallback. When a stamped function is on the call stack, or the code runs in a callback that a stamped function scheduled, the runtime uses that owner and never calls an adapter. An owner that an adapter finds has the confidence tier `recovered`.

You can't add an event source. The runtime's browser hooks are the only event sources, and `eventSources` reports their state.

### Output: sinks and artifacts

A sink is a named HTTP endpoint. The runtime posts snapshots to `<url>/flush` and incidents to `<url>/incident`. Your own collector, tracker bridge, or log pipeline can receive the same posts that the dev middleware receives.

For code that reads findings directly, `exportArtifacts()` on the collector and `npx crosshairs artifacts --json` return the redacted [finding artifacts](/reference/artifacts). Every CLI command also takes `--json`.

There is no in-page plugin for exporters. Data leaves the page only through a sink, so the egress approval rules always apply.

### Lifecycle hooks for plugins

A plugin, such as `@crosshairsjs/playwright`, hangs its own code off a small, named set of hooks, so core never knows about any one plugin. A hook only signals. Core does the same thing whether a hook is registered or not.

| Hook | When it runs | Why it is in core |
|---|---|---|
| `onBeforeLogout(fn)` | Inside `logout()`, after the drain and right before the session ends. | Only `logout()` knows the moment between the drain and the new `sessionId`. The Playwright fixture keeps the old session's snapshot here. |
| `onMfeRegistered(fn)` | Each time a manifest takes effect: an MFE's first manifest, the remote's own copy replacing the one the host passed to `boot()`, a dev replacement, or a canary build. | Only the manifest registry decides what is a repeat, a rejection, or a replacement, so a plugin can't work this out from outside. |

`onMfeRegistered` replays the registrations already in force when you add it, so a plugin that loads late sees the same list as one that loads first. A manifest that a hook registers is signalled after the current one. What a hook gets is read-only. Call `registries()` for the rest of the manifest.

A hook that throws is ignored and listed in `instrumentationErrors`, and its time isn't counted against the collector's latency budget. Each hook takes up to 8 functions. See [defaults and limits](/reference/defaults-and-limits).

[Extend CrosshairsJS](/guide/extend-crosshairs) shows how to write an adapter, a plugin on the lifecycle hooks, and a sink endpoint.
