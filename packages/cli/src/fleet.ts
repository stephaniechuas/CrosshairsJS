import { matchResource, manifestRequests, validateManifest, CLI_SCHEMA_VERSION, type Snapshot, type Incident, type Violation, type TrailEvent, type CrosshairsManifest, type Envelope, type HealthReport } from '@crosshairsjs/runtime';
import { scopeOf, type Store, type Scope, type LoadedSnapshot } from './store.js';
import { describeResource } from './explain.js';
import { declaredGlobals } from './permissions.js';

/**
 * Fleet / aggregate queries. Every function is a pure projection of the versioned artifacts in a Store, so the
 * dashboard (which renders these same results) is reproducible offline from this JSON.
 */

const V = CLI_SCHEMA_VERSION;
const allViolations = (s: Snapshot): Violation[] => {
  const out = Object.values(s.governanceViolationsByResource ?? {}).flat();
  // redCards keep causal-chain records that may have fallen out of the per-resource sticky list.
  for (const r of s.redCards ?? []) if (!out.some((v) => v.seq === r.seq && v.rule === r.rule)) out.push(r);
  return out;
};
const ref = (l: LoadedSnapshot, seq?: number) => ({ file: l.file, sessionId: l.snap.envelope.sessionId, instanceId: l.snap.envelope.instance.instanceId, journeyId: l.snap.envelope.journeyId, ...(seq != null ? { seq } : {}) });

// ------------------------------------------------------------------ report (violation digest)

export interface ReportRow {
  fingerprint: string;
  rule: string;
  card: string;
  resource: string;
  subKey: string | null;
  mfe: string | null;
  ownerTeam: string | null;
  escalationOwner: string | null;
  policyMode: string;
  /**
   * Observed facts only. Whether a finding is fixed is decided by people in the team's tracker (Jira), never by the
   * CLI: a missing finding in a new build is not proof of a fix. These say whether it appears in the newest session
   * that loaded its writer, and which writer build it was last seen on versus that newest build.
   */
  seenInLatestSession: boolean;
  lastSeenBuildId: string | null;
  latestBuildId: string | null;
  firstSeen: { sessionId: string; startedAt: string; seq: number };
  lastSeen: { sessionId: string; startedAt: string; seq: number };
  sessions: number;
  occurrences: number;
  incidents: string[];
  confirmedIncidents: number;
  fixLocation: { file: string | null; line: number | null; symbol: string | null; confidence: string };
  previousWriter: string | null;
  /**
   * A window global the MFE asked for and the host hasn't decided yet, as of the newest session it was seen in.
   * The leaderboard counts it under pending approval, not as a finding. A rejected request stays a finding.
   */
  pendingApproval: boolean;
  evidence: Array<ReturnType<typeof ref>>;
}
export interface ReportResult { cliSchemaVersion: typeof V; kind: 'report'; scope: Scope; filters: Record<string, unknown>; byTeam: Array<{ team: string; mfes: string[]; findings: number; red: number; yellow: number; info: number; pendingApproval: number }>; rows: ReportRow[]; omittedByMode: number }

/**
 * An undeclared read or write of a window global that the MFE's manifest requests and the host hasn't decided: the
 * runtime marks it approvalState pending-review (or approved-partial with an Info card, when the host approved only
 * the read and the write is still requested). Any other rule on the same global is a real finding.
 */
export const isPendingApproval = (v: Pick<Violation, 'resource' | 'rule' | 'card' | 'approvalState'>): boolean =>
  typeof v.resource === 'string' && v.resource.startsWith('win::') && (v.rule === 'undeclared-read' || v.rule === 'undeclared-write')
  && (v.approvalState === 'pending-review' || (v.approvalState === 'approved-partial' && v.rule === 'undeclared-write' && v.card === 'info'));

