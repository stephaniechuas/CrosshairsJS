import type { Crosshairs } from './collector.js';

/**
 * Module Federation 2 runtime plugin (@module-federation/enhanced/runtime, runtimePlugins).
 * MF1 and MF2 remotes both arrive as containers with init/get, so one plugin covers both:
 * it wraps each container as the runtime initializes it, records load failures, and fetches the
 * optional build manifest for shape-based normalization. It never branches on an MF1/MF2 label.
 */
export interface CrosshairsFederationOptions {
  /** Remote name (as registered with the MF runtime) -> MFE id used in crosshairs.manifest.json. */
  mfeNames?: Record<string, string>;
  /** Remote name -> build manifest path relative to its entry (e.g. 'mf-manifest.json'). Omit for none. */
  manifestPaths?: Record<string, string>;
  /**
   * Fetch each remote's crosshairs.manifest.json from next to its entry and register it, so the host needs no list
   * of remote manifests and no mfeNames map (the manifest names its MFE). Default true. Skipped for a remote whose
   * mfeNames entry already has a manifest registered. Only runs while the collector is running in the tab.
   */
  fetchManifests?: boolean;
  /** File name next to the remote entry. Default 'crosshairs.manifest.json'. */
  manifestFile?: string;
  /** How long a remote's load may wait for its manifest. Default 2000 ms; then the remote loads without it. */
  manifestTimeoutMs?: number;
}

const g: any = typeof window !== 'undefined' ? window : globalThis;
// The running collector only: before boot (or in a tab where it never starts) window.__CROSSHAIRS__ can be the
// pre-boot queue array that remote bundles push their manifests into, which has none of these methods.
const cx = (): Crosshairs | null => {
  try {
    const c = g[Symbol.for('crosshairs.host.v1')] ?? g.__CROSSHAIRS__;
    return c && !Array.isArray(c) && typeof c.attachRemote === 'function' ? c : null;
  } catch { return null; }
};

const hasManifest = (c: Crosshairs, mfe: string): boolean => {
  try { return ((c.registries() as any)?.contracts?.manifests ?? []).some((m: { mfe: string }) => m.mfe === mfe); } catch { return false; }
};

export function crosshairsFederationPlugin(opts: CrosshairsFederationOptions = {}) {
  // Remote name -> MFE id learned from the remote's own manifest (an explicit mfeNames entry always wins).
  const learned = new Map<string, string>();
  const mfeOf = (name: string) => opts.mfeNames?.[name] ?? learned.get(name) ?? name;
  return {
    name: 'crosshairs-federation',
    beforeInitContainer(args: any) {
      cx()?.checkpoint('remote.beforeInit');
      return args;
    },
    async initContainer(args: any) {
      const c = cx();
      if (!c) return args;
      try {
        const info = args.remoteInfo ?? {};
        const name = String(info.name ?? 'unknown');
        const entryUrl = String(info.entry ?? '');
        const mapped = opts.mfeNames?.[name];
        if (opts.fetchManifests !== false && entryUrl && typeof (c as any).fetchManifest === 'function' && !(mapped && hasManifest(c, mapped))) {
          let url: string | null = null;
          try { url = new URL(opts.manifestFile ?? 'crosshairs.manifest.json', new URL(entryUrl, g.location?.href)).href; } catch { /* unparseable entry */ }
          const got = url ? await (c as any).fetchManifest(url, { timeoutMs: opts.manifestTimeoutMs ?? 2000 }) : null;
          // One MFE id per remote name: a second remote claiming an id already learned keeps its own name.
          if (got && !mapped && learned.size < 256 && ![...learned.entries()].some(([n, v]) => v === got && n !== name)) learned.set(name, got);
        }
        const manifestPath = opts.manifestPaths?.[name];
        const manifestUrl = entryUrl.endsWith('.json') ? entryUrl : manifestPath ? new URL(manifestPath, entryUrl).href : undefined;
        c.attachRemote({ mfe: mfeOf(name), entryUrl, container: args.remoteEntryExports, manifestUrl, targetWindow: g, initialized: args.shareScope });
        await c.loadManifest({ mfe: mfeOf(name), entryUrl, manifestUrl, isolatedFrame: false });
      } catch { /* never break remote loading */ }
      return args;
    },
    async errorLoadRemote(args: any) {
      try {
        const id = String(args?.id ?? '');
        const name = id.split('/')[0];
        cx()?.remoteLoadFailed(mfeOf(name), String(args?.origin?.options?.remotes?.find?.((r: any) => r.name === name)?.entry ?? id), String(args?.error?.message ?? args?.error ?? 'load failed'));
      } catch { /* ignore */ }
      return undefined; // no fallback module: let the host handle the failure
    },
    onLoad(args: any) {
      const c = cx();
      if (c) {
        try {
          const name = String(args?.remote?.name ?? String(args?.id ?? '').split('/')[0]);
          c.recordRemote(mfeOf(name), String(args?.remote?.entry ?? ''), 'get', `exposed ${String(args?.expose ?? args?.id ?? '')}`);
        } catch { /* ignore */ }
        c.checkpoint('remote.onLoad');
      }
      return args;
    },
  };
}
