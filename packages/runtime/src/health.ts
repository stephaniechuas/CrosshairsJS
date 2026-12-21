import { HEALTH_SCHEMA_VERSION } from './version.js';
import { redactArtifact, withBoundary, type RedactionCounters } from './redact.js';
import type { Envelope } from './envelope.js';
import type { SinkErrorClass } from './transport.js';

/**
 * Collector health report (data, not logs). Emitted at boot completion ("start") and at the final drain
 * ("end": pagehide, visibilitychange=hidden, logout or an explicit end). Versioned, schema-validated and
 * redacted like every other artifact, and attached to the snapshot under the identity envelope.
 */
export type SeamState = 'installed' | 'rechained' | 'zone-chained' | 'restored' | 'passthrough' | 'skipped' | 'unavailable' | 'tripped' | 'lost';
export type UnknownCause = 'untagged-mfe' | 'async-boundary' | 'zone' | 'third-party-script' | 'unattributed-stylesheet' | 'checkpoint-diff' | 'bridge-frame' | 'unclassified';

export interface HealthThresholds {
  /** Degraded when droppedEvents.total is above this. */
  droppedEvents: number;
  /** Degraded when payloads that could not be delivered (after retries) are above this. */
  sinkFailures: number;
  /** Degraded when the share of events attributed 'unknown' is above this percentage. */
  attributionUnknownPct: number;
}
/** Fewer governance events than this carry too little signal to call a session degraded on attribution alone. */
export const MIN_ATTRIBUTION_SAMPLE = 20;
export const DEFAULT_THRESHOLDS: HealthThresholds = { droppedEvents: 0, sinkFailures: 0, attributionUnknownPct: 60 };

export interface HealthReport {
  healthSchemaVersion: number;
  phase: 'start' | 'end';
  envelope: Envelope;
  bootStatus: {
    status: 'installed' | 'already-installed' | 'failed' | 'killed';
    bootPhase: 'pre-mount' | 'late';
    zoneDetectedAtSeq: number | null;
    instrumentationErrors: number;
    transitions: Array<{ seam: string; to: SeamState; seq: number }>;
    killedReason?: string;
    /** Stage 1 semantic-neutrality caveat: were hooks in place before the host captured globals? */
    hookTiming?: 'pre-host' | 'post-host';
    enabled?: boolean;
  };
  hookCoverage: Record<string, SeamState>;
  hookCoverageChanges: { lost: string[]; restored: string[]; tripped: string[] };
  droppedEvents: { total: number; ringOverflow: number; queueOverflow: number; redactionFailure: number; truncated: boolean };
  queueDepth: { depth: number; capacity: number; emptied: boolean | null; drainMethod: 'fetch' | 'beacon' | 'fetch-keepalive' | 'none' | null; drainConfirmed: boolean | null };
  sinkFailures: Array<{ sink: string; state: string; failures: number; undelivered: number; lastErrorClass: SinkErrorClass | null }>;
  redactionRemovals: RedactionCounters;
  attributionUnknown: { count: number; total: number; pct: number; byCause: Partial<Record<UnknownCause, number>> };
  memory: { bytes: number; baselineBytes: number; budgetBytes: number; budgetExceeded: boolean };
  hookLatency: { p50: number; p95: number; samples: number; budgetP50: number; budgetP95: number; budgetExceeded: boolean };
  thresholds: HealthThresholds;
  degraded: boolean;
  degradedReasons: string[];
  /** Stage 1 counters (tech design §0–2): ring, coalescing, pre-boot queue, epochs, skew, retention, singletons, host policy. */
  stage1?: {
    ringCapacity: number; coalescedEvents: number; coalescePerSecond: number;
    preBootQueue: { drained: number; dropped: number; rejected: number };
    routeEpoch: number; teardownGraceMs: number;
    manifestSchemaSkew: Array<{ mfe: string; buildId?: string; version: string }>; skewSuppressed: number;
    /** Runtime registrations refused because a different manifest for the same (mfe, buildId) came first. */
    manifestContested?: number;
    retention: { tracked: number; checks: number; dropped: number };
    ledger: { resources: number; evicted: number; violationResourcesDropped: number; mfesDropped: number; singletonsDropped: number };
    /** Overlapping or mismatched mount/unmount pairs (StrictMode, concurrent teardown). */
    epochRaces: number;
    /** Storage calls with a non-primitive key, left unobserved rather than guessing the key. */
    unobservedStorageKeys: number;
    /** Versions of other runtime copies that found this collector already bound (shared-chunk split). */
    runtimeCopies: string[];
    singletons: number; dualInstance: string[];
    hostPolicy: { configured: boolean; policyVersion: string | null };
    payloadPolicy: 'previews' | 'keys-and-types-only';
    /** Where the payload policy came from: the host's boot option, SIT's per-tab opt-in, or the environment default. */
    payloadPolicySource?: 'boot-option' | 'tab-opt-in' | 'default';
  };
}

