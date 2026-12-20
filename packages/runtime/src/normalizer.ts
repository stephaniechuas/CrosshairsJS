import type { CrosshairsManifest, NormalizedRemoteDescriptor } from './types.js';
import { sha1_8 } from './sha1.js';

type Kind = NormalizedRemoteDescriptor['manifestKind'];
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Shape predicates, in precedence order. Filenames are never consulted. */
const SHAPES: Array<[Exclude<Kind, 'none'>, (j: any) => boolean]> = [
  ['federation-stats', (j) => isObj(j) && isObj(j.metaData) && Array.isArray(j.exposes) && Array.isArray(j.shared)],
  ['federation-json', (j) => isObj(j) && Array.isArray(j.exposes) && Array.isArray(j.shared) &&
    j.exposes.every((e: any) => isObj(e) && 'key' in e && 'outFileName' in e) && j.shared.every((s: any) => isObj(s) && 'packageName' in s)],
  ['asset-manifest', (j) => isObj(j) && isObj(j.files) && Array.isArray(j.entrypoints)],
];

export function classifyManifest(json: unknown): { kind: Kind; matched: Kind[] } {
  const matched = SHAPES.filter(([, p]) => { try { return p(json); } catch { return false; } }).map(([k]) => k);
  return { kind: matched[0] ?? 'none', matched };
}

export interface NormalizeInput {
  entryUrl: string;
  manifestUrl?: string;
  manifestJson?: unknown;
  /** HTTP status of the manifest fetch, when one was made. */
  status?: number;
  crosshairsManifest?: CrosshairsManifest;
  /** buildId stamped by @crosshairsjs/build-plugin into fnMeta (highest precedence). */
  fnMetaBuildId?: string;
  remoteKey?: string;
  isolatedFrame?: boolean;
}

