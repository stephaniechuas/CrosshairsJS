# Trace a crash in the sandbox

In this tutorial, you run the sandbox app from the CrosshairsJS repository. You make one micro-frontend break another, then ask the CLI which one caused the crash.

You need Node.js 22, pnpm 10, git, and a desktop browser.

The sandbox is a React host that loads three remotes through Module Federation. Cart is a React remote. Checkout is an Angular remote. Wishlist is a React remote. Cart and Checkout both use a `localStorage` key named `shared:prefs`.

## Build the sandbox

1. Clone the repository and install its dependencies:

	```sh
	git clone https://github.com/stephaniechuas/CrosshairsJS
	cd CrosshairsJS
	pnpm install
	```

2. Build the packages and the sandbox's dev build:

	```sh
	pnpm build
	pnpm --filter mf-sandbox build:on
	```

	The last line of output is `built 5 apps with Rsbuild into dist-on (ENABLE_CROSSHAIRS=true)`.

3. Start the sandbox servers:

	```sh
	pnpm --filter mf-sandbox serve
	```

	The terminal shows `sandbox serving` and the ports `:4100-:4106`. Leave this terminal open.

## Break Checkout from Cart

1. Open `http://localhost:4100` in your browser.
2. Click **Both**. Cart and Checkout render on the same page.
3. In Cart, click **Save prefs (USD)**. Cart writes the string `"USD"` to the `currency` field of `shared:prefs`. Checkout expects `currency` to be an object with `code` and `symbol`.
4. In Checkout, click **Pay (timer)**. The browser console shows a `TypeError` from Checkout.

CrosshairsJS freezes the first error as an incident and sends it to the sandbox server. The server writes it to `examples/mf-sandbox/.crosshairs/`.

```mermaid
sequenceDiagram
	participant Cart as Cart (remote-react)
	participant Prefs as localStorage "shared:prefs"
	participant Checkout as Checkout (remote-angular)
	participant Runtime as CrosshairsJS runtime
	participant Server as Sandbox server
	Cart->>Prefs: write currency = "USD"
	Runtime-->>Runtime: record the write with a Yellow card
	Checkout->>Prefs: read currency
	Checkout-xCheckout: TypeError in computeTotal
	Runtime-->>Runtime: freeze the incident as confirmed
	Runtime->>Server: POST /__crosshairs/incident
```

## Ask the CLI who caused it

1. Look at the terminal that runs the sandbox server. The dev middleware has already printed the first lines of `explain` there: the `causalityStatus`, who did it, and who broke.
2. For the whole answer, open a second terminal in the `CrosshairsJS` folder and run `explain` on the latest incident:

	```sh
	cd examples/mf-sandbox
	npx crosshairs explain latest
	```

	The output starts like this. Your incident id and the time between the write and the crash are different.

	```text
	Incident inc-0045-1be9d91e · TypeError in remote-angular (team-checkout) · causalityStatus: confirmed

	What happened
	  remote-angular (team-checkout) crashed with TypeError: Cannot read properties of undefined (reading 'toUpperCase') in CheckoutComponent.computeTotal.
	  remote-react (team-cart) wrote localStorage key "shared:prefs" 55 ms earlier: currency changed from an object with code, symbol to the string "USD".
	  remote-angular then read that value in the same chain of calls.

	Who did it
	  remote-react (team-cart) · src/Cart.tsx#Cart.savePrefsUsd, function at line 29 · confidence exact
	  Card: YELLOW cross-mfe-clobber on storage::local::shared:prefs, subkey currency

	Who broke
	  remote-angular (team-checkout) · src/checkout.component.ts#CheckoutComponent.computeTotal, function at line 48 · confidence exact
	```

3. Read the three parts of the answer:

	- **What happened.** `causalityStatus: confirmed` means that Checkout read the value that Cart wrote, in the same chain of calls, and then crashed.
	- **Who did it.** The write came from `Cart.savePrefsUsd` in Cart's `src/Cart.tsx`. Cart's team owns the fix.
	- **Who broke.** Checkout crashed in `CheckoutComponent.computeTotal`.

	Further down, the output suggests two fixes for Cart's team. One keeps the object shape. The other moves Cart's value to its own key, `rr:prefs`.

4. Print the same incident as a ticket that you can paste into your tracker:

	```sh
	npx crosshairs explain latest --ticket
	```

5. Stop the sandbox servers with **Ctrl+C** in the first terminal.

## Next steps

- See what the other commands print in the [example output](/examples).
- [Add CrosshairsJS to your app](/guide/add-to-your-app).
- [Find the cause of a crash](/guide/debug-a-crash) in your own app.
- Read how CrosshairsJS decides between `confirmed`, `correlated`, and `unknown` in [attribution and causality](/concepts/attribution-and-causality).
