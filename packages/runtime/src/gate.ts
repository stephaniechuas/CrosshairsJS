import type { Snapshot, CardTier, Violation } from './types.js';
import { parseIgnore, ignoreState, FLEET_SCOPE } from './ignore.js';

/**
 * CI gate for MFE self-certification (pre-merge) and the SIT suite: fails on Yellow/Red cards (optionally
 * only those written by one MFE) and on degraded collector health, unless explicitly tolerated.
 */
export interface GateOptions {
  /** Only gate cards written by this MFE (its own pipeline shouldn't fail on another team's findings). */
  mfe?: string;
  failOn?: CardTier[];
  /** Known findings accepted for now (fingerprints from `crosshairs report`). */
  allowFingerprints?: string[];
  allowRules?: string[];
  /**
   * The parsed JSON of a crosshairs.ignore.json (the same file `check --mfe` and the dashboard read). An active entry
   * allows its fingerprint until it expires or the card escalates. Its scope must be this gate's `mfe`, or `fleet`
   * when the gate has no `mfe`.
   * An invalid file throws, so a typo never hides findings.
   */
  ignore?: unknown;
  /** Clock for ignore expiry, in ms. Default Date.now(). */
  now?: number;
  /** Health conditions that would otherwise fail the gate. */
  tolerate?: { droppedEvents?: boolean; budgetExceeded?: boolean; degraded?: boolean };
}
export interface GateResult {
  ok: boolean; failures: string[]; findings: Array<Pick<Violation, 'card' | 'rule' | 'resource' | 'mfe' | 'fingerprint'>>;
  /** Findings an active ignore entry allowed: never silently missing. Empty without `ignore`. */
  ignored: Array<{ fingerprint: string; card: string; resource: string; reason: string | null; expires: string | null }>;
}

export function crosshairsGate(s: Snapshot, o: GateOptions = {}): GateResult {
  const failOn = new Set(o.failOn ?? ['yellow', 'red']);
  const allowFp = new Set(o.allowFingerprints ?? []);
  const allowRule = new Set(o.allowRules ?? []);
  const ign = o.ignore === undefined ? null : parseIgnore(o.ignore);
  // An MFE's gate reads that MFE's file; a gate over every MFE reads only the platform's "fleet" file.
  const want = o.mfe ?? FLEET_SCOPE;
  if (ign && ign.scope !== want) throw new Error(`crosshairsGate: the ignore file is for ${ign.scope}, not ${o.mfe ?? 'the whole fleet (scope "fleet")'}`);
  const ignored = new Map((ign?.entries ?? []).map((e) => [e.fingerprint, e]));
  const now = o.now ?? Date.now();
  const seen = new Set<string>();
  const findings: GateResult['findings'] = [];
  const allowed: GateResult['ignored'] = [];
  for (const v of Object.values(s.governanceViolationsByResource ?? {}).flat()) {
    if (!failOn.has(v.card) || (o.mfe && v.mfe !== o.mfe)) continue;
    if (v.rule === 'causal-chain' && v.enforceable === false) continue; // correlated Red records are not tickets
    if ((v.fingerprint && allowFp.has(v.fingerprint)) || allowRule.has(v.rule)) continue;
    const ie = v.fingerprint ? ignored.get(v.fingerprint) : undefined;
    if (ie && ignoreState(ie, v.card, now) === 'active') { if (!allowed.some((a) => a.fingerprint === ie.fingerprint)) allowed.push({ fingerprint: ie.fingerprint, card: v.card, resource: v.resource, reason: ie.reason ?? null, expires: ie.expires ?? null }); continue; }
    const k = v.fingerprint ?? `${v.rule}|${v.resource}|${v.mfe}`;
    if (seen.has(k)) continue;
    seen.add(k);
    findings.push({ card: v.card, rule: v.rule, resource: v.resource, mfe: v.mfe, fingerprint: v.fingerprint });
  }
  const failures = findings.map((f) => `${f.card.toUpperCase()} ${f.rule} on ${f.resource} by ${f.mfe ?? 'unattributed'} (${f.fingerprint ?? 'no fingerprint'})`);
  const h = s.health?.latest;
  if (h) {
    if (!o.tolerate?.droppedEvents && h.droppedEvents.total > 0) failures.push(`collector dropped ${h.droppedEvents.total} event(s)`);
    if (!o.tolerate?.budgetExceeded && (h.hookLatency.budgetExceeded || h.memory.budgetExceeded)) failures.push('collector budget exceeded');
    if (!o.tolerate?.degraded && h.degraded) failures.push(`evidence degraded: ${h.degradedReasons.join('; ')}`);
  } else failures.push('snapshot has no health report (schemaVersion 1 artifact?)');
  return { ok: failures.length === 0, failures, findings, ignored: allowed };
}