export function report(store: Store, o: { all?: boolean; writer?: string; team?: string; rule?: string } = {}): ReportResult {
  const rows = new Map<string, ReportRow>();
  let omittedByMode = 0;
  // The newest session in which each MFE appears, and the writer's build in each session (observed facts only).
  const lastSessionOf = new Map<string, number>();
  const buildIn = new Map<string, string | null>(); // `${i}|${mfe}` -> buildId
  // An MFE appears in a session when it ran (mfes) or was loaded (compliance rows), even with no stamps.
  store.sessions.forEach((l, i) => {
    for (const [m, info] of Object.entries(l.snap.mfes ?? {})) { lastSessionOf.set(m, i); buildIn.set(`${i}|${m}`, (info as any)?.buildId ?? null); }
    for (const c of (l.snap.compliance ?? []).filter((c) => c.loaded)) { lastSessionOf.set(c.mfe, i); if (!buildIn.get(`${i}|${c.mfe}`)) buildIn.set(`${i}|${c.mfe}`, (c as any).buildId ?? null); }
  });
  const seenIn = new Map<string, Set<number>>();
  store.sessions.forEach((l, i) => {
    for (const v of allViolations(l.snap)) {
      if (!v.fingerprint) continue;
      if (v.rule === 'causal-chain' && v.enforceable === false && !o.all) continue; // correlated Red records are not tickets
      if (v.policyMode === 'observe' && !o.all) { omittedByMode++; continue; }
      // A causal-chain record sits on the victim's error; the row belongs to the writer that caused it.
      const writer = v.rule === 'causal-chain' && v.previousWriter ? v.previousWriter : v.mfe;
      const writerTeam = writer === v.mfe ? v.ownerTeam : (l.snap.mfes?.[writer ?? '']?.ownerTeam ?? v.escalationOwner ?? null);
      if (o.writer && writer !== o.writer) continue;
      if (o.team && writerTeam !== o.team && v.escalationOwner !== o.team) continue;
      if (o.rule && v.rule !== o.rule) continue;
      const at = { sessionId: l.snap.envelope.sessionId, startedAt: l.snap.envelope.instance.startedAt, seq: v.seq };
      let r = rows.get(v.fingerprint);
      if (!r) {
        r = {
          fingerprint: v.fingerprint, rule: v.rule, card: v.card, resource: v.resource, subKey: v.subKey ?? null, mfe: writer, ownerTeam: writerTeam,
          escalationOwner: v.escalationOwner ?? writerTeam, policyMode: v.policyMode ?? 'report', seenInLatestSession: true, lastSeenBuildId: null, latestBuildId: null, firstSeen: at, lastSeen: at,
          sessions: 0, occurrences: 0, incidents: [], confirmedIncidents: 0,
          fixLocation: writer === v.mfe ? { file: v.offendingFile ?? null, line: v.offendingLine ?? null, symbol: v.offendingSymbol, confidence: v.attributionConfidence } : { file: null, line: null, symbol: null, confidence: 'unknown' },
          previousWriter: v.previousWriter ?? null, pendingApproval: false, evidence: [],
        };
        rows.set(v.fingerprint, r);
      }
      r.occurrences++;
      r.lastSeen = at;
      // Sessions come oldest first, so the newest session's approval state wins (a later grant or denial).
      r.pendingApproval = isPendingApproval(v);
      (r as any)._lastIdx = i;
      if (!r.fixLocation.file && v.offendingFile && writer === v.mfe) r.fixLocation = { file: v.offendingFile, line: v.offendingLine ?? null, symbol: v.offendingSymbol, confidence: v.attributionConfidence };
      const set = seenIn.get(v.fingerprint) ?? new Set<number>();
      if (!set.has(i)) { set.add(i); r.sessions++; if (r.evidence.length < 5) r.evidence.push(ref(l, v.seq)); }
      seenIn.set(v.fingerprint, set);
    }
  });
  for (const r of rows.values()) {
    const set = seenIn.get(r.fingerprint)!;
    const newest = r.mfe != null ? lastSessionOf.get(r.mfe) : store.sessions.length - 1;
    const inNewest = newest != null && set.has(newest);
    const lastIdx: number = (r as any)._lastIdx; delete (r as any)._lastIdx;
    r.seenInLatestSession = inNewest;
    r.lastSeenBuildId = r.mfe != null ? buildIn.get(`${lastIdx}|${r.mfe}`) ?? null : null;
    r.latestBuildId = r.mfe != null && newest != null ? buildIn.get(`${newest}|${r.mfe}`) ?? null : null;
    for (const { inc } of store.incidents) {
      const c = inc.causalRecord;
      if (!c || c.resource !== r.resource || c.writer.mfe !== r.mfe || (r.rule !== 'causal-chain' && c.writer.rule !== r.rule)) continue;
      if (!r.incidents.includes(inc.incidentId)) { r.incidents.push(inc.incidentId); if (inc.causalityStatus === 'confirmed') r.confirmedIncidents++; }
      // The fix for a causal chain is at the writer, not where the victim crashed.
      if (r.rule === 'causal-chain' && c.writer.offendingFile && (r.fixLocation.file !== c.writer.offendingFile)) {
        r.fixLocation = { file: c.writer.offendingFile, line: c.writer.offendingLine ?? null, symbol: c.writer.offendingSymbol, confidence: c.writer.attributionConfidence ?? 'exact' };
      }
    }
    r.incidents.sort();
  }
  const rank: Record<string, number> = { red: 0, yellow: 1, info: 2 };
  const list = [...rows.values()].sort((a, b) => rank[a.card] - rank[b.card] || b.confirmedIncidents - a.confirmedIncidents || b.occurrences - a.occurrences || a.fingerprint.localeCompare(b.fingerprint));
  const teams = new Map<string, ReportResult['byTeam'][number]>();
  for (const r of list) {
    const t = r.escalationOwner ?? r.ownerTeam ?? '(unattributed)';
    const e = teams.get(t) ?? { team: t, mfes: [], findings: 0, red: 0, yellow: 0, info: 0, pendingApproval: 0 };
    if (r.pendingApproval) e.pendingApproval++;
    else { e.findings++; (e as any)[r.card]++; }
    if (r.mfe && !e.mfes.includes(r.mfe)) e.mfes.push(r.mfe);
    teams.set(t, e);
  }
  const byTeam = [...teams.values()].sort((a, b) => b.red - a.red || b.yellow - a.yellow || b.findings - a.findings || b.pendingApproval - a.pendingApproval || a.team.localeCompare(b.team));
  for (const t of byTeam) t.mfes.sort();
  return { cliSchemaVersion: V, kind: 'report', scope: scopeOf(store), filters: { all: !!o.all, writer: o.writer ?? null, team: o.team ?? null, rule: o.rule ?? null }, byTeam, rows: list, omittedByMode };
}

// ------------------------------------------------------------------ compliance (adoption board)

