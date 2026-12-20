# Changelog

## 0.2.0 (20 Dec 2026)

First release of CrosshairsJS (MVP 1).

- Packages: `@crosshairsjs/runtime`, `build-plugin` (Rsbuild, Rspack, webpack, esbuild), `react-adapter`, `angular-adapter`, `dev-middleware`, `cli` (`crosshairs impact`, `crosshairs incident`, `crosshairs reset`).
- Pre-mount boot, Zone-safe hook chaining with no periodic re-patching, redaction at every exit, `causalityStatus`, `attributionConfidence` and coverage reporting.
- Info, Yellow and Red cards on localStorage and sessionStorage, CacheStorage, declared window globals, CSS custom properties, shared class names (`css-class-collision`), selector bleed and CustomEvent cycles.
- Sandbox: React 18 host on Rsbuild with Module Federation 2, React 18 MF1 and MF2 remotes, and one Angular 18 + Zone.js example remote.
- CLI README with command details and example outputs.

## Next: 0.3.0

- `crosshairs explain`, deterministic and without an LLM. See `docs/specs/crosshairs-explain.md`.
