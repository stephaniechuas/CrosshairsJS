import type { Snapshot, Incident } from './types.js';
import { MAX_PREVIEW, isSensitiveKey } from './redact.js';
import { TRAIL_CAPACITY } from './collector.js';
import { ARTIFACT_SCHEMA_VERSION } from './version.js';

export interface InvariantOptions {
  /** Raw secret values planted by a test; none may appear anywhere in the artifacts. */
  secrets?: string[];
  maxEventDepth?: number;
  /** Set when the test intentionally triggers violations of a given rule (they must then be recorded). */
  incident?: Incident | null;
  /**
   * Health conditions that fail the invariants unless tolerated: droppedEvents > 0, a budget exceeded,
   * or the session marked degraded. A test that provokes one on purpose says so here.
   */
  tolerate?: { droppedEvents?: boolean; budgetExceeded?: boolean; degraded?: boolean };
}

export interface InvariantResult { ok: boolean; failures: string[] }

/**
 * Trace-invariant validator run in Playwright's test.afterEach against window.__CROSSHAIRS__.snapshot().
 * These are collector-consistency invariants: an app may misbehave (that is what cards are for), but the
 * collector's record of it must be complete, ordered, bounded, redacted and within its overhead budget.
 */
export function checkCrosshairsInvariants(s: Snapshot, opts: InvariantOptions = {}): InvariantResult {
  const f: string[] = [];
  if (s.schemaVersion !== ARTIFACT_SCHEMA_VERSION) f.push(`schemaVersion must be ${ARTIFACT_SCHEMA_VERSION}, got ${s.schemaVersion}`);
  // Identity envelope.
  const env = s.envelope;
  if (!env || typeof env.sessionId !== 'string' || typeof env.journeyId !== 'string' || typeof env.instance?.instanceId !== 'string') f.push('identity envelope missing or incomplete');
  else if (env.seq !== s.seq) f.push(`envelope.seq ${env.seq} != snapshot seq ${s.seq}`);
  if (opts.incident && opts.incident.envelope?.sessionId !== env?.sessionId) f.push('incident envelope sessionId differs from the snapshot');
  if (s.trailTruncated !== (s.trailDropped > 0)) f.push('trailTruncated disagrees with trailDropped');
  if (s.trail.length > TRAIL_CAPACITY) f.push(`trail exceeds ${TRAIL_CAPACITY} entries (${s.trail.length})`);

  // Monotonic sequence ids.
  for (let i = 1; i < s.trail.length; i++) {
    if (!(s.trail[i].seq > s.trail[i - 1].seq)) f.push(`sequence not strictly increasing at index ${i} (${s.trail[i - 1].seq} -> ${s.trail[i].seq})`);
  }
  if (s.trail.length && s.trail[s.trail.length - 1].seq > s.seq) f.push('trail seq ahead of collector seq');

  // Bounded previews.
  for (const e of s.trail) for (const k of ['before', 'after', 'ret'] as const) {
    const v = e[k];
    if (typeof v === 'string' && v.length > MAX_PREVIEW) f.push(`seq ${e.seq} ${k} preview exceeds ${MAX_PREVIEW} chars`);
  }

  const viol = (seq: number, rule: string) => Object.values(s.governanceViolationsByResource).some((l) => l.some((v) => v.seq === seq && v.rule === rule));
  // Mount-epoch validity: every attributed mutation is either in its MFE's epoch at the time, or carries a zombie card.
  for (const e of s.trail) {
    if (!['storage', 'win', 'cache'].includes(e.kind) || e.op === 'read') continue;
    if (e.zombie && !viol(e.seq, 'zombie-write')) f.push(`seq ${e.seq} zombie write without a zombie-write card`);
    if (e.mfe && e.epoch != null && s.mfes[e.mfe] && e.epoch > (s.mfes[e.mfe].lastEpoch ?? 0)) f.push(`seq ${e.seq} references future epoch ${e.epoch}`);
  }

  // Single-writer ownership: consecutive writes to the same sub-key by different MFEs must be carded.
  const lastBy = new Map<string, { mfe: string; seq: number }>();
  for (const e of s.trail) {
    if (!['storage', 'win', 'cache'].includes(e.kind) || e.op !== 'write' || !e.mfe || !e.resource) continue;
    const prev = lastBy.get(e.resource);
    if (prev && prev.mfe !== e.mfe) {
      const carded = viol(e.seq, 'cross-mfe-clobber') || viol(e.seq, 'undeclared-write') || viol(prev.seq, 'undeclared-write') || e.subKey === undefined && e.card !== undefined;
      const declaredMulti = false;
      if (!carded && !declaredMulti && !e.card) f.push(`${e.resource}: writer changed ${prev.mfe} -> ${e.mfe} at seq ${e.seq} with no governance card`);
    }
    lastBy.set(e.resource, { mfe: e.mfe, seq: e.seq });
  }

  // Bounded causal depth on CustomEvent dispatches (or flagged).
  const maxDepth = opts.maxEventDepth ?? 5;
  for (const e of s.trail) if (e.kind === 'event' && (e.causalDepth ?? 0) > maxDepth && !viol(e.seq, 'event-depth-exceeded') && !viol(e.seq, 'event-cycle')) f.push(`seq ${e.seq} event depth ${e.causalDepth} unflagged`);

  // Attribution honesty: 'unknown' never carries a component.
  for (const e of s.trail) if (e.attributionConfidence === 'unknown' && e.callingComponent) f.push(`seq ${e.seq} has callingComponent with confidence unknown`);

  // Coverage block.
  const surfaces = ['storage', 'cacheStorage', 'windowGlobals', 'css', 'asyncContext', 'crossOriginFrames'] as const;
  for (const k of surfaces) if (!['active', 'partial', 'unavailable'].includes(s.coverage?.[k] as string)) f.push(`coverage.${k} missing`);
  if (!Array.isArray(s.coverage?.limitations)) f.push('coverage.limitations missing');

  // Every violation is attributable, durable and deduplicable.
  for (const v of Object.values(s.governanceViolationsByResource).flat()) {
    if (!v.fingerprint) f.push(`violation ${v.rule} at seq ${v.seq} has no fingerprint`);
    if (!v.policyMode) f.push(`violation ${v.rule} at seq ${v.seq} has no policy mode`);
  }

  // Collector health (the report must exist; drops, budgets and degradation fail unless tolerated).
  const h = s.health?.latest;
  if (!h || !s.health?.start) f.push('health report missing');
  else {
    if (h.envelope.sessionId !== env?.sessionId) f.push('health report envelope differs from the snapshot');
    if (!opts.tolerate?.droppedEvents && h.droppedEvents.total > 0) f.push(`collector dropped ${h.droppedEvents.total} event(s) (ring ${h.droppedEvents.ringOverflow}, queue ${h.droppedEvents.queueOverflow}, redaction ${h.droppedEvents.redactionFailure})`);
    if (!opts.tolerate?.budgetExceeded && (h.hookLatency.budgetExceeded || h.memory.budgetExceeded)) f.push('health budgetExceeded');
    if (!opts.tolerate?.degraded && h.degraded) f.push(`evidence degraded: ${h.degradedReasons.join('; ')}`);
  }

  // Overhead telemetry budgets.
  const t = s.telemetry;
  if (!opts.tolerate?.budgetExceeded) {
    if (t.hookLatencyMs.p50 > t.budgets.p50Ms) f.push(`hook p50 ${t.hookLatencyMs.p50}ms > budget ${t.budgets.p50Ms}ms`);
    if (t.hookLatencyMs.p95 > t.budgets.p95Ms) f.push(`hook p95 ${t.hookLatencyMs.p95}ms > budget ${t.budgets.p95Ms}ms`);
    if (t.memoryBytes > t.budgets.memoryBytes) f.push(`collector memory ${t.memoryBytes}B > budget ${t.budgets.memoryBytes}B`);
  }

  // Collector containment: errors are recorded, never thrown (presence is allowed; shape is checked).
  for (const ie of s.instrumentationErrors) if (typeof ie.hook !== 'string') f.push('malformed instrumentationErrors entry');

  // Redaction: sensitive resources never expose values; planted secrets never appear anywhere.
  for (const e of s.trail) if (e.resource && isSensitiveKey(e.resource) && ['storage', 'win'].includes(e.kind)) {
    for (const k of ['before', 'after'] as const) if (e[k] !== undefined && e[k] !== '[REDACTED]') f.push(`seq ${e.seq} exposes ${k} of sensitive ${e.resource}`);
  }
  const text = JSON.stringify(s) + (opts.incident ? JSON.stringify(opts.incident) : '');
  for (const sec of opts.secrets ?? []) if (sec && text.includes(sec)) f.push(`raw secret leaked into artifact: ${sec.slice(0, 6)}…`);

  // Red cards never leak and confirmed ones are enforceable.
  for (const r of s.redCards) if (r.rule === 'causal-chain' && r.causalityStatus === 'confirmed' && r.enforceable !== true) f.push('confirmed red card not enforceable');
  return { ok: f.length === 0, failures: f };
}

export function assertCrosshairsInvariants(s: Snapshot, opts: InvariantOptions = {}): void {
  const r = checkCrosshairsInvariants(s, opts);
  if (!r.ok) throw new Error('Crosshairs invariants violated:\n - ' + r.failures.join('\n - '));
}