export interface ComplianceResultRow {
  mfe: string; ownerTeam: string | null; sessionsSeen: number; stamp: string; pluginVersions: string[]; stalePlugin: boolean; manifest: string; manifestKind: string | null;
  buildIds: string[]; loadErrors: number; coverageTier: 'full' | 'partial' | 'unobserved'; findings: string[]; actionable: boolean;
}
export interface ComplianceResult {
  cliSchemaVersion: typeof V; kind: 'compliance'; scope: Scope;
  summary: { remotes: number; reporting: number; unstamped: number; stale: number; missingManifest: number; degradedSessions: number; text: string };
  remotes: ComplianceResultRow[];
  surfaces: Array<{ surface: string; level: string; sessions: number }>;
  seams: Array<{ seam: string; state: string; sessions: number }>;
  health: { attributionUnknownPct: number | null; droppedEvents: number; sinkFailures: number };
}

export function compliance(store: Store): ComplianceResult {
  const by = new Map<string, ComplianceResultRow>();
  const surfaceCount = new Map<string, number>(); const seamCount = new Map<string, number>();
  let unknown = 0; let total = 0; let dropped = 0; let sinkFail = 0;
  for (const l of store.sessions) {
    const s = l.snap;
    for (const c of s.compliance ?? []) {
      if (c.isolatedFrame) continue;
      const r = by.get(c.mfe) ?? { mfe: c.mfe, ownerTeam: c.ownerTeam, sessionsSeen: 0, stamp: c.stamp, pluginVersions: [], stalePlugin: false, manifest: c.manifest, manifestKind: c.manifestKind, buildIds: [], loadErrors: 0, coverageTier: 'unobserved', findings: [], actionable: false };
      r.sessionsSeen++;
      // The worst stamp status seen wins: one unstamped load is a finding even if other sessions were fine.
      const order = ['unstamped', 'unsupported-stamp', 'legacy-stamp', 'stamped', 'not-loaded-yet'];
      if (order.indexOf(c.stamp) < order.indexOf(r.stamp)) r.stamp = c.stamp;
      if (c.pluginVersion && !r.pluginVersions.includes(c.pluginVersion)) r.pluginVersions.push(c.pluginVersion);
      if (c.stalePlugin) r.stalePlugin = true;
      if (c.manifest === 'missing') r.manifest = 'missing';
      if (c.buildId && !r.buildIds.includes(c.buildId)) r.buildIds.push(c.buildId);
      r.loadErrors += c.loadErrors;
      r.ownerTeam ??= c.ownerTeam;
      by.set(c.mfe, r);
    }
    for (const k of ['storage', 'cacheStorage', 'windowGlobals', 'css', 'asyncContext', 'crossOriginFrames'] as const) {
      const lv = s.coverage?.[k];
      if (lv && lv !== 'active') surfaceCount.set(`${k}|${lv}`, (surfaceCount.get(`${k}|${lv}`) ?? 0) + 1);
    }
    for (const [seam, st] of Object.entries(s.health?.latest?.hookCoverage ?? {})) if (st !== 'installed' && st !== 'zone-chained' && st !== 'rechained') seamCount.set(`${seam}|${st}`, (seamCount.get(`${seam}|${st}`) ?? 0) + 1);
    const h = s.health?.latest;
    if (h) { unknown += h.attributionUnknown.count; total += h.attributionUnknown.total; dropped += h.droppedEvents.total; sinkFail += h.sinkFailures.reduce((n, x) => n + x.undelivered, 0); }
  }
  const remotes = [...by.values()].sort((a, b) => a.mfe.localeCompare(b.mfe));
  for (const r of remotes) {
    r.pluginVersions.sort(); r.buildIds.sort();
    if (r.stamp === 'unstamped') r.findings.push('loaded without build-plugin stamps (build-plugin mandate)');
    if (r.stamp === 'unsupported-stamp') r.findings.push('stamp format newer than this runtime accepts');
    if (r.stalePlugin) r.findings.push(`stale build plugin (${r.pluginVersions.join(', ') || 'pre-0.5.0'})`);
    if (r.manifest === 'missing') r.findings.push('no crosshairs.manifest.json registered');
    if (r.loadErrors) r.findings.push(`${r.loadErrors} remote load error(s)`);
    r.coverageTier = r.stamp === 'stamped' && r.manifest === 'present' ? 'full' : r.stamp === 'stamped' || r.stamp === 'legacy-stamp' ? 'partial' : 'unobserved';
    r.actionable = r.findings.length > 0;
  }
  const reporting = remotes.filter((r) => r.stamp === 'stamped' || r.stamp === 'legacy-stamp').length;
  const sc = scopeOf(store);
  return {
    cliSchemaVersion: V, kind: 'compliance', scope: sc,
    summary: {
      remotes: remotes.length, reporting, unstamped: remotes.filter((r) => r.stamp === 'unstamped').length, stale: remotes.filter((r) => r.stalePlugin).length,
      missingManifest: remotes.filter((r) => r.manifest === 'missing').length, degradedSessions: sc.degradedSessions,
      text: `${reporting} of ${remotes.length} remotes reporting stamped evidence${sc.degradedSessions ? `; ${sc.degradedSessions} of ${sc.sessions.length} sessions degraded` : ''}${sc.currentSessionOnly ? '; current session only (no persisted history)' : ''}`,
    },
    remotes,
    surfaces: [...surfaceCount.entries()].map(([k, n]) => { const [surface, level] = k.split('|'); return { surface, level, sessions: n }; }).sort((a, b) => a.surface.localeCompare(b.surface)),
    seams: [...seamCount.entries()].map(([k, n]) => { const [seam, state] = k.split('|'); return { seam, state, sessions: n }; }).sort((a, b) => a.seam.localeCompare(b.seam)),
    health: { attributionUnknownPct: total ? Math.round((unknown / total) * 1000) / 10 : null, droppedEvents: dropped, sinkFailures: sinkFail },
  };
}

