import { sha1Hex } from './sha1.js';
import { fingerprint, incidentFingerprint } from './policy.js';
import { ARTIFACT_SCHEMA_VERSION, HEALTH_SCHEMA_VERSION } from './version.js';
import { serializeArtifact } from './serialize.js';
import type { Envelope } from './envelope.js';

/**
 * Artifact migration. Readers (CLI, dev middleware, dashboard) call this before validating, so artifacts from
 * older runtimes stay usable:
 *  - schemaVersion 1 (0.1.x / 0.2.0): 150-event trail, 120-char previews, no envelope, health or fingerprints.
 *  - "0.3.0 envelopes": 0.3.0 was never published (it became 0.2.0's `explain`), so its artifacts are
 *    schemaVersion 1. Any artifact carrying a partial `envelope` (sessionId without instance metadata) is
 *    completed here too.
 * Migration never invents evidence: synthesized fields are marked (`migratedFrom`, legacy ids, zero counts),
 * and values are copied, never re-derived from source.
 */
export interface MigrationResult<T = any> { artifact: T; from: number; to: number; kind: 'latest' | 'incident' | 'unknown'; notes: string[] }

export function detectArtifactVersion(a: any): { kind: 'latest' | 'incident' | 'unknown'; schemaVersion: number | null } {
  if (!a || typeof a !== 'object') return { kind: 'unknown', schemaVersion: null };
  const kind = typeof a.incidentId === 'string' && a.error ? 'incident' : Array.isArray(a.trail) && a.governanceViolationsByResource ? 'latest' : 'unknown';
  return { kind, schemaVersion: Number.isInteger(a.schemaVersion) ? a.schemaVersion : null };
}

function legacyEnvelope(a: any, partial?: Partial<Envelope>): Envelope {
  const digest = sha1Hex(serializeArtifact({ seq: a.seq ?? a.frozenAtSeq ?? 0, t: a.trail?.[0]?.t ?? 0, id: a.incidentId ?? null })).slice(0, 16);
  const sessionId = typeof partial?.sessionId === 'string' ? partial.sessionId : `s-${digest}`;
  return {
    sessionId,
    journeyId: typeof partial?.journeyId === 'string' ? partial.journeyId : 'legacy',
    seq: Number.isInteger(partial?.seq) ? partial!.seq! : a.seq ?? a.frozenAtSeq ?? 0,
    instance: {
      instanceId: `i-legacy${digest.slice(0, 8)}`, loadIndex: 1, env: a.env ?? 'sit', runtimeVersion: '0.2.0', origin: null, path: null,
      startedAt: '1970-01-01T00:00:00.000Z', userAgentClass: 'unknown', ...(partial?.instance ?? {}),
    },
    ...(partial?.correlation ? { correlation: partial.correlation } : {}),
  };
}

function migrateViolations(byRes: Record<string, any[]> | undefined): void {
  for (const list of Object.values(byRes ?? {})) for (const v of list) {
    v.fingerprint ??= fingerprint({ rule: v.rule, resource: v.resource, writer: v.mfe ?? null, subKey: v.subKey ?? null });
    v.policyMode ??= 'report';
    if (v.escalationOwner === undefined) v.escalationOwner = v.ownerTeam ?? null;
  }
}