function entryUrlSuffix(entryUrl: string): string | undefined {
  const m = /[?#](?:v=|build=|b=)?([A-Za-z0-9._-]{4,})$/.exec(entryUrl);
  return m?.[1];
}

export function normalizeRemote(input: NormalizeInput): NormalizedRemoteDescriptor {
  const diagnostics: string[] = [];
  const ok = input.status === undefined || (input.status >= 200 && input.status < 300);
  const json = ok ? input.manifestJson : undefined;
  if (!ok) diagnostics.push(`manifest HTTP ${input.status}`);
  const { kind, matched } = classifyManifest(json);
  const manifestAmbiguous = matched.length > 1;
  if (manifestAmbiguous) diagnostics.push(`manifest matched ${matched.join(', ')}; precedence chose ${kind}`);
  if (json !== undefined && kind === 'none') diagnostics.push('unrecognized manifest shape');
  const cm = input.crosshairsManifest;
  const j: any = json;

  let mfe = cm?.mfe ?? input.remoteKey ?? 'unknown';
  let exposes: NormalizedRemoteDescriptor['exposes'] = [];
  let shared: NormalizedRemoteDescriptor['shared'] = [];
  let remotes: string[] = [];
  let entrypoints: string[] = [];
  let manifestBuildId: string | undefined;

  if (kind === 'federation-stats') {
    const name = j.metaData?.name ?? j.name;
    if (!cm?.mfe && name) mfe = name;
    if (cm?.mfe && name && cm.mfe !== name) diagnostics.push(`remote identity mismatch: manifest name ${name} vs declared ${cm.mfe}`);
    exposes = j.exposes.map((e: any) => ({ key: String(e.path ?? e.name ?? e.key), file: firstAsset(e.assets) ?? e.file }));
    shared = j.shared.map((s: any) => clean({ packageName: String(s.name), version: s.version, requiredVersion: s.requiredVersion, singleton: s.singleton }));
    remotes = Array.isArray(j.remotes) ? j.remotes.map((r: any) => String(r.alias ?? r.name ?? r.federationContainerName ?? r)) : [];
    const bv = j.metaData?.buildInfo?.buildVersion;
    // MF2 writes 'UNKNOWN' when the app has no package version: treat it as absent.
    manifestBuildId = typeof bv === 'string' && bv && bv !== 'UNKNOWN' ? bv : undefined;
  } else if (kind === 'federation-json') {
    if (!cm?.mfe && j.name) mfe = j.name;
    if (cm?.mfe && j.name && cm.mfe !== j.name) diagnostics.push(`remote identity mismatch: manifest name ${j.name} vs declared ${cm.mfe}`);
    exposes = j.exposes.map((e: any) => ({ key: String(e.key), file: e.outFileName }));
    shared = j.shared.map((s: any) => clean({ packageName: String(s.packageName), version: s.version, requiredVersion: s.requiredVersion, singleton: s.singleton, strictVersion: s.strictVersion }));
    if (j.importMap) entrypoints.push(String(j.importMap));
  } else if (kind === 'asset-manifest') {
    entrypoints = j.entrypoints.map(String);
    manifestBuildId = sha1_8([...entrypoints].sort().join('\n'));
  }
  if (input.remoteKey && input.remoteKey !== mfe) diagnostics.push(`remote registration key ${input.remoteKey} differs from mfe ${mfe}`);

  let buildId: string;
  let buildIdSource: NormalizedRemoteDescriptor['buildIdSource'];
  if (input.fnMetaBuildId) { buildId = input.fnMetaBuildId; buildIdSource = 'fn-meta'; }
  else if (kind === 'federation-stats' && manifestBuildId) { buildId = manifestBuildId; buildIdSource = 'federation-stats'; }
  else if (kind === 'asset-manifest' && manifestBuildId) { buildId = manifestBuildId; buildIdSource = 'asset-manifest'; }
  else if (cm?.buildId) { buildId = cm.buildId; buildIdSource = 'crosshairs-manifest'; }
  else { buildId = entryUrlSuffix(input.entryUrl) ?? 'unknown'; buildIdSource = 'entry-url-low-confidence'; }

  const d: NormalizedRemoteDescriptor = {
    mfe, entryUrl: input.entryUrl, manifestKind: kind, buildId, buildIdSource,
    exposes, shared, remotes, entrypoints,
  };
  if (input.manifestUrl) d.manifestUrl = input.manifestUrl;
  if (cm?.ownerTeam) d.ownerTeam = cm.ownerTeam; // policy only ever comes from crosshairs.manifest.json
  if (input.isolatedFrame !== undefined) d.isolatedFrame = input.isolatedFrame;
  if (manifestAmbiguous) d.manifestAmbiguous = true;
  if (diagnostics.length) d.diagnostics = diagnostics;
  return d;
}

function firstAsset(assets: any): string | undefined {
  const js = assets?.js?.sync ?? assets?.js;
  return Array.isArray(js) && js.length ? String(js[0]) : undefined;
}
function clean<T extends object>(o: T): T {
  for (const k of Object.keys(o)) if ((o as any)[k] === undefined) delete (o as any)[k];
  return o;
}

/** Fetch the configured manifest (relative to entryUrl) and normalize. Never throws. */
export async function fetchAndNormalize(
  input: Omit<NormalizeInput, 'manifestJson' | 'status'> & { manifestPath?: string },
  fetchImpl: typeof fetch,
): Promise<NormalizedRemoteDescriptor> {
  const manifestUrl = input.manifestUrl ?? (input.manifestPath ? new URL(input.manifestPath, input.entryUrl).href : undefined);
  if (!manifestUrl) return normalizeRemote(input);
  try {
    const res = await fetchImpl(manifestUrl, { credentials: 'omit' });
    let json: unknown;
    if (res.ok) { try { json = await res.json(); } catch { json = undefined; } }
    const d = normalizeRemote({ ...input, manifestUrl, manifestJson: json, status: res.status });
    if (res.ok && json === undefined) (d.diagnostics ??= []).push('invalid JSON');
    return d;
  } catch (e) {
    const d = normalizeRemote({ ...input, manifestUrl, status: 0 });
    (d.diagnostics ??= []).push(`manifest fetch failed`);
    return d;
  }
}