// ------------------------------------------------------------------ coverage (why attribution failed)

const CAUSE_TEXT: Record<string, [string, string]> = {
  'untagged-mfe': ['Code from a remote without build-plugin stamps made the call.', 'Compliance ticket: the remote must adopt @crosshairsjs/build-plugin.'],
  'async-boundary': ['The call ran after a native async/await continuation, where the scheduling context is lost.', 'Coverage lead: wrap the continuation in a named function, or read the trail just before the await.'],
  'zone': ['The call ran in a Zone.js task, whose reactions do not inherit Crosshairs context.', 'Coverage lead: use runInMfe() from the Angular adapter around the task.'],
  'third-party-script': ['A script from another origin (vendor, analytics or CDN) made the call. These are observed at seam level only.', 'Manual lead: check the script origins listed under detected integrations.'],
  'unattributed-stylesheet': ['A stylesheet without a data-crosshairs-mfe attribute or a tracked insert defined it.', 'Coverage lead: inject the stylesheet through the MFE build (pluginCrosshairs tags it).'],
  'checkpoint-diff': ['A window global appeared between checkpoints; its write site was not observed.', 'Contract lead: add the global to watchGlobals in the owning manifest.'],
  'bridge-frame': ['The event came from a cross-origin frame over the bridge.', 'Expected: frames report seam data, not function attribution.'],
  'unclassified': ['More unknown events than the classifier budget (300 per session).', 'Raise the budget only for a targeted debugging session.'],
};

export interface CoverageResult {
  cliSchemaVersion: typeof V; kind: 'coverage'; envelope: Envelope; incidentId: string; causalityStatus: string;
  error: { mfe: string | null; symbol: string | null; attributionConfidence: string; cause: string | null };
  causes: Array<{ cause: string; count: number; explanation: string; action: string }>;
  unattributedWrites: Array<{ seq: number; resource: string; op: string; cause: string | null }>;
  unstampedRemotes: string[];
  limitations: string[];
  ticket: 'coverage' | 'compliance' | 'manual-lead' | 'none';
  summary: string;
}

export function coverageFor(inc: Incident, snap: Snapshot | null): CoverageResult {
  const before = inc.trail.filter((e) => e.seq <= inc.frozenAtSeq && e.kind !== 'lifecycle');
  const counts = new Map<string, number>();
  for (const e of before) if (e.attributionConfidence === 'unknown' && e.unknownCause) counts.set(e.unknownCause, (counts.get(e.unknownCause) ?? 0) + 1);
  const errEv = [...inc.trail].reverse().find((e) => e.kind === 'error' && e.seq === inc.frozenAtSeq);
  const unattributedWrites = before.filter((e) => e.attributionConfidence === 'unknown' && ['storage', 'cache', 'win'].includes(e.kind) && e.op !== 'read')
    .slice(-10).map((e) => ({ seq: e.seq, resource: e.resource ?? '', op: e.op, cause: e.unknownCause ?? null }));
  const unstampedRemotes = (snap?.compliance ?? []).filter((c) => c.stamp === 'unstamped').map((c) => c.mfe).sort();
  const causes = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([cause, count]) => ({ cause, count, explanation: CAUSE_TEXT[cause]?.[0] ?? cause, action: CAUSE_TEXT[cause]?.[1] ?? '' }));
  const worked = inc.causalityStatus !== 'unknown' && inc.error.attributionConfidence !== 'unknown';
  const ticket: CoverageResult['ticket'] = worked ? 'none' : unstampedRemotes.length || counts.has('untagged-mfe') ? 'compliance'
    : counts.has('async-boundary') || counts.has('zone') || counts.has('unattributed-stylesheet') ? 'coverage'
    : inc.causalityStatus === 'unknown' ? 'manual-lead' : 'none';
  const summary = worked
    ? `Attribution worked for ${inc.incidentId} (${inc.error.attributionConfidence}); nothing to fix in coverage.`
    : causes.length ? `${inc.incidentId}: ${causes[0].count} unattributed event(s) before the error, mostly "${causes[0].cause}". ${causes[0].action}`
    : unattributedWrites.length ? `${inc.incidentId}: unattributed writes before the error, cause not classified.`
    : `${inc.incidentId}: no flagged write precedes the error and nothing in the trail is unattributed; the cause is probably outside the observed surfaces.`;
  return {
    cliSchemaVersion: V, kind: 'coverage', envelope: inc.envelope, incidentId: inc.incidentId, causalityStatus: inc.causalityStatus,
    error: { mfe: inc.error.mfe, symbol: inc.error.offendingSymbol, attributionConfidence: inc.error.attributionConfidence, cause: errEv?.unknownCause ?? null },
    causes, unattributedWrites, unstampedRemotes, limitations: inc.coverage.limitations, ticket, summary,
  };
}

// ------------------------------------------------------------------ journey, incidents

export interface JourneyResult { cliSchemaVersion: typeof V; kind: 'journey'; journeyId: string; sessions: Scope['sessions']; incidents: Array<{ incidentId: string; sessionId: string; causalityStatus: string; error: string; fingerprint: string; file: string }>; findings: Array<{ fingerprint: string; rule: string; card: string; resource: string; mfe: string | null; sessions: number }>; events: number }

