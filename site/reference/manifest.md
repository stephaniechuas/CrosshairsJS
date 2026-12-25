# Manifest

Each micro-frontend has a `crosshairs.manifest.json`. It names the micro-frontend, its team and its source repository, and it lists the shared resources that the micro-frontend may read and write. The schema is `schemas/crosshairs.manifest.schema.json`.

## Example

```json
{
	"$schema": "../../../schemas/crosshairs.manifest.schema.json",
	"mfe": "remote-react",
	"ownerTeam": "team-cart",
	"repository": { "url": "https://github.com/acme/storefront", "directory": "apps/cart" },
	"approved": {
		"read": ["storage::local::shared:*", "win::__SHARED_THEME__", "css-var::--brand-color", "cache::rr-assets::*"],
		"write": ["storage::local::rr:*", "storage::local::shared:prefs", "win::__CART_COUNT__", "css-var::--rr-*"]
	},
	"css": { "scopePrefix": ".rr-" }
}
```

## Resource ids

A resource id has a kind and a name, joined by `::`. A pattern may use `*` as a wildcard.

| Kind | Example | Resource |
|---|---|---|
| `storage::local` | `storage::local::shared:prefs` | A `localStorage` key |
| `storage::session` | `storage::session::search:query` | A `sessionStorage` key |
| `cache` | `cache::rr-assets::*` | A Cache Storage cache and request |
| `win` | `win::__CART_COUNT__` | A window global |
| `css-var` | `css-var::--brand-color` | A CSS custom property |
| `custom-event` | `custom-event::crosshairs-demo:*` | A `CustomEvent` type |

## Fields

| Field | Type | Description |
|---|---|---|
| `mfe` | string | The micro-frontend name. `mfeId` is an alias. |
| `ownerTeam` | string | The owning team. `team` is an alias. |
| `buildId` | string | The build that this manifest describes. |
| `repository` | string or object | Where the micro-frontend's code lives. See [Repository](#repository). |
| `schemaVersion` | string | The manifest contract version. Absent means `1.0.0`. A major version other than 1 runs the micro-frontend's rules as no-ops and logs `manifest_schema_skew`. `secret-write` still reports. |
| `role` | string | `host` or `remote`. Only the host's boot options can set `host`. |
| `approved.read` | string[] | Resource patterns that the micro-frontend may read. |
| `approved.write` | string[] | Resource patterns that the micro-frontend may write. |
| `approved.reasons` | object | Why the micro-frontend needs each `approved.read` or `approved.write` entry, keyed by the entry. `crosshairs manifest --check --write` adds an empty reason for each entry it writes. While a reason is empty, the build rejects that entry, with the reason `no justification`, and leaves it out of the shipped manifest. A reason covers its key in both lists. The runtime ignores this field. |
| `multiWriter` | string[] | Resources that several micro-frontends may write without a `cross-mfe-clobber` finding. |
| `watchGlobals` | string[] | Window globals that the runtime intercepts at write time. Other globals are found by a diff at checkpoints. |
| `globals.reads` | string[] | Window globals that the micro-frontend reads. |
| `globals.writes` | string[] | Window globals that the micro-frontend writes. |
| `globals.requestedPermissions` | object[] | Requests for global access: `{ key, access, reason, repoRef }`. `access` is `read`, `write`, or `readwrite`. `manifest --check --write` adds requests with an empty `reason`. While `reason` is empty, the build rejects the request and leaves it out of the shipped manifest. |
| `globals.archived` | object[] | Globals the micro-frontend no longer needs: `{ key, access, from, archivedAt, grantRef, reason }`. `from` is `reads`, `writes`, or `requestedPermissions`. `archivedAt` is a UTC date, `YYYY-MM-DD`. `grantRef` is the request's `repoRef`, or `null`. `crosshairs permissions archive` writes the entries. The runtime ignores them, so an archived global isn't declared. Up to 100 entries. |
| `css.scopePrefix` | string | The class prefix of the micro-frontend's own styles, such as `.rr-`. |
| `css.tokens` | string[] | CSS tokens of the micro-frontend. The runtime stores them, and no 0.5.0 rule reads them. |
| `lifecycle.teardownGraceMs` | integer | Time after an unmount before late callbacks count as zombie writes. 0 to 60000. |
| `lifecycle.maxRetainedHandles` | integer | Live listeners and timers allowed after unmount. |
| `lifecycle.allowedPersistentSubscriptions` | string[] | Subscriptions that may outlive an unmount. |
| `state.esmSingletons` | object[] | Module singletons to watch: `{ name, resetOnUnmount, allowedCrossRouteKeys }`. |
| `layout.maxZIndex` | integer | The highest `z-index` the micro-frontend may use. |
| `layout.allowedPortalSelectors` | string[] | Where the micro-frontend may render portals, such as `#modal-root`. |
| `layout.styleScopeMode` | string | How the micro-frontend scopes its styles. The runtime stores it, and no 0.5.0 rule reads it. |
| `vendorAllowlist` | string[] | Vendor resources. Accepted and validated, not enforced in 0.5.0. |
| `crossRouteRetention` | boolean | Async work may outlive a route change and keep its owner. |

