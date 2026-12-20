# Changelog

## 0.2.0 (20 Dec 2026)

First full release of CrosshairsJS (MVP 1). This tag replaces an earlier v0.2.0 tag that had no `crosshairs explain`.

- Packages: `@crosshairsjs/runtime`, `build-plugin` (Rsbuild, Rspack, webpack, esbuild), `react-adapter`, `angular-adapter`, `dev-middleware`, `cli` (`crosshairs impact`, `crosshairs incident`, `crosshairs explain`, `crosshairs reset`).
- Pre-mount boot, Zone-safe hook chaining with no periodic re-patching, redaction at every exit, `causalityStatus`, `attributionConfidence` and coverage reporting.
- Info, Yellow and Red cards on localStorage and sessionStorage, CacheStorage, declared window globals, CSS custom properties, shared class names (`css-class-collision`), selector bleed and CustomEvent cycles.
- New `crosshairs explain [latest|<id>]`: a plain-language explanation of an incident, with what happened, who caused it, who broke, a suggested fix and optional hardening, each with file and line. Deterministic templates, no LLM, nothing sent anywhere. Exit code 3 when `causalityStatus` is `unknown`.
- New `crosshairs explain --cards`: explains the current Yellow and Info cards when nothing has crashed. `explain --json` follows `schemas/explain.schema.json` (cliSchemaVersion 1).
- Runtime: trail events, violations and incidents carry `offendingFile` and `offendingLine`; the causal record carries the writer's time, values, subkey and confidence, and both teams.
- `impact`: says when `--depth` was capped, adds `--no-ownership`, marks shared helpers instead of expanding through them, shows `fn=(stylesheet)` for cards from page stylesheets, and no longer links error events into the graph.
- Sandbox: React 18 host on Rsbuild with Module Federation 2, React 18 MF1 and MF2 remotes, and one Angular 18 + Zone.js example remote, with dev, SIT and stripped builds.
- CLI README with real example outputs; golden tests built from incidents captured in the sandbox.