export function journey(store: Store, journeyId: string): JourneyResult {
  const sessions = store.sessions.filter((l) => l.snap.envelope.journeyId === journeyId);
  const sub: Store = { ...store, sessions, incidents: store.incidents.filter((i) => i.inc.envelope.journeyId === journeyId) };
  const rep = report(sub, { all: true });
  return {
    cliSchemaVersion: V, kind: 'journey', journeyId, sessions: scopeOf(sub).sessions,
    incidents: sub.incidents.map(({ inc, file }) => ({ incidentId: inc.incidentId, sessionId: inc.envelope.sessionId, causalityStatus: inc.causalityStatus, error: `${inc.error.name}: ${inc.error.message}`, fingerprint: inc.fingerprint, file })),
    findings: rep.rows.map((r) => ({ fingerprint: r.fingerprint, rule: r.rule, card: r.card, resource: r.resource, mfe: r.mfe, sessions: r.sessions })),
    events: sessions.reduce((n, l) => n + l.snap.trail.length, 0),
  };
}

// ------------------------------------------------------------------ scenario (one test scenario across runs)

export interface ScenarioRow {
  fingerprint: string; rule: string; card: string; resource: string; mfe: string | null;
  /** Runs this finding appeared in, out of `runs.length`. */
  runs: number;
  /** Runs where it appeared on the run's first attempt. */
  firstAttemptRuns: number;
  /** Runs where it appeared only on a retry: a timing finding is likely here, a real one in firstAttemptRuns. */
  retryOnlyRuns: number;
  /** The writer's builds it appeared on, and whether that includes the newest build seen for the writer in this scenario. */
  builds: string[];
  seenOnLatestBuild: boolean;
}
export interface ScenarioResult {
  cliSchemaVersion: typeof V; kind: 'scenario'; scenarioId: string; runId: string | null;
  runs: Array<{ runId: string; sessions: number; attempts: number[] }>;
  sessions: number;
  /** Sessions in the store with no scenarioId (not run by the fixture): left out. */
  untaggedSessions: number;
  rows: ScenarioRow[];
  /** When nothing matched: the closest scenario ids in the store. */
  nearest: string[];
}

const corrOf = (l: LoadedSnapshot) => l.snap.envelope.correlation ?? {};

/** Edit distance, capped for speed on long ids. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[b.length];
}

/**
 * One scenario across runs. A run is a runId (sessions with none count as a run each); its first attempt is its lowest
 * `attempt`. For each fingerprint: in how many runs it appeared, and whether on the first attempt or only on a retry.
 */
export function scenario(store: Store, scenarioId: string, o: { run?: string; all?: boolean } = {}): ScenarioResult {
  const tagged = store.sessions.filter((l) => typeof corrOf(l).scenarioId === 'string');
  const mine = tagged.filter((l) => corrOf(l).scenarioId === scenarioId && (!o.run || corrOf(l).runId === o.run));
  const runKey = (l: LoadedSnapshot) => corrOf(l).runId ?? `session:${l.snap.envelope.sessionId}`;
  const attemptOf = (l: LoadedSnapshot) => { const n = Number(corrOf(l).attempt); return Number.isInteger(n) && n >= 0 ? n : 0; };
  // The store keeps one file per page load, so a reload is one session in two files: count session ids.
  const runs = new Map<string, { sessions: Set<string>; attempts: Set<number> }>();
  for (const l of mine) { const r = runs.get(runKey(l)) ?? { sessions: new Set<string>(), attempts: new Set<number>() }; r.sessions.add(l.snap.envelope.sessionId); r.attempts.add(attemptOf(l)); runs.set(runKey(l), r); }
  const firstAttempt = new Map([...runs].map(([k, r]) => [k, Math.min(...r.attempts)]));
  // The newest build per writer, by session start (store.sessions is already in start order).
  const latestBuild = new Map<string, string | null>();
  for (const l of mine) for (const [m, info] of Object.entries(l.snap.mfes ?? {})) { const b = (info as any)?.buildId; if (b) latestBuild.set(m, b); }
  const rows = new Map<string, ScenarioRow & { first: Set<string>; any: Set<string> }>();
  for (const l of mine) {
    const run = runKey(l); const first = attemptOf(l) === firstAttempt.get(run);
    for (const v of allViolations(l.snap)) {
      if (!v.fingerprint) continue;
      if (v.rule === 'causal-chain' && v.enforceable === false && !o.all) continue;
      if (v.policyMode === 'observe' && !o.all) continue;
      const writer = v.rule === 'causal-chain' && v.previousWriter ? v.previousWriter : v.mfe;
      let r = rows.get(v.fingerprint);
      if (!r) { r = { fingerprint: v.fingerprint, rule: v.rule, card: v.card, resource: v.resource, mfe: writer, runs: 0, firstAttemptRuns: 0, retryOnlyRuns: 0, builds: [], seenOnLatestBuild: false, first: new Set(), any: new Set() }; rows.set(v.fingerprint, r); }
      r.any.add(run); if (first) r.first.add(run);
      const b = writer ? ((l.snap.mfes?.[writer] as any)?.buildId ?? null) : null;
      if (b && !r.builds.includes(b)) r.builds.push(b);
    }
  }
  const rank: Record<string, number> = { red: 0, yellow: 1, info: 2 };
  const list: ScenarioRow[] = [...rows.values()].map(({ first, any, ...r }) => {
    const latest = r.mfe ? latestBuild.get(r.mfe) ?? null : null;
    return { ...r, runs: any.size, firstAttemptRuns: first.size, retryOnlyRuns: any.size - first.size, builds: r.builds.sort(), seenOnLatestBuild: latest == null || r.builds.length === 0 || r.builds.includes(latest) };
  }).sort((a, b) => b.firstAttemptRuns - a.firstAttemptRuns || b.runs - a.runs || rank[a.card] - rank[b.card] || a.fingerprint.localeCompare(b.fingerprint));
  let nearest: string[] = [];
  if (!mine.length) {
    const ids = [...new Set(tagged.map((l) => corrOf(l).scenarioId as string))];
    const q = scenarioId.toLowerCase();
    nearest = ids.map((id) => ({ id, d: id.toLowerCase().includes(q) || q.includes(id.toLowerCase()) ? 0 : distance(q, id.toLowerCase()) }))
      .filter((x) => x.d <= Math.max(3, Math.floor(scenarioId.length / 3))).sort((a, b) => a.d - b.d || a.id.localeCompare(b.id)).slice(0, 3).map((x) => x.id);
  }
  return {
    cliSchemaVersion: V, kind: 'scenario', scenarioId, runId: o.run ?? null,
    runs: [...runs].map(([runId, r]) => ({ runId, sessions: r.sessions.size, attempts: [...r.attempts].sort((a, b) => a - b) })),
    sessions: new Set(mine.map((l) => l.snap.envelope.sessionId)).size, untaggedSessions: new Set(store.sessions.filter((l) => !tagged.includes(l)).map((l) => l.snap.envelope.sessionId)).size, rows: list, nearest,
  };
}

