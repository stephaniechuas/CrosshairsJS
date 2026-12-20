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
}

const g: any = typeof window !== 'undefined' ? window : globalThis;
const cx = (): Crosshairs | null => g.__CROSSHAIRS__ ?? null;

export function crosshairsFederationPlugin(opts: CrosshairsFederationOptions = {}) {
  const mfeOf = (name: string) => opts.mfeNames?.[name] ?? name;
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
