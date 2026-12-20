# @crosshairsjs/cli

CrosshairsJS agent CLI: impact, incident and reset queries over .crosshairs artifacts.

Part of [CrosshairsJS](../../README.md). Dev and SIT builds only; compiled out when `ENABLE_CROSSHAIRS` is not `true`.

## Commands

Run these commands from the application workspace that contains the `.crosshairs/` artifacts:

| Command | Description |
|---|---|
| `npx crosshairs impact <target> [--depth N]` | Trace related resources, functions, and MFEs from a resource ID, function ID, or MFE. Depth defaults to `2` and is capped at `6`. |
| `npx crosshairs incident [latest\|<id>]` | Show the latest frozen incident, or a specific incident by ID. `latest` is the default. |
| `npx crosshairs reset --yes` | Delete JSON artifacts in `.crosshairs/` and `.crosshairs/incidents/`. The `--yes` flag is required. |

For example, `--depth 10` is accepted but capped at depth 6:

```sh
npx crosshairs impact storage::local::shared:prefs --depth 10
```

Impact output includes the related graph, matching governance cards, and coverage for the instrumented surfaces. Add `--json` to any command for machine-readable output with `cliSchemaVersion: 1`.

### Options

| Option | Description |
|---|---|
| `--dir <path>` | Read or reset artifacts in this directory instead of the default `.crosshairs/`. |
| `--json` | Print machine-readable JSON output. |

## Example outputs

| Command | Availability | Example output |
|---|---|---|
| `npx crosshairs impact storage::local::shared:prefs --depth 10` | Available | [Impact example](#impact-example) |
| `npx crosshairs explain latest` | Future release | [Explain example](#future-explain-example) |

The impact output is derived from recorded artifacts. Although the example requests depth `10`, the CLI caps impact queries at depth `6`.

### Impact example

```text
Impact of storage::local::shared:prefs (depth 6)
- [resource] storage::local::shared:prefs
  - [function] remote-angular::src/checkout.component.ts#CheckoutComponent.ngOnInit  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-react::src/Cart.tsx#readPrefs  <- reads (reverse) storage::local::shared:prefs
  - [function] remote-wishlist::src/Wishlist.tsx#readJson  <- reads (reverse) storage::local::shared:prefs
    - [mfe] mfe::remote-angular  <- owns (reverse) remote-angular::src/checkout.component.ts#CheckoutComponent.ngOnInit
    - [mfe] mfe::remote-react  <- owns (reverse) remote-react::src/Cart.tsx#readPrefs
    - [mfe] mfe::remote-wishlist  <- owns (reverse) remote-wishlist::src/Wishlist.tsx#readJson
    - [resource] storage::local::wl:items  <- reads remote-wishlist::src/Wishlist.tsx#readJson
      - [resource] css-rule::remote-angular::button  <- writes mfe::remote-angular
      - [resource] css-var::--brand-color  <- writes mfe::remote-react
      - [resource] css-var::--ra-accent  <- writes mfe::remote-angular
      - [resource] css-var::--rr-accent  <- writes mfe::remote-react
      - [function] remote-react::src/mount.tsx#mount  <- owns mfe::remote-react
      - [function] remote-wishlist::src/mount.tsx#mount  <- owns mfe::remote-wishlist
      - [resource] remote::remote-angular  <- writes mfe::remote-angular
      - [resource] remote::remote-react  <- writes mfe::remote-react
      - [resource] remote::remote-wishlist  <- writes mfe::remote-wishlist
      - [resource] storage::local::rr:lastSeen  <- writes mfe::remote-react
        - [resource] message::MessagePort  <- writes remote-react::src/mount.tsx#mount
        - [mfe] mfe::host  <- writes (reverse) css-var::--brand-color
          - [resource] css-var::--surface  <- writes mfe::host
          - [function] host::src/App.tsx#mountApp  <- owns mfe::host
          - [function] host::src/App.tsx#Shell.useEffect  <- owns mfe::host
          - [resource] win::__SHARED_THEME__  <- wrote mfe::host

Governance cards:
  YELLOW css-selector-bleed   css-rule::remote-angular::button  mfe=remote-angular team=team-checkout fn=? seq=42
  YELLOW css-var-collision    css-var::--brand-color  mfe=remote-react team=team-cart fn=? seq=16

Coverage: storage=active cacheStorage=active windowGlobals=partial css=active asyncContext=partial crossOriginFrames=partial
```

### Future explain example

`explain` is planned for a future release. This illustrates how it could explain the same incident; the command is not available yet. LLM could get json of the below with `--json` tag and print out the description and generated suggested fixes.

```text
Incident inc_7 · TypeError in remote-angular (team-checkout) · causalityStatus: confirmed

What happened
  Checkout crashed while calculating the total, reading currency.symbol.
  Cart saved shared:prefs 2 ms earlier with currency as the string "USD",
  replacing Checkout's { code, symbol } object. Checkout then read that
  same value in the same chain of calls.

Who did it
  remote-react (team-cart) · Cart.tsx#savePrefsUsd, line 31 · confidence exact
  Card: YELLOW cross-mfe-clobber on storage::local::shared:prefs, subkey currency

Who broke
  remote-angular (team-checkout) · checkout.component.ts#computeTotal, line 52 · confidence exact

Coverage
  storage active · asyncContext partial

LLM inference:

  Suggested fix (owner: team-cart)
  - localStorage.setItem('shared:prefs', JSON.stringify({ ...p, currency: 'USD' }));
  + localStorage.setItem('shared:prefs', JSON.stringify({ ...p, currency: { code: 'USD', symbol: '$' } }));
  Or move Cart's preference to its own rr:prefs key, and stop writing shared:prefs.

Hardening (optional, owner: team-checkout)
  + const symbol = typeof prefs.currency === 'string' ? prefs.currency : prefs.currency?.symbol ?? '';

Also affected
  Cart (readPrefs) and Wishlist (readJson) read shared:prefs too, but neither has failed yet.
```

The causal chain and coverage in an explanation would come from recorded artifacts. Suggested fixes and hardening are possible LLM-generated recommendations, not recorded facts; review them before applying. Line numbers in this illustration are examples and are not currently stored in the incident schema.
