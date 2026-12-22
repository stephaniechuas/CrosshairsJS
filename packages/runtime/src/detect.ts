import { truncate } from './redact.js';

/**
 * Passive auto-detection of host-present libraries, CDN scripts and global handles. Results are untrusted
 * inputs: every probe only reads, is wrapped in try/catch, keeps strings it can validate (a version must look
 * like a version), and nothing here is ever a dependency, a load-order blocker or an incident source.
 */
export interface Detected {
  name: string;
  kind: 'framework' | 'federation' | 'telemetry' | 'analytics' | 'library' | 'script-origin';
  via: string;
  version: string | null;
  firstSeenSeq: number;
}

const ver = (v: unknown): string | null => (typeof v === 'string' && /^\d+(\.\d+){0,3}([.-][A-Za-z0-9.]+)?$/.test(v) ? truncate(v, 30) : null);

type Probe = [name: string, kind: Detected['kind'], via: string, test: (g: any) => boolean, version?: (g: any) => unknown];
const PROBES: Probe[] = [
  ['react', 'framework', 'window.__REACT_DEVTOOLS_GLOBAL_HOOK__ renderers', (g) => !!g.__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers?.size, (g) => [...(g.__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers?.values?.() ?? [])][0]?.version],
  ['zone.js', 'framework', 'window.Zone', (g) => typeof g.Zone === 'function' || !!g.Zone?.current],
  ['angular', 'framework', 'window.ng / [ng-version]', (g) => !!g.ng || !!g.document?.querySelector?.('[ng-version]'), (g) => g.document?.querySelector?.('[ng-version]')?.getAttribute?.('ng-version')],
  ['vue', 'framework', 'window.__VUE__', (g) => !!g.__VUE__],
  ['svelte', 'framework', 'window.__svelte', (g) => !!g.__svelte],
  ['module-federation-runtime', 'federation', 'window.__FEDERATION__', (g) => !!g.__FEDERATION__, (g) => g.__FEDERATION__?.__INSTANCES__?.[0]?.version ?? null],
  ['webpack-share-scopes', 'federation', 'window.__webpack_share_scopes__', (g) => !!g.__webpack_share_scopes__],
  ['jquery', 'library', 'window.jQuery', (g) => typeof g.jQuery === 'function', (g) => g.jQuery?.fn?.jquery],
  ['google-tag-manager', 'analytics', 'window.dataLayer / google_tag_manager', (g) => Array.isArray(g.dataLayer) || !!g.google_tag_manager],
  ['google-analytics', 'analytics', 'window.gtag / ga', (g) => typeof g.gtag === 'function' || typeof g.ga === 'function'],
  ['segment', 'analytics', 'window.analytics.track', (g) => typeof g.analytics?.track === 'function', (g) => g.analytics?.VERSION],
  ['datadog-rum', 'telemetry', 'window.DD_RUM', (g) => !!g.DD_RUM, (g) => g.DD_RUM?.version],
  ['sentry', 'telemetry', 'window.__SENTRY__ / Sentry', (g) => !!g.__SENTRY__ || !!g.Sentry, (g) => g.Sentry?.SDK_VERSION],
  ['new-relic', 'telemetry', 'window.newrelic', (g) => !!g.newrelic],
  ['opentelemetry', 'telemetry', 'window.__OTEL__ / otel globals', (g) => !!g.__OTEL__ || !!g[Symbol.for('opentelemetry.js.api.1')]],
];

export class Detector {
  private found = new Map<string, Detected>();
  private origins = new Set<string>();
  probeErrors = 0;

  /** Called at event-driven checkpoints (boot, remote load, mount, snapshot). Never on a timer. */
  scan(g: any, seq: number): Detected[] {
    const added: Detected[] = [];
    for (const [name, kind, via, test, version] of PROBES) {
      if (this.found.has(name)) continue;
      let hit = false;
      try { hit = !!test(g); } catch { this.probeErrors++; }
      if (!hit) continue;
      let v: string | null = null;
      try { v = version ? ver(version(g)) : null; } catch { this.probeErrors++; }
      const d: Detected = { name, kind, via, version: v, firstSeenSeq: seq };
      this.found.set(name, d); added.push(d);
    }
    // Script origins (late-arriving CDN and vendor scripts). Origin only, never the path or query.
    try {
      const here = String(g.location?.origin ?? '');
      for (const s of Array.from(g.document?.scripts ?? []) as HTMLScriptElement[]) {
        const src = s.src; if (!src) continue;
        let o: string; try { o = new URL(src).origin; } catch { continue; }
        if (o === here || this.origins.has(o) || this.origins.size >= 30) continue;
        this.origins.add(o);
        const d: Detected = { name: truncate(o, 80), kind: 'script-origin', via: 'document.scripts', version: null, firstSeenSeq: seq };
        this.found.set(`origin:${o}`, d); added.push(d);
      }
    } catch { this.probeErrors++; }
    return added;
  }

  list(): Detected[] { return [...this.found.values()].sort((a, b) => a.firstSeenSeq - b.firstSeenSeq || a.name.localeCompare(b.name)); }
}
