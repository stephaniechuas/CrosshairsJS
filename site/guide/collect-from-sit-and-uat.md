# Collect evidence from SIT and UAT

Use this guide to collect sessions from a shared SIT or UAT environment. There, no developer runs a dev server, so the platform team provides a sink: an HTTPS service behind your auth gateway that receives what the runtime sends. It can be your telemetry or logging service.

::: warning Without a sink, CrosshairsJS runs in limited mode
The runtime holds only the latest 512 events of the current page. It sends them to the sink when the buffer is 75% full, and when the page hides. With no sink, older events are lost once the buffer fills, and everything is gone when the tab closes.
:::

| Feature | With a sink | Limited mode, `window.__CROSSHAIRS__` only |
|---|---|---|
| The latest 512 events and the first incident of the current page | Yes | Yes |
| `exportArtifacts()`, `snapshot()`, and `crosshairsGate` in Playwright | Yes | Yes |
| Evidence after the tab reloads or closes | Yes | No |
| `explain` and `coverage` on a stored incident | Yes | No |
| `report`, `incidents`, `journey`, `compliance`, `map`, and the dashboard | Yes | No |

[Defaults and limits](/reference/defaults-and-limits#without-a-sink) lists every runtime method and CLI command that limited mode affects.

```mermaid
flowchart TB
	Auth["Your auth<br/><small>SSO</small>"]
	subgraph Browser["SIT or UAT browser · HTTPS · tester signed in"]
		App["Host app<br/><small>gets the platform token after sign-in</small>"]
		RT["CrosshairsJS runtime<br/><small>holds the latest 512 events</small>"]
		W["window.__CROSSHAIRS__<br/><small>limited mode: current page only</small>"]
		App -->|"boot() with the sink and its headers"| RT
		RT --> W
	end
	subgraph Platform["Provided by the platform team"]
		GW["HTTPS gateway<br/><small>checks the token on every request</small>"]
		Sink["Sink<br/><small>your telemetry or logging service</small>"]
		GW --> Sink
	end
	Eng["Engineer, QA, or CI<br/><small>with their own token</small>"]
	CLI["Full CLI<br/><small>explain, report, map, incidents, dashboard</small>"]
	Auth -->|"session token"| App
	RT -->|"POST /flush and /incident with the token"| GW
	Eng -->|"npx crosshairs request with the token"| GW
	Eng --> CLI
	classDef limited fill:#fef7e0,stroke:#f2c94c,color:#5c4400
	class W limited
```

## Provide the sink

The sink must accept `POST <base>/flush` and `POST <base>/incident`. To let developers copy the store with `crosshairs request`, it must also serve `GET <base>/artifacts` and `GET <base>/artifacts/<file>`. [Receive evidence in your own service](/guide/extend-crosshairs#receive-evidence-in-your-own-service) describes the routes and the replies.

If your service runs on Node, mount `crosshairsDevMiddleware` with `serveArtifacts: true` to get all four routes. Put the service behind your HTTPS gateway, and let only your internal network or VPN reach the gateway.

## Point the host at the sink

Add the sink to the host's `boot()` options. A sink on another origin, and every UAT sink, stays `blocked-egress` until it has `optIn: true` and an approver in `approvedBy`. Pass the platform token in `headers`:

```ts
boot({
	env: 'sit',
	manifests,
	sinks: [{
		name: 'platform-sink',
		url: 'https://crosshairs-sink.example.internal/__crosshairs',
		optIn: true,
		approvedBy: 'Platform tech lead name',
		headers: () => ({ Authorization: `Bearer ${getPlatformToken()}` }),
	}],
});
```

`getPlatformToken` stands for the function that your host already uses to read the token after sign-in. The runtime calls `headers` before each send, so a refreshed token takes effect on the next send. Add any other header that the gateway needs to the same object. The runtime never puts header values in the registry, the health report, or an artifact.

When the gateway checks the session cookie instead of a header, set `credentials: 'include'`.

Set `approvedBy` to the name of the person who approved sending this data off the page. CrosshairsJS records the name in the registry and in `crosshairs status`. It doesn't verify who that person is.

To send no values at all, add `dataClass: 'metadata'` to the sink. The runtime then strips values before it sends.

## Turn CrosshairsJS on in a tab

In SIT and UAT, the runtime starts only in a tab that opts in. Open the app with `?crosshairs=1`, or set `localStorage.crosshairs = '1'`.

To group the sessions of one test journey, add `?crosshairs-journey=checkout`. `npx crosshairs journey checkout` then shows every session in that journey, as in the [example `journey` output](/examples#show-one-journey).

In SIT, the runtime keeps keys and types only, with no values. For a tab that needs before and after values, add `?crosshairs-previews=1`. UAT ignores this opt-in.

## Tag sessions with a run and a scenario

To filter findings by test run and scenario, set the `runId` and `scenarioId` correlation keys. In a Playwright test, set them after the page loads:

```ts
await page.evaluate(({ runId, scenarioId }) => {
	(window as any).__CROSSHAIRS__.setCorrelation({ runId, scenarioId });
}, { runId: process.env.CI_RUN_ID ?? 'local', scenarioId: 'checkout-pays-in-usd' });
```

The host can also pass them in the `correlation` boot option. The runtime keeps up to 8 correlation keys and drops a key that looks sensitive.

Every artifact from that session then carries `meta.runId` and `meta.scenarioId`. These fields are not part of the fingerprint, so a retry of the same scenario, or the same scenario in a parallel run, gives the same fingerprints. A session without the keys has `null` in both fields.

## Query the store from your machine

1. Put your platform token in `CROSSHAIRS_TOKEN`. The CLI sends it as `Authorization: Bearer <token>`, and never prints it.

	```sh
	export CROSSHAIRS_TOKEN=<token from your platform>
	```

2. Copy the sink's store into a local folder. Add `--header` for each other header that the gateway needs:

	```sh
	npx crosshairs request --from https://crosshairs-sink.example.internal/__crosshairs --header "X-Tenant: sit" --dir ./.crosshairs
	```

3. Run any CLI command against it, offline:

	```sh
	npx crosshairs report
	npx crosshairs dashboard --out crosshairs-dashboard.html
	```

To fetch one file by hand, use curl with the same headers. `artifacts` returns the index, which names every file:

```sh
curl -H "Authorization: Bearer $CROSSHAIRS_TOKEN" -H "X-Tenant: sit" \
	https://crosshairs-sink.example.internal/__crosshairs/artifacts
```

## Stop recording in an emergency

Use the kill switch to stop recording without a redeploy. Point `killSwitch.url` in the boot options at a file that you control. The runtime reads it once after boot. If you set `killSwitch.pollMs`, it reads the file again every `pollMs` milliseconds, and the shortest interval is 30 seconds. When the file contains exactly `{ "disabled": true }`, the runtime restores every hook and stops recording. Any other content, or a failed request, changes nothing.

A single tab can also stop it with `localStorage['crosshairs:kill'] = '1'`.