export function evaluateDegradation(h: Omit<HealthReport, 'degraded' | 'degradedReasons'>): { degraded: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const t = h.thresholds;
  if (h.droppedEvents.total > t.droppedEvents) reasons.push(`droppedEvents ${h.droppedEvents.total} > ${t.droppedEvents}`);
  const undelivered = h.sinkFailures.reduce((n, s) => n + s.undelivered, 0);
  if (undelivered > t.sinkFailures) reasons.push(`undelivered sink payloads ${undelivered} > ${t.sinkFailures}`);
  if (h.attributionUnknown.total >= MIN_ATTRIBUTION_SAMPLE && h.attributionUnknown.pct > t.attributionUnknownPct) reasons.push(`attributionUnknown ${h.attributionUnknown.pct}% > ${t.attributionUnknownPct}%`);
  if (h.bootStatus.status === 'failed') reasons.push('boot failed');
  if (h.bootStatus.status === 'killed') reasons.push(`kill switch: ${h.bootStatus.killedReason ?? 'disabled'}`);
  if (h.hookCoverageChanges.lost.length) reasons.push(`seams lost mid-session: ${h.hookCoverageChanges.lost.join(', ')}`);
  return { degraded: reasons.length > 0, reasons };
}

type Con = { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void; table?: (d: unknown) => void; groupCollapsed?: (...a: unknown[]) => void; groupEnd?: () => void };

/**
 * Browser console summary: one per boundary (start, end) per page load, redacted to the CLI profile,
 * console.warn when degraded so it shows in filtered views. Uses console methods captured at boot.
 */
export function logHealth(con: Con, h: HealthReport): void {
  const r = withBoundary('console', () => redactArtifact(h));
  const head = `[crosshairs] session ${r.phase} · ${r.envelope.sessionId} · boot ${r.bootStatus.status} (${r.bootStatus.bootPhase})${r.degraded ? ' · DEGRADED' : ''}`;
  const rows = Object.entries(r.hookCoverage).map(([seam, state]) => ({ seam, state }));
  const lines = [
    `dropped ${r.droppedEvents.total}${r.droppedEvents.truncated ? ' (trail truncated)' : ''} · queue ${r.queueDepth.depth}/${r.queueDepth.capacity}`,
    `unknown attribution ${r.attributionUnknown.count}/${r.attributionUnknown.total} (${r.attributionUnknown.pct}%)`,
    `hook p50 ${r.hookLatency.p50}ms p95 ${r.hookLatency.p95}ms · memory ${r.memory.bytes}B${r.hookLatency.budgetExceeded || r.memory.budgetExceeded ? ' · BUDGET EXCEEDED' : ''}`,
    ...r.sinkFailures.filter((s) => s.failures).map((s) => `sink ${s.sink}: ${s.failures} failed attempt(s), ${s.undelivered} undelivered, last ${s.lastErrorClass}`),
    ...r.degradedReasons.map((x) => `degraded: ${x}`),
  ];
  try {
    const log = r.degraded ? con.warn : con.info;
    if (r.degraded) con.warn(`${head}: ${r.degradedReasons.join('; ')}`);
    if (con.groupCollapsed && con.groupEnd) {
      con.groupCollapsed(head);
      for (const l of lines) log(l);
      if (con.table) con.table(rows);
      con.groupEnd();
    } else log([head, ...lines].join('\n'));
  } catch { /* console unavailable: data is still in the artifact */ }
}

export { HEALTH_SCHEMA_VERSION };
