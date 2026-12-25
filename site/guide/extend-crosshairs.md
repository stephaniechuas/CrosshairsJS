# Extend CrosshairsJS

Use this guide to add attribution for a framework that has no adapter, to run your own code at points in the collector's lifecycle, or to send CrosshairsJS evidence to a service of your own. [Registries and extension points](/concepts/registries) explains what each extension point can and can't do.

## Write a framework adapter

1. Write an object with a `name` and at least one resolver. `name` is 1 to 40 characters from `A-Z`, `a-z`, `0-9`, `.`, `_`, and `-`.

	```ts
	const adapter = {
		name: 'my-framework',
		version: '0.1.0',
		resolveOwner() {
			const c = currentRenderingComponent();
			return c ? { component: c.name, mfe: c.mfe } : null;
		},
		resolveFromDom(node: unknown) {
			const el = (node as Element).closest?.('[data-mfe]');
			return el ? { component: el.getAttribute('data-component') ?? 'unknown', mfe: el.getAttribute('data-mfe') } : null;
		},
	};
	```

	`currentRenderingComponent()` stands for your framework's own lookup. Each resolver returns `{ component, mfe }`, or `null` when it can't tell. A resolver that throws is caught and counted in `instrumentationErrors`.

2. After the host has booted the collector, register the adapter from your micro-frontend's mount code:

	```ts
	import { getCrosshairs } from '@crosshairsjs/runtime';

	getCrosshairs()?.registerAdapter(adapter);
	```

	`registerAdapter` returns `true` when the runtime accepts the adapter. It returns `false` for an invalid name, for a resolver that isn't a function, or for an adapter whose name is already registered with the same or a higher version. To replace an adapter, register it again with a higher `version`.

3. Check that the runtime has it:

	```js
	window.__CROSSHAIRS__.registries().adapters;
	```

	Each entry shows the adapter's name, its version, and which resolvers it provides.

The runtime calls `resolveOwner` first. If no adapter returns an owner, it passes the event's target element to `resolveFromDom`. `summarizeFirstError` is accepted and listed, and the 0.5.0 runtime doesn't call it.

Wrap the adapter in `if (__CROSSHAIRS_ENABLED__)` so that a disabled build carries none of it.

## Write a plugin on the lifecycle hooks

A plugin runs its own code at named points in the collector's lifecycle. The hooks only signal, so a plugin can read the collector but can't change what core does. [Lifecycle hooks for plugins](/concepts/registries#lifecycle-hooks-for-plugins) lists the hooks and why each is in core.

1. Register the hooks from code that runs in the page. `crosshairsCall` queues the call when the host hasn't booted yet:

	```ts
	import { crosshairsCall, type MfeRegistration } from '@crosshairsjs/runtime';

	const seen: MfeRegistration[] = [];
	crosshairsCall('onMfeRegistered', (r: MfeRegistration) => {
		seen.push(r); // { mfe, ownerTeam, buildId, role, canary }
	});
	crosshairsCall('onBeforeLogout', () => {
		const old = (window as any).__CROSSHAIRS__.snapshot(); // the session that is about to end
		console.info(`[my-plugin] ${seen.length} MFEs, ${old.cards.red} red cards before logout`);
	});
	```

2. Run the app and register a remote, or call `logout()`. The plugin's code runs at each point.

3. In the browser console, run `__CROSSHAIRS__.snapshot().instrumentationErrors`. A hook that throws is listed there under `plugin.mfeRegistered` or `plugin.beforeLogout`, and core goes on.

Keep the plugin in its own package and wrap the calls in `if (__CROSSHAIRS_ENABLED__)`, as for an adapter, so that a disabled build carries none of it. `@crosshairsjs/playwright` is a plugin of this kind: it keeps the old session's snapshot in an `onBeforeLogout` hook.

## Receive evidence in your own service

In SIT and UAT, no dev server stores the evidence, and the browser keeps only the latest 512 events. The platform team provides a sink behind its HTTPS gateway, such as a telemetry or logging service. [Collect evidence from SIT and UAT](/guide/collect-from-sit-and-uat) shows the whole flow.

1. Serve two routes under one base URL:

	| Route | Body |
	|---|---|
	| `POST <base>/flush` | A snapshot. The schema is `schemas/latest.schema.json`. |
	| `POST <base>/incident` | A frozen incident. The schema is `schemas/incident.schema.json`. |
	| `GET <base>/artifacts` | Optional. The store's `index.json`, for `crosshairs request`. |
	| `GET <base>/artifacts/<file>` | Optional. One file that the index names, for `crosshairs request`. |

	The body is JSON, sent with `content-type: application/json`. Reply with a `2xx` status to confirm the payload. The runtime treats `400` and `422` as a schema rejection, `413` as a payload that is too large, and any other status as an HTTP failure. It retries a failed send 3 times with backoff.

2. If the service runs on another origin than the app, allow the app's origin with CORS.

3. Add the service as a sink in the host's `boot()` options. A sink on another origin, and every sink in UAT, stays blocked until it has `optIn: true` and an approver:

	```ts
	boot({
		env: 'sit',
		manifests,
		sinks: [{
			name: 'my-service',
			url: 'https://crosshairs.example.internal/__crosshairs',
			optIn: true,
			approvedBy: 'Platform tech lead name',
			dataClass: 'metadata',
			headers: () => ({ Authorization: `Bearer ${getPlatformToken()}` }),
		}],
	});
	```

	`dataClass: 'metadata'` strips values before the runtime sends. Leave it out to send redacted values. The runtime calls `headers` before each send. For a gateway that checks the session cookie, set `credentials: 'include'` instead.

4. Run `npx crosshairs status` and check that the sink shows as `enabled`. A sink that shows `blocked-egress` is missing `optIn` or `approvedBy`.

At `pagehide`, the runtime sends the last payload with `sendBeacon`. A beacon can't carry headers and always sends cookies, so a sink with `headers` or `credentials: 'omit'` gets the last payload through `fetch` with `keepalive`. At that moment the runtime can't wait for an async `headers` function, so it uses the headers it got at boot or at the last send. The browser allows about 64 KB for all of these final sends together, and the runtime counts a payload over that as undelivered. The page never sees the reply to a final send, so the health report marks the end-of-session drain as unconfirmed.

`crosshairsDevMiddleware` shows how to serve these routes and keep the store in the format that the CLI reads. It keeps files in one folder and writes one payload at a time, so build the routes into your own service for a shared environment. See the [dev middleware reference](/reference/dev-middleware).
