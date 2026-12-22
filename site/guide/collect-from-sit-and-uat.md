# Collect evidence from SIT and UAT

Use this guide to collect sessions from a shared SIT or UAT environment. There, no developer runs a dev server, so the dev middleware isn't there to store the evidence. You need an external sink: a service outside the browser that receives what the runtime sends.

::: warning The browser keeps only the latest 512 events
The runtime holds events in a buffer of 512. It sends them to the sink when the buffer is 75% full, and when the page hides. With no sink, the oldest events are lost once the buffer fills, and the evidence is gone when the tab closes.
:::

You have two choices for the sink:

- **The collector that CrosshairsJS ships.** `npx crosshairs collector` is a small HTTP service. It stores sessions on disk and serves a dashboard. This guide uses it.
- **Your own service.** Send the evidence to a telemetry or logging service that you already run. [Receive evidence in your own service](/guide/extend-crosshairs#receive-evidence-in-your-own-service) shows the two endpoints that it must accept.

```mermaid
flowchart LR
	T["SIT browser tab<br/><small>opened with ?crosshairs=1</small>"]
	C["External sink<br/><small>npx crosshairs collector or your own service</small>"]
	L["Your machine<br/><small>npx crosshairs report</small>"]
	T -->|"POST /flush and /incident<br/>to an approved sink"| C
	C -->|"npx crosshairs request"| L
```

## Run the collector

The collector is a command in the CLI package, `@crosshairsjs/cli`. Its code is in `packages/cli/src/server.ts`. It runs the dev middleware in a plain Node HTTP server, so it needs only Node and the CLI package.

The collector speaks plain HTTP and has no sign-in. Anyone who can reach it can read the stored sessions and the dashboard. So keep it on `127.0.0.1`, which is its default, and let an HTTPS reverse proxy on the same machine be the only way in.

```mermaid
flowchart LR
	B["SIT or UAT browser<br/><small>https://sit.example.internal</small>"]
	P["HTTPS reverse proxy<br/><small>https://sit-collector.example.internal</small>"]
	C["npx crosshairs collector<br/><small>http://127.0.0.1:4199</small>"]
	B -->|"HTTPS"| P
	P -->|"HTTP on the same machine"| C
```

1. Install the CLI on a machine in your internal network, as [Add CrosshairsJS to your app](/guide/add-to-your-app#install-the-packages) shows.
2. Start the collector. List the app's origin with `--allow-origin`, so that the browser may send to it.

	```sh
	npx crosshairs collector --port 4199 --allow-origin https://sit.example.internal
	```

	The collector stores sessions in `.crosshairs/` in the current folder, or in the folder that `--dir` names. Don't set `--host 0.0.0.0`, because that exposes plain HTTP to the network.

3. Point your HTTPS reverse proxy at `http://127.0.0.1:4199`. Use your company's TLS certificate for the collector's host name.
4. Let only your internal network or VPN reach the proxy.

## Point the host at the collector

Add the collector as a named sink in the host's `boot()` options. A sink on another origin, and every UAT sink, stays `blocked-egress` until it has `optIn: true` and an approver in `approvedBy`.

```ts
boot({
	env: 'sit',
	manifests,
	sinks: [{
		name: 'sit-collector',
		url: 'https://sit-collector.example.internal/__crosshairs',
		optIn: true,
		approvedBy: 'Platform tech lead name',
	}],
});
```

Set `approvedBy` to the name of the person who approved sending this data off the page. CrosshairsJS records the name in the registry and in `crosshairs status`. It doesn't verify who that person is.

To send no values at all, add `dataClass: 'metadata'` to the sink. The collector then strips values before it sends.

## Turn the collector on in a tab

In SIT and UAT, the collector starts only in a tab that opts in. Open the app with `?crosshairs=1`, or set `localStorage.crosshairs = '1'`.

To group the sessions of one test journey, add `?crosshairs-journey=checkout`. `npx crosshairs journey checkout` then shows every session in that journey, as in the [example `journey` output](/examples#show-one-journey).

In SIT, the collector keeps keys and types only, with no values. For a tab that needs before and after values, add `?crosshairs-previews=1`. UAT ignores this opt-in.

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

1. Copy the collector's store into a local folder:

	```sh
	npx crosshairs request --from https://sit-collector.example.internal/__crosshairs --dir ./.crosshairs
	```

2. Run any CLI command against it, offline:

	```sh
	npx crosshairs report
	npx crosshairs dashboard --out crosshairs-dashboard.html
	```

## Stop the collector in an emergency

Use the kill switch to stop recording without a redeploy. Point `killSwitch.url` in the boot options at a file that you control. The collector reads it once after boot. If you set `killSwitch.pollMs`, it reads the file again every `pollMs` milliseconds, and the shortest interval is 30 seconds. When the file contains exactly `{ "disabled": true }`, the collector restores every hook and stops recording. Any other content, or a failed request, changes nothing.

A single tab can also stop it with `localStorage['crosshairs:kill'] = '1'`.