## Repository

`repository` takes the same shapes as `repository` in `package.json`:

- A URL: `https://github.com/acme/cart`, `git@git.acme.internal:cart/web.git` or `ssh://git@git.acme.internal:7999/scm/cart/web.git`.
- Shorthand: `acme/cart` (GitHub), `github:acme/cart`, `gitlab:acme/cart` or `bitbucket:acme/cart`.
- `{ "url": "...", "directory": "apps/cart" }` when the micro-frontend is one folder of a monorepo. `directory` is relative to the repository root.

The runtime removes credentials, queries and fragments from the URL, because the manifest ships next to the bundle. It drops a value that isn't a repository URL and keeps the rest of the manifest.

The dashboard links each micro-frontend name to its repository. For GitHub, GitLab, Bitbucket Cloud and Bitbucket Server (`/scm/` clone URLs) the link opens `directory`. For other hosts it opens the repository root, and the dashboard shows `directory` beside it. To link straight to a folder on another host, put the folder's https address in `url` and leave out `directory`.

`crosshairs init` fills `repository` from `--repository`, then from `repository` in the micro-frontend's `package.json`, then from the git `origin` remote. In a monorepo it sets `directory` to the micro-frontend's folder. `crosshairs doctor` warns when a manifest has no `repository`.

## Window globals need the host's approval

For window globals, a remote's manifest is a request. A remote that lists a global under `approved.write` gets an Info `pending-review` finding until the host approves it. The dashboard counts it under **Pending approval**, not as a finding. The host approves globals in its own manifest, in the `allow` list of `hostPolicy`, or in a grant pinned to a full 40-character commit SHA. `crosshairs permissions approve` writes such a grant. A denial or a revocation always wins.

A grant counts only while the remote's manifest declares the global. A global that the manifest dropped or archived, and that the host still grants, gets an Info `dormant-grant` finding, and the access is still allowed. With `requireDeclaration: true` in `hostPolicy`, the grant stops counting and the access is an undeclared read or write. [Archive a global the MFE no longer needs](/reference/cli#archive-a-global-the-mfe-no-longer-needs) shows the lifecycle.

Storage, cache, and CSS resources need no host approval. The micro-frontend's own manifest approves them.

## Where the runtime gets manifests

- From the host's `boot({ manifests })`, for the host's own manifest, which can't be replaced at runtime. A remote's manifest passed here is accepted with a console warning, and the remote's own copy replaces it when the remote runs.
- From a remote's own bundle when it runs. The build plugin queues `registerStamp` and then `registerManifest` before the remote's code. You can also push `['registerManifest', manifest]` to `window.__CROSSHAIRS__` yourself. Outside dev, the runtime refuses a runtime manifest for a build that it hasn't seen on the page, and one whose team disagrees with the build stamp. Registering the same manifest again returns `true` and changes nothing; `crosshairs doctor` shows an info line so you can drop the extra call. Outside dev, the first manifest registered for a build stays for the page, for the main build and for a canary build alike. A different one is refused, and counted in `stage1.manifestContested` when its team or approvals differ.

The runtime rejects an invalid manifest with its errors in `manifestErrors`. The micro-frontend then shows as `manifest missing`.