export interface IncidentsResult { cliSchemaVersion: typeof V; kind: 'incidents'; filters: Record<string, string | null>; incidents: Array<{ incidentId: string; sessionId: string; journeyId: string; causalityStatus: string; writer: string | null; victim: string | null; error: string; fingerprint: string; file: string }> }

/** Victim blame-proofing and reverse queries: incidents filtered by writer (the MFE whose write is blamed) or victim. */
export function incidents(store: Store, f: { writer?: string; victim?: string; status?: string; journey?: string } = {}): IncidentsResult {
  const list = store.incidents.map(({ inc, file }) => ({
    incidentId: inc.incidentId, sessionId: inc.envelope.sessionId, journeyId: inc.envelope.journeyId, causalityStatus: inc.causalityStatus,
    writer: inc.causalRecord?.writer.mfe ?? null, victim: inc.causalRecord?.victim.mfe ?? inc.error.mfe, error: `${inc.error.name}: ${inc.error.message}`, fingerprint: inc.fingerprint, file,
  })).filter((r) => (!f.writer || r.writer === f.writer) && (!f.victim || r.victim === f.victim) && (!f.status || r.causalityStatus === f.status) && (!f.journey || r.journeyId === f.journey));
  return { cliSchemaVersion: V, kind: 'incidents', filters: { writer: f.writer ?? null, victim: f.victim ?? null, status: f.status ?? null, journey: f.journey ?? null }, incidents: list };
}

// ------------------------------------------------------------------ diff

const writersOf = (s: Snapshot): Map<string, Set<string>> => {
  const m = new Map<string, Set<string>>();
  const add = (res: string, mfe: string | null) => { if (!mfe) return; const x = m.get(res) ?? new Set<string>(); x.add(mfe); m.set(res, x); };
  for (const [res, ws] of Object.entries(s.lastWriterByResource ?? {})) for (const w of ws) add(res, w.mfe);
  for (const e of s.trail) if (e.resource && ['storage', 'cache', 'win', 'css'].includes(e.kind) && e.op !== 'read') add(e.resource, e.mfe);
  return m;
};

export interface DiffResult {
  cliSchemaVersion: typeof V; kind: 'diff'; a: Envelope; b: Envelope;
  newWriters: Array<{ resource: string; mfes: string[] }>;
  newViolations: Array<{ fingerprint: string; rule: string; card: string; resource: string; mfe: string | null }>;
  /** In a, not seen in b. A fact about these two snapshots only: not a fix (status is set by people in the tracker). */
  notSeenInB: Array<{ fingerprint: string; rule: string; card: string; resource: string; mfe: string | null }>;
  newRemotes: string[]; removedRemotes: string[];
  buildChanges: Array<{ mfe: string; from: string | null; to: string | null }>;
  health: { aDegraded: boolean; bDegraded: boolean; aUnknownPct: number | null; bUnknownPct: number | null };
  changed: boolean;
}