function legacyHealth(a: any, env: Envelope, notes: string[]) {
  const trail: any[] = a.trail ?? [];
  const counted = trail.filter((e) => e.kind !== 'lifecycle' && e.kind !== 'instrumentation');
  const unknown = counted.filter((e) => e.attributionConfidence === 'unknown').length;
  const hookCoverage: Record<string, string> = {};
  for (const h of a.hooks ?? []) hookCoverage[h.target] = h.state;
  const t = a.telemetry ?? { hookLatencyMs: { p50: 0, p95: 0, samples: 0 }, memoryBytes: 0, budgets: { p50Ms: 0.5, p95Ms: 3, memoryBytes: 1_000_000 } };
  const zero = { removed: 0, truncated: 0 };
  return {
    healthSchemaVersion: HEALTH_SCHEMA_VERSION, phase: 'snapshot', envelope: env,
    bootStatus: { status: 'installed', bootPhase: a.bootPhase ?? 'pre-mount', zoneDetectedAtSeq: a.zoneDetectedAtSeq ?? null, instrumentationErrors: (a.instrumentationErrors ?? []).length, transitions: [] },
    hookCoverage, hookCoverageChanges: { lost: [], restored: [], tripped: [] },
    droppedEvents: { total: 0, ringOverflow: 0, queueOverflow: 0, redactionFailure: 0, truncated: trail.length >= 150 },
    queueDepth: { depth: 0, capacity: 0, emptied: null, drainMethod: null, drainConfirmed: null },
    sinkFailures: [],
    redactionRemovals: { record: zero, export: zero, bridge: zero, sink: zero, console: zero, middleware: zero, cli: zero },
    attributionUnknown: { count: unknown, total: counted.length, pct: counted.length ? Math.round((unknown / counted.length) * 1000) / 10 : 0, byCause: {} },
    memory: { bytes: t.memoryBytes, baselineBytes: 0, budgetBytes: t.budgets.memoryBytes, budgetExceeded: t.memoryBytes > t.budgets.memoryBytes },
    hookLatency: { p50: t.hookLatencyMs.p50, p95: t.hookLatencyMs.p95, samples: t.hookLatencyMs.samples, budgetP50: t.budgets.p50Ms, budgetP95: t.budgets.p95Ms, budgetExceeded: t.hookLatencyMs.p50 > t.budgets.p50Ms || t.hookLatencyMs.p95 > t.budgets.p95Ms },
    thresholds: { droppedEvents: 0, sinkFailures: 0, attributionUnknownPct: 60 },
    degraded: false,
    degradedReasons: [],
  };
}

/** Migrates a latest.json or incident artifact to the current schema. Input is not mutated. */
export function migrateArtifact<T = any>(input: unknown): MigrationResult<T> {
  const { kind, schemaVersion } = detectArtifactVersion(input);
  const notes: string[] = [];
  if (kind === 'unknown') return { artifact: input as T, from: schemaVersion ?? 0, to: schemaVersion ?? 0, kind, notes: ['not a Crosshairs artifact'] };
  const a = JSON.parse(JSON.stringify(input));
  const from = schemaVersion ?? 1;
  if (from > ARTIFACT_SCHEMA_VERSION) return { artifact: a, from, to: from, kind, notes: [`schemaVersion ${from} is newer than this reader (${ARTIFACT_SCHEMA_VERSION}); upgrade @crosshairsjs/cli`] };
  if (from === ARTIFACT_SCHEMA_VERSION) {
    if (a.envelope && !a.envelope.instance) { a.envelope = legacyEnvelope(a, a.envelope); notes.push('completed a partial envelope (instance metadata synthesized)'); }
    return { artifact: a, from, to: from, kind, notes };
  }
  // schemaVersion 1 -> 2
  const env = legacyEnvelope(a, a.envelope);
  notes.push('schemaVersion 1 (0.2.0): envelope synthesized from content; trail capacity was 150 and previews 120 chars');
  a.schemaVersion = ARTIFACT_SCHEMA_VERSION;
  a.envelope = env;
  a.migratedFrom = { schemaVersion: from, notes: [...notes] };
  if (kind === 'latest') {
    a.trailCapacity = 150;
    a.trailDropped = 0;
    a.trailTruncated = (a.trail?.length ?? 0) >= 150;
    migrateViolations(a.governanceViolationsByResource);
    for (const v of a.redCards ?? []) { v.fingerprint ??= fingerprint({ rule: v.rule, resource: v.resource, writer: v.mfe ?? null, subKey: v.subKey ?? null }); v.policyMode ??= 'report'; if (v.escalationOwner === undefined) v.escalationOwner = v.ownerTeam ?? null; }
    const h = legacyHealth(a, env, notes);
    a.health = { start: h, latest: h };
    a.registries = {};
    a.compliance = (a.remotes ?? []).map((r: any) => ({
      mfe: r.mfe, loaded: true, isolatedFrame: !!r.isolatedFrame, stamp: r.buildIdSource === 'fn-meta' ? 'legacy-stamp' : 'not-loaded-yet',
      pluginVersion: null, stalePlugin: r.buildIdSource === 'fn-meta', manifest: r.ownerTeam ? 'present' : 'missing', manifestKind: r.manifestKind ?? null,
      buildId: r.buildId ?? null, ownerTeam: r.ownerTeam ?? null, loadErrors: 0,
    }));
    a.detected = [];
    a.flushes = { count: 0, byReason: {}, lastExportedSeq: a.seq ?? 0 };
  } else {
    a.fingerprint = incidentFingerprint(a);
  }
  return { artifact: a, from, to: ARTIFACT_SCHEMA_VERSION, kind, notes };
}
