# CrosshairsJS

CrosshairsJS  traces who changed shared browser state, which MFE consumed it, and whether that change caused a later bug. It works across independently deployed Module Federation remotes, and it names the team, the file, and the function.

It aims to tag all functions and resources at compile time and collects observations at runtime seams that are hard to trace.

Read the docs at [stephaniechuas.github.io/CrosshairsJS](https://stephaniechuas.github.io/CrosshairsJS/).

```mermaid
flowchart LR
	subgraph Build["Build time"]
		BP["Build plugin<br/>stamps each function with its MFE, team, file, and line"]
	end
	subgraph Browser["Browser: dev, SIT, or UAT"]
		RT["Runtime<br/>records reads and writes on shared state"]
		AD["React and Angular adapters<br/>name the component"]
	end
	subgraph Store["Your dev server or platform sink"]
		MW["Dev middleware or sink<br/>keeps sessions and incidents"]
	end
	CLI["CLI<br/>explain, report, map"]
	BP --> RT
	AD --> RT
	RT -->|"POST /flush and /incident"| MW
	MW --> CLI
	CLI --> Dev["Developers"]
	CLI --> Lead["Tech leads"]
	CLI --> Agent["Coding agents"]
```

The runtime watches Web Storage, Cache Storage, window globals, CSS, custom events, messages, and async handoffs. When a remote crashes, the CLI says which other remote wrote the value that it read.

```text
$ npx crosshairs explain latest
Incident inc-0045-1be9d91e · TypeError in remote-angular (team-checkout) · causalityStatus: confirmed

What happened
  remote-angular (team-checkout) crashed with TypeError: Cannot read properties of undefined (reading 'toUpperCase') in CheckoutComponent.computeTotal.
  remote-react (team-cart) wrote localStorage key "shared:prefs" 55 ms earlier: currency changed from an object with code, symbol to the string "USD".
```

The [example output](https://stephaniechuas.github.io/CrosshairsJS/examples) page shows the rest of this answer and every other command.

## Where it runs

CrosshairsJS runs in local dev and SIT. It runs in UAT only with a sink that someone approves by name. The build plugin compiles it out of preprod and production builds. Data stays in the browser, on your own dev server, and in the sink that your platform provides. It is not a production monitoring service.

## Packages

The packages are on npm under the `@crosshairsjs` scope. To install them, follow [Add CrosshairsJS to your app](https://stephaniechuas.github.io/CrosshairsJS/guide/add-to-your-app#install-the-packages).

| Package | What it does |
|---|---|
| [`@crosshairsjs/build-plugin`](packages/build-plugin/README.md) | Stamps functions at build time. Works with Rsbuild, Rspack, webpack, and esbuild. |
| [`@crosshairsjs/runtime`](packages/runtime/README.md) | Records reads and writes in the browser, freezes the first error, and sends evidence to a sink. |
| [`@crosshairsjs/react-adapter`](packages/react-adapter/README.md) | Names the React component behind an event and catches render errors. |
| [`@crosshairsjs/angular-adapter`](packages/angular-adapter/README.md) | Names the Angular component and installs an `ErrorHandler`. |
| [`@crosshairsjs/dev-middleware`](packages/dev-middleware/README.md) | Stores sessions and incidents on your dev server. |
| [`@crosshairsjs/cli`](packages/cli/README.md) | Explains incidents, reports findings by team, and checks manifests. |
| [`@crosshairsjs/playwright`](packages/playwright/README.md) | Optional. A Playwright fixture that tags, gates and attaches evidence for each test. |

## Try it in the sandbox

The sandbox has a React host and four remotes. One button makes the Cart remote break the Checkout remote.

```bash
pnpm install
pnpm build
pnpm --filter mf-sandbox build:on
pnpm --filter mf-sandbox serve
```

Open `http://localhost:4100`. The [sandbox tutorial](https://stephaniechuas.github.io/CrosshairsJS/tutorial/trace-a-crash) walks through the crash and the CLI output.

## Test it

```bash
pnpm test:unit
pnpm sandbox:build
cd examples/mf-sandbox
npx playwright install chromium
npx playwright test
npx playwright test -c playwright.off.config.ts
```

The Playwright suites test only Chromium. [docs/0.5.0-decisions.md](docs/0.5.0-decisions.md#browser-matrix) lists what changes in Firefox and WebKit.

## Learn more

- [How attribution and causality work](https://stephaniechuas.github.io/CrosshairsJS/concepts/attribution-and-causality)
- [Defaults and limits](https://stephaniechuas.github.io/CrosshairsJS/reference/defaults-and-limits)
- [Decisions behind 0.5.0](docs/0.5.0-decisions.md)
- [Changelog](CHANGELOG.md)