/** Deterministic snapshot diff, e.g. before and after a fix (post-fix verification). */
export function diff(a: Snapshot, b: Snapshot): DiffResult {
  const wa = writersOf(a); const wb = writersOf(b);
  const newWriters: DiffResult['newWriters'] = [];
  for (const [res, set] of [...wb.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    const added = [...set].filter((m) => !wa.get(res)?.has(m)).sort();
    if (added.length) newWriters.push({ resource: res, mfes: added });
  }
  const fp = (s: Snapshot) => { const m = new Map<string, Violation>(); for (const v of allViolations(s)) if (v.fingerprint && !m.has(v.fingerprint)) m.set(v.fingerprint, v); return m; };
  const fa = fp(a); const fb = fp(b);
  const row = (v: Violation) => ({ fingerprint: v.fingerprint!, rule: v.rule, card: v.card, resource: v.resource, mfe: v.rule === 'causal-chain' && v.previousWriter ? v.previousWriter : v.mfe });
  const newViolations = [...fb.values()].filter((v) => !fa.has(v.fingerprint!)).map(row).sort((x, y) => x.fingerprint.localeCompare(y.fingerprint));
  const notSeenInB = [...fa.values()].filter((v) => !fb.has(v.fingerprint!)).map(row).sort((x, y) => x.fingerprint.localeCompare(y.fingerprint));
  const ra = new Set((a.remotes ?? []).map((r) => r.mfe)); const rb = new Set((b.remotes ?? []).map((r) => r.mfe));
  const buildChanges: DiffResult['buildChanges'] = [];
  for (const m of [...new Set([...Object.keys(a.mfes ?? {}), ...Object.keys(b.mfes ?? {})])].sort()) {
    const x = a.mfes?.[m]?.buildId ?? null; const y = b.mfes?.[m]?.buildId ?? null;
    if (x && y && x !== y) buildChanges.push({ mfe: m, from: x, to: y });
  }
  const h = (s: Snapshot) => s.health?.latest;
  const res: DiffResult = {
    cliSchemaVersion: V, kind: 'diff', a: a.envelope, b: b.envelope, newWriters, newViolations, notSeenInB,
    newRemotes: [...rb].filter((m) => !ra.has(m)).sort(), removedRemotes: [...ra].filter((m) => !rb.has(m)).sort(), buildChanges,
    health: { aDegraded: !!h(a)?.degraded, bDegraded: !!h(b)?.degraded, aUnknownPct: h(a)?.attributionUnknown.pct ?? null, bUnknownPct: h(b)?.attributionUnknown.pct ?? null },
    changed: false,
  };
  res.changed = !!(newWriters.length || newViolations.length || notSeenInB.length || res.newRemotes.length || res.removedRemotes.length || buildChanges.length);
  return res;
}

// ------------------------------------------------------------------ map, tail, status

export interface MapResult { cliSchemaVersion: typeof V; kind: 'map'; envelope: Envelope; mfes: Array<{ mfe: string; ownerTeam: string | null; buildId: string | null; reads: string[]; writes: string[]; dispatches: string[] }>; contested: Array<{ resource: string; writers: string[] }> }

/** Ownership map of the current snapshot: which MFE reads and writes which resource, and which resources have several writers. */
export function map(s: Snapshot): MapResult {
  const by = new Map<string, { reads: Set<string>; writes: Set<string>; dispatches: Set<string> }>();
  const get = (m: string) => { let x = by.get(m); if (!x) { x = { reads: new Set(), writes: new Set(), dispatches: new Set() }; by.set(m, x); } return x; };
  for (const e of s.trail) {
    if (!e.mfe || !e.resource || e.kind === 'lifecycle' || e.kind === 'error' || e.kind === 'remote') continue;
    if (e.op === 'read') get(e.mfe).reads.add(e.resource); else if (e.op === 'dispatch') get(e.mfe).dispatches.add(e.resource); else get(e.mfe).writes.add(e.resource);
  }
  for (const [res, ws] of Object.entries(s.lastWriterByResource ?? {})) for (const w of ws) if (w.mfe) get(w.mfe).writes.add(res);
  const w = writersOf(s);
  return {
    cliSchemaVersion: V, kind: 'map', envelope: s.envelope,
    mfes: [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([mfe, x]) => ({ mfe, ownerTeam: s.mfes?.[mfe]?.ownerTeam ?? null, buildId: s.mfes?.[mfe]?.buildId ?? null, reads: [...x.reads].sort(), writes: [...x.writes].sort(), dispatches: [...x.dispatches].sort() })),
    contested: [...w.entries()].filter(([, set]) => set.size > 1).map(([resource, set]) => ({ resource, writers: [...set].sort() })).sort((a, b) => b.writers.length - a.writers.length || a.resource.localeCompare(b.resource)),
  };
}

export interface TailResult { cliSchemaVersion: typeof V; kind: 'tail'; envelope: Envelope; capacity: number; held: number; dropped: number; truncated: boolean; lostBeforeExport: number; events: TrailEvent[] }

export function tail(s: Snapshot, n = 20): TailResult {
  const k = Math.max(1, Math.min(s.trailCapacity ?? 200, n));
  return {
    cliSchemaVersion: V, kind: 'tail', envelope: s.envelope, capacity: s.trailCapacity, held: s.trail.length, dropped: s.trailDropped, truncated: s.trailTruncated,
    lostBeforeExport: s.health?.latest?.droppedEvents.ringOverflow ?? 0, events: s.trail.slice(-k),
  };
}

export interface StatusResult { cliSchemaVersion: typeof V; kind: 'status'; envelope: Envelope; file: string; start: HealthReport; latest: HealthReport; registries: Record<string, unknown>; migratedFrom: number | null }

export function status(l: LoadedSnapshot): StatusResult {
  return { cliSchemaVersion: V, kind: 'status', envelope: l.snap.envelope, file: l.file, start: l.snap.health.start, latest: l.snap.health.latest, registries: l.snap.registries, migratedFrom: l.migratedFrom };
}

// ------------------------------------------------------------------ manifest --check (MFE self-audit)

export interface ManifestCheckResult {
  cliSchemaVersion: typeof V; kind: 'manifest-check'; scope: Scope;
  manifests: Array<{
    mfe: string; ownerTeam: string; observed: { reads: number; writes: number };
    undeclaredReads: string[]; undeclaredWrites: string[]; unusedApprovals: string[];
    /** Window globals the manifest declares that no session touched: archive them if the MFE no longer needs them. */
    unusedGlobals: string[];
    /** Requests rejected with the reason "no justification": --write added them and the team has written no reason yet. */
    rejected: string[]; ok: boolean;
  }>;
  ok: boolean;
}

/** Do the reads and writes observed for each MFE match what its manifest approves? Runnable in the MFE's own CI. */
export function manifestCheck(store: Store, manifests: CrosshairsManifest[], only?: string): ManifestCheckResult {
  const reads = new Map<string, Set<string>>(); const writes = new Map<string, Set<string>>();
  for (const l of store.sessions) for (const e of l.snap.trail) {
    if (!e.mfe || !e.resource || !['storage', 'cache', 'win', 'css'].includes(e.kind) || e.op === 'define' && e.kind === 'win') continue;
    if (e.kind === 'css' && e.op === 'rule') continue;
    const m = e.op === 'read' ? reads : writes;
    const s = m.get(e.mfe) ?? new Set<string>(); s.add(e.resource); m.set(e.mfe, s);
  }
  const out: ManifestCheckResult['manifests'] = [];
  for (const raw of manifests) {
    if (only && raw.mfe !== only) continue;
    // Read the manifest as the runtime does: validated, with malformed entries dropped (an invalid one stays raw).
    const { manifest: effective, rejected } = rejectUnjustified(raw as unknown as Record<string, unknown>);
    const mf = validateManifest(effective, () => undefined) ?? raw;
    const r = [...(reads.get(mf.mfe) ?? [])].sort(); const w = [...(writes.get(mf.mfe) ?? [])].sort();
    // Same reading as the runtime: approved.*, plus globals.* and requestedPermissions for window globals.
    const writeOk = mf.approved?.write ?? [];
    const undeclaredReads = r.filter((x) => !manifestRequests(mf, x, 'read'));
    const undeclaredWrites = w.filter((x) => !manifestRequests(mf, x, 'write'));
    const all = [...r, ...w];
    const unusedApprovals = [...new Set([...(mf.approved?.read ?? []), ...writeOk])].filter((p) => !all.some((x) => matchResource(p, x))).sort();
    // Not seen isn't gone: a hint, never a failure. The host's own globals are its own, not requests to archive.
    const seenGlobals = all.filter((x) => x.startsWith('win::')).map((x) => x.slice(5));
    const unusedGlobals = mf.role === 'host' || (mf.mfe === 'host' && mf.role !== 'remote') ? [] : [...new Set(declaredGlobals(mf).map((g) => g.key))].filter((k) => !seenGlobals.some((x) => matchResource(k, x))).sort();
    out.push({ mfe: mf.mfe, ownerTeam: mf.ownerTeam, observed: { reads: r.length, writes: w.length }, undeclaredReads, undeclaredWrites, unusedApprovals, unusedGlobals, rejected, ok: !undeclaredReads.length && !undeclaredWrites.length });
  }
  return { cliSchemaVersion: V, kind: 'manifest-check', scope: scopeOf(store), manifests: out, ok: out.every((m) => m.ok) };
}

/**
 * Requests with an empty reason (what `manifest --check --write` adds until the team writes why) are rejected, with
 * the reason "no justification": an approved.read or approved.write entry whose approved.reasons value is blank, and a
 * globals.requestedPermissions entry whose reason is blank. The build plugin leaves them out of the shipped manifest
 * (packages/build-plugin/src/identity.ts, same rule), so `manifest --check` reads the manifest without them too.
 * An entry with no reason field was written by hand and is kept.
 */
export function rejectUnjustified(m: Record<string, unknown>): { manifest: Record<string, unknown>; rejected: string[] } {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { manifest: m, rejected: [] };
  const blank = (v: unknown) => typeof v !== 'string' || !v.trim();
  const rejected = new Set<string>();
  const out: Record<string, any> = { ...m };
  const ap = m.approved as Record<string, unknown> | undefined;
  const reasons = ap && typeof ap === 'object' && ap.reasons && typeof ap.reasons === 'object' && !Array.isArray(ap.reasons) ? ap.reasons as Record<string, unknown> : null;
  if (ap && typeof ap === 'object' && reasons) {
    const listed = new Set([ap.read, ap.write].flatMap((x) => (Array.isArray(x) ? x : [])));
    const bad = new Set(Object.entries(reasons).filter(([k, v]) => listed.has(k) && blank(v)).map(([k]) => k));
    if (bad.size) {
      out.approved = { ...ap };
      for (const k of ['read', 'write']) if (Array.isArray(ap[k])) out.approved[k] = (ap[k] as unknown[]).filter((x) => !bad.has(x as string));
      out.approved.reasons = Object.fromEntries(Object.entries(reasons).filter(([k]) => !bad.has(k)));
      for (const k of bad) rejected.add(k);
    }
  }
  const g = m.globals as Record<string, unknown> | undefined;
  if (g && typeof g === 'object' && Array.isArray(g.requestedPermissions)) {
    const isBad = (p: any) => !!p && typeof p === 'object' && 'reason' in p && typeof p.key === 'string' && blank(p.reason);
    const perms = g.requestedPermissions as unknown[];
    if (perms.some(isBad)) {
      for (const p of perms) if (isBad(p)) rejected.add(`win::${(p as any).key}`);
      out.globals = { ...g, requestedPermissions: perms.filter((p) => !isBad(p)) };
    }
  }
  return { manifest: out, rejected: [...rejected].sort() };
}

export { describeResource };
