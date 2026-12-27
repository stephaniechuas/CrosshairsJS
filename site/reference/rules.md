# Rules

Each rule raises a card when the runtime sees the behavior. The card is Info, Yellow, or Red. The default mode in SIT and UAT is `report` for every rule.

## Rule catalog

| Rule | Card | Default mode in dev | What it flags |
|---|---|---|---|
| `undeclared-read` | Info | `observe` | A read of a resource that the manifest doesn't declare. |
| `undeclared-write` | Yellow | `warn` | A write outside the manifest's approved namespace. |
| `cross-mfe-clobber` | Yellow | `warn` | An overwrite of a subkey that another micro-frontend wrote last. |
| `zombie-write` | Yellow | `warn` | A write after the component unmounted and the teardown grace period ended. |
| `css-var-collision` | Yellow | `warn` | A redefinition of another micro-frontend's CSS custom property on `:root`. |
| `css-class-collision` | Yellow | `warn` | New styles for a class that another micro-frontend already styles. |
| `css-selector-bleed` | Yellow | `warn` | An unscoped selector that can style other micro-frontends. |
| `event-cycle` | Yellow | `warn` | A `CustomEvent` that its own handler chain dispatches again. |
| `event-depth-exceeded` | Yellow | `warn` | A `CustomEvent` chain deeper than `maxEventDepth`. |
| `secret-write` | Red | `report` | A credential written to shared storage or a window global. |
| `causal-chain` | Red | `report` | A crash after a flagged cross-MFE write. Only a `confirmed` one is enforceable. |
| `unstamped-remote` | Yellow | `warn` | A remote that loaded without build plugin stamps. It goes to the platform team. |
| `dormant-grant` | Info | `observe` | A remote used its host grant for a window global that its manifest no longer declares. The host's `requireDeclaration` turns the access into an undeclared read or write instead. |

These rules are outside the catalog and always run in `report` mode:

| Rule | Card | What it flags |
|---|---|---|
| `retained-handle` | Yellow | A listener, timer, or observer still alive after unmount and the teardown grace period. |
| `global-delete` | Info | A window global that disappeared. The runtime finds it at a checkpoint and doesn't know who deleted it. |
| `esm-singleton-bleed` | Yellow | A module singleton that kept state across a route change, in keys outside `allowedCrossRouteKeys`. |
| `esm-singleton-not-reset` | Yellow | A module singleton that is not back to its default state after its micro-frontend unmounted. |
| `layout-portal-escape` | Yellow | A portal rendered outside `layout.allowedPortalSelectors`. |
| `layout-zindex-budget` | Yellow | A `z-index` above `layout.maxZIndex`. |

## Modes

| Mode | Effect |
|---|---|
| `observe` | The runtime records the finding. |
| `warn` | It also writes one console warning per new fingerprint. |
| `report` | It also includes the finding in `crosshairs report`, the dashboard, and tickets. |

No mode blocks app code.

## Change a rule

Pass `policy.rules` to `boot()`. Each override can set `card`, `modes` per environment, and `escalation`:

```ts
boot({
	policy: {
		platformTeam: 'team-web-platform',
		rules: {
			'css-selector-bleed': { modes: { sit: 'observe' } },
			'undeclared-write': { card: 'info' },
		},
	},
});
```

`escalation` is `writer-team` or `platform`. The runtime ignores an unknown rule, card, mode, or environment and lists it in the policy registry.

## Fingerprints

Each finding has a fingerprint: `fp-` and 12 hex characters of SHA-1 over the rule, the resource, the writer micro-frontend, and the subkey. The same finding in another session, tab, or build has the same fingerprint. Each finding also carries an `artifactFingerprint`, which is `sha256:` and 64 hex characters, for tracker dedupe.
