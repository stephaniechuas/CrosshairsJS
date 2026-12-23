/**
 * Version contract for 0.5.0. Every artifact, stamp, wire message and CLI output names the format it follows,
 * so a reader can tell which version wrote it and migrate or reject it explicitly.
 */

/** Runtime / package release. */
export const RUNTIME_VERSION = '0.5.1';

/** latest.json and incident artifacts. 1 = 0.1.x/0.2.0 (150-event trail, no envelope); 2 = 0.5.0. */
export const ARTIFACT_SCHEMA_VERSION = 2 as const;

/** JSON printed by the CLI (`--json`). 1 = 0.2.0; 2 = 0.5.0 (adds the identity envelope to every output). */
export const CLI_SCHEMA_VERSION = 2 as const;

/**
 * Build-plugin stamp format. 0 = stamps written by build plugins before 0.5.0 (no `sv` field);
 * 1 = 0.5.0 (adds `sv` and `pv` and a per-module registration). The runtime accepts both; anything newer
 * is recorded as `unsupported` in the attribution registry and still used for attribution, at the
 * fields it shares with format 1.
 */
export const STAMP_FORMAT_VERSION = 1;
export const ACCEPTED_STAMP_VERSIONS: readonly number[] = [0, 1];

/** crosshairs:v1 bridge envelope. The protocol name stays `crosshairs:v1`; `v` versions the envelope inside it. */
export const BRIDGE_PROTOCOL = 'crosshairs:v1';
export const BRIDGE_WIRE_VERSION = 2;
export const ACCEPTED_BRIDGE_WIRE_VERSIONS: readonly number[] = [1, 2];

/** Health report format. */
export const HEALTH_SCHEMA_VERSION = 1;

/** Registries (attribution, contracts, sources, sinks, policy, adapters, redaction) share one version. */
export const REGISTRY_VERSION = 1;

/** Compare two dotted versions numerically (missing parts count as 0). */
export function compareVersions(a: string, b: string): number {
  const pa = String(a).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}
