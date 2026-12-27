import type { HealthReport } from '@crosshairsjs/runtime';
import type { ReportResult, ComplianceResult, CoverageResult, JourneyResult, IncidentsResult, DiffResult, MapResult, TailResult, StatusResult, ManifestCheckResult, ReportRow, ScenarioResult } from './fleet.js';
import type { Scope } from './store.js';
import { describeResource, type ExplainResult } from './explain.js';
import { shq } from './permissions.js';

const short = (sym: string | null) => (sym ? sym.slice(sym.indexOf('#') + 1) : null);
const loc = (f: { file: string | null; line: number | null; symbol: string | null }) => (f.file ? `${f.file}${f.line != null ? `:${f.line}` : ''}${f.symbol ? ` (${short(f.symbol)})` : ''}` : f.symbol ? short(f.symbol)! : '(no function on the stack)');

export function scopeLine(s: Scope): string {
  const parts = [`${s.sessions.length} session(s)`, `${s.incidents} incident(s)`];
  if (s.degradedSessions) parts.push(`${s.degradedSessions} DEGRADED`);
  if (s.currentSessionOnly) parts.push('current session only: no persisted history (dev middleware or a sink keeps history)');
  if (s.problems.length) parts.push(`${s.problems.length} artifact(s) skipped (invalid or unreadable)`);
  return `Scope: ${parts.join(' · ')}`;
}

export function fmtReport(r: ReportResult): string {
  const pending = r.rows.filter((x) => x.pendingApproval).length;
  const L = [`Violation report · ${r.rows.length - pending} finding(s) by fingerprint${pending ? `, ${pending} pending approval` : ''}`, scopeLine(r.scope)];
  if (!r.rows.length) { L.push('', 'No findings in report mode.'); if (r.omittedByMode) L.push(`(${r.omittedByMode} observe-mode record(s) hidden; --all shows them)`); return L.join('\n'); }
  L.push('', 'By team');
  for (const t of r.byTeam) L.push(`  ${t.team.padEnd(18)} ${String(t.findings).padStart(3)} finding(s)  red ${t.red} · yellow ${t.yellow} · info ${t.info}${t.pendingApproval ? ` · pending approval ${t.pendingApproval}` : ''}  (${t.mfes.join(', ') || '-'})`);
  L.push('', 'Findings');
  for (const x of r.rows.slice(0, 50)) {
    L.push(`  ${(x.pendingApproval ? 'PENDING' : x.card.toUpperCase()).padEnd(6)} ${x.rule.padEnd(20)} ${x.resource}${x.subKey && x.subKey !== '$' ? ` [${x.subKey}]` : ''}`);
    L.push(`         ${x.fingerprint} · ${x.seenInLatestSession ? 'in latest session' : 'not in latest session'} · ${x.mfe ?? 'unattributed'} (${x.escalationOwner ?? x.ownerTeam ?? '?'}) · ${x.occurrences}x in ${x.sessions} session(s)${x.incidents.length ? ` · incidents ${x.incidents.join(', ')}` : ''}`);
    L.push(`         fix at ${loc(x.fixLocation)} · confidence ${x.fixLocation.confidence}`);
  }
  if (r.rows.length > 50) L.push(`  … ${r.rows.length - 50} more (use --json)`);
  if (r.omittedByMode) L.push('', `${r.omittedByMode} observe-mode record(s) hidden; --all shows them.`);
  return L.join('\n');
}

export function fmtCompliance(r: ComplianceResult): string {
  const L = [`Compliance · ${r.summary.text}`, scopeLine(r.scope), ''];
  L.push(`  ${'remote'.padEnd(18)} ${'stamp'.padEnd(17)} ${'plugin'.padEnd(10)} ${'manifest'.padEnd(9)} ${'tier'.padEnd(10)} findings`);
  for (const x of r.remotes) L.push(`  ${x.mfe.padEnd(18)} ${x.stamp.padEnd(17)} ${(x.pluginVersions.join(',') || '-').padEnd(10)} ${x.manifest.padEnd(9)} ${x.coverageTier.padEnd(10)} ${x.findings.join('; ') || 'ok'}`);
  if (r.surfaces.length) { L.push('', 'Surfaces not fully active'); for (const s of r.surfaces) L.push(`  ${s.surface}=${s.level} in ${s.sessions} session(s)`); }
  if (r.seams.length) { L.push('', 'Seams not installed'); for (const s of r.seams) L.push(`  ${s.seam}: ${s.state} in ${s.sessions} session(s)`); }
  L.push('', `Health: unknown attribution ${r.health.attributionUnknownPct ?? '-'}% · dropped events ${r.health.droppedEvents} · undelivered sink payloads ${r.health.sinkFailures}`);
  return L.join('\n');
}

export function fmtCoverage(r: CoverageResult): string {
  const L = [`Coverage for ${r.incidentId} · causalityStatus ${r.causalityStatus} · ticket: ${r.ticket}`, `  ${r.summary}`];
  L.push('', `Error attribution: ${r.error.mfe ?? 'unknown MFE'} · ${short(r.error.symbol) ?? 'no function'} · ${r.error.attributionConfidence}${r.error.cause ? ` (${r.error.cause})` : ''}`);
  if (r.causes.length) { L.push('', 'Why events were unattributed'); for (const c of r.causes) { L.push(`  ${c.cause} × ${c.count}: ${c.explanation}`); L.push(`    ${c.action}`); } }
  if (r.unattributedWrites.length) { L.push('', 'Unattributed writes before the error'); for (const w of r.unattributedWrites) L.push(`  #${w.seq} ${w.op} ${w.resource}${w.cause ? ` (${w.cause})` : ''}`); }
  if (r.unstampedRemotes.length) L.push('', `Unstamped remotes loaded: ${r.unstampedRemotes.join(', ')}`);
  return L.join('\n');
}

export function fmtJourney(r: JourneyResult): string {
  const L = [`Journey ${r.journeyId} · ${r.sessions.length} session(s) · ${r.incidents.length} incident(s) · ${r.events} trail event(s)`];
  for (const i of r.incidents) L.push(`  ${i.incidentId} ${i.causalityStatus.padEnd(10)} ${i.error}`);
  if (r.findings.length) { L.push('', 'Findings'); for (const f of r.findings) L.push(`  ${f.card.toUpperCase().padEnd(6)} ${f.rule.padEnd(20)} ${f.resource} · ${f.mfe ?? '?'} · ${f.fingerprint}`); }
  if (!r.sessions.length) L.push('  No session with this journeyId.');
  return L.join('\n');
}

export function fmtScenario(r: ScenarioResult): string {
  if (!r.sessions) return `No session with scenario ${r.scenarioId}${r.runId ? ` in run ${r.runId}` : ''}.${r.nearest.length ? ` Did you mean: ${r.nearest.join(', ')}?` : ''}${r.untaggedSessions ? ` ${r.untaggedSessions} session(s) have no scenario id.` : ''}`;
  const n = r.runs.length;
  const L = [`Scenario ${r.scenarioId}${r.runId ? ` · run ${r.runId}` : ''} · ${n} run(s) · ${r.sessions} session(s)${r.untaggedSessions ? ` · ${r.untaggedSessions} untagged session(s) left out` : ''}`];
  if (!r.rows.length) L.push('  No findings in any run.');
  for (const f of r.rows) {
    const retry = f.retryOnlyRuns ? `, ${f.retryOnlyRuns} only on retry` : '';
    const old = f.seenOnLatestBuild ? '' : ` · not on the newest build (seen on ${f.builds.join(', ')})`;
    L.push(`  ${`${f.runs} of ${n}`.padEnd(8)} ${f.card.toUpperCase().padEnd(6)} ${f.rule.padEnd(20)} ${f.resource} · ${f.mfe ?? '?'} · ${f.fingerprint} (first attempt in ${f.firstAttemptRuns}${retry})${old}`);
  }
  return L.join('\n');
}

export function fmtIncidents(r: IncidentsResult): string {
  if (!r.incidents.length) return 'No incidents match.';
  return r.incidents.map((i) => `${i.incidentId} ${i.causalityStatus.padEnd(10)} writer=${i.writer ?? '-'} victim=${i.victim ?? '-'} journey=${i.journeyId} · ${i.error}`).join('\n');
}

export function fmtDiff(r: DiffResult): string {
  const L = [`Diff ${r.a.sessionId}#${r.a.seq} -> ${r.b.sessionId}#${r.b.seq}${r.changed ? '' : ' · no changes'}`];
  if (r.newWriters.length) { L.push('', 'New writers'); for (const w of r.newWriters) L.push(`  ${w.resource}: ${w.mfes.join(', ')}`); }
  if (r.newViolations.length) { L.push('', 'New violations'); for (const v of r.newViolations) L.push(`  + ${v.card.toUpperCase()} ${v.rule} ${v.resource} (${v.mfe ?? '?'}) ${v.fingerprint}`); }
  if (r.notSeenInB.length) { L.push('', 'Not seen in b (not a fix: set status in your tracker)'); for (const v of r.notSeenInB) L.push(`  - ${v.card.toUpperCase()} ${v.rule} ${v.resource} (${v.mfe ?? '?'}) ${v.fingerprint}`); }
  if (r.newRemotes.length) L.push('', `New remotes: ${r.newRemotes.join(', ')}`);
  if (r.removedRemotes.length) L.push(`Removed remotes: ${r.removedRemotes.join(', ')}`);
  for (const b of r.buildChanges) L.push(`Build ${b.mfe}: ${b.from} -> ${b.to}`);
  if (r.health.aDegraded || r.health.bDegraded) L.push('', `Degraded evidence: a=${r.health.aDegraded} b=${r.health.bDegraded}`);
  return L.join('\n');
}

export function fmtMap(r: MapResult): string {
  const L = [`Ownership map · ${r.envelope.sessionId}`];
  for (const m of r.mfes) {
    L.push('', `${m.mfe} (${m.ownerTeam ?? '?'}, build ${m.buildId ?? '?'})`);
    if (m.writes.length) L.push(`  writes:     ${m.writes.join(', ')}`);
    if (m.reads.length) L.push(`  reads:      ${m.reads.join(', ')}`);
    if (m.dispatches.length) L.push(`  dispatches: ${m.dispatches.join(', ')}`);
  }
  if (r.contested.length) { L.push('', 'Contested (several writers)'); for (const c of r.contested) L.push(`  ${c.resource}: ${c.writers.join(', ')}`); }
  return L.join('\n');
}

export function fmtTail(r: TailResult): string {
  const L = [`Last ${r.events.length} of ${r.held} held events (ring capacity ${r.capacity})${r.truncated ? ` · ${r.dropped} older event(s) evicted${r.lostBeforeExport ? `, ${r.lostBeforeExport} of them never exported` : ', all exported before eviction'}` : ''}`];
  for (const e of r.events) L.push(`  #${e.seq} ${e.kind}.${e.op} ${e.resource ?? ''} mfe=${e.mfe ?? '?'} ${e.attributionConfidence}${e.unknownCause ? `(${e.unknownCause})` : ''}${e.card ? ` [${e.card}:${e.rule}]` : ''}${e.after ? ` after=${e.after}` : ''}`.replace(/\s+$/, ''));
  return L.join('\n');
}

export function fmtHealth(h: HealthReport, title: string): string[] {
  const L = [`${title}: boot ${h.bootStatus.status} (${h.bootStatus.bootPhase})${h.degraded ? ' · DEGRADED' : ''}`];
  const cov = Object.entries(h.hookCoverage);
  const byState = new Map<string, string[]>();
  for (const [k, v] of cov) byState.set(v, [...(byState.get(v) ?? []), k]);
  L.push(`  hooks: ${[...byState.entries()].map(([s, xs]) => `${xs.length} ${s}`).join(', ')}`);
  for (const [s, xs] of byState) if (s !== 'installed') L.push(`    ${s}: ${xs.join(', ')}`);
  L.push(`  dropped ${h.droppedEvents.total} (ring ${h.droppedEvents.ringOverflow}, queue ${h.droppedEvents.queueOverflow}, redaction ${h.droppedEvents.redactionFailure})${h.droppedEvents.truncated ? ' · trail truncated' : ''} · queue ${h.queueDepth.depth}/${h.queueDepth.capacity}${h.queueDepth.drainMethod ? ` · final drain ${h.queueDepth.drainMethod}${h.queueDepth.drainConfirmed ? '' : ' (unconfirmed)'}` : ''}`);
  L.push(`  unknown attribution ${h.attributionUnknown.count}/${h.attributionUnknown.total} (${h.attributionUnknown.pct}%)${Object.keys(h.attributionUnknown.byCause).length ? ': ' + Object.entries(h.attributionUnknown.byCause).map(([c, n]) => `${c} ${n}`).join(', ') : ''}`);
  L.push(`  hook p50 ${h.hookLatency.p50}ms / p95 ${h.hookLatency.p95}ms (budget ${h.hookLatency.budgetP50}/${h.hookLatency.budgetP95}) · memory ${h.memory.bytes}B of ${h.memory.budgetBytes}B${h.hookLatency.budgetExceeded || h.memory.budgetExceeded ? ' · BUDGET EXCEEDED' : ''}`);
  for (const s of h.sinkFailures) L.push(`  sink ${s.sink} (${s.state}): ${s.failures} failed attempt(s), ${s.undelivered} undelivered${s.lastErrorClass ? `, last ${s.lastErrorClass}` : ''}`);
  const red = Object.entries(h.redactionRemovals).filter(([, c]) => c.removed || c.truncated).map(([b, c]) => `${b} ${c.removed}/${c.truncated}`);
  if (red.length) L.push(`  redaction removed/truncated: ${red.join(', ')}`);
  for (const r of h.degradedReasons) L.push(`  degraded: ${r}`);
  return L;
}

export function fmtStatus(r: StatusResult): string {
  const e = r.envelope;
  const L = [`Session ${e.sessionId} · journey ${e.journeyId} · instance ${e.instance.instanceId} (load ${e.instance.loadIndex}) · ${e.instance.env} · runtime ${e.instance.runtimeVersion} · seq ${e.seq}${r.migratedFrom ? ` · migrated from schemaVersion ${r.migratedFrom}` : ''}`];
  L.push(...fmtHealth(r.start, 'Start'), ...fmtHealth(r.latest, r.latest.phase === 'end' ? 'End' : 'Latest'));
  const reg = r.registries as any;
  if (reg?.attribution) L.push('', `Registries v${reg.version}: ${reg.attribution.entries.length} stamped MFE(s), ${reg.contracts.manifests.length} manifest(s)${reg.contracts.errors.length ? ` (${reg.contracts.errors.length} manifest error(s))` : ''}, ${reg.sinks.sinks.length} sink(s), ${reg.adapters.length} adapter(s), policy ${reg.policy.name}, redaction ${reg.redaction.name}`);
  return L.join('\n');
}

export function fmtManifestCheck(r: ManifestCheckResult): string {
  const L = [`Manifest check · ${r.ok ? 'OK' : 'MISMATCH'} · ${scopeLine(r.scope)}`];
  for (const m of r.manifests) {
    L.push('', `${m.mfe} (${m.ownerTeam}): ${m.ok ? 'matches' : 'does not match'} · observed ${m.observed.reads} read(s), ${m.observed.writes} write(s)`);
    const waiting = new Set(m.rejected);
    for (const x of m.undeclaredWrites.filter((r) => !waiting.has(r))) L.push(`  undeclared write: ${x}  -> add to approved.write or stop writing ${describeResource(x)}`);
    for (const x of m.undeclaredReads.filter((r) => !waiting.has(r))) L.push(`  undeclared read:  ${x}  -> add to approved.read`);
    for (const x of m.rejected) L.push(`  rejected:         ${x}, reason: no justification  -> write why in ${x.startsWith('win::') ? 'the reason of its globals.requestedPermissions entry' : 'its approved.reasons entry'}`);
    for (const x of m.unusedApprovals) L.push(`  not observed:     ${x} (approved but unused in these artifacts)`);
    for (const x of m.unusedGlobals ?? []) L.push(`  not observed:     win::${x} (declared global unused in these artifacts; if ${m.mfe} no longer needs it: npx crosshairs permissions archive ${shq(x)} --mfe ${m.mfe})`);
  }
  if (!r.manifests.length) L.push('No manifests found (use --manifests <dir> or --mfe).');
  return L.join('\n');
}

// ------------------------------------------------------------------ tickets (paste-ready for Jira)

export interface Ticket { title: string; team: string | null; mfe: string | null; contract: string; evidence: string[]; fixLocation: string; fingerprint: string; body: string }

export function ticketFromRow(x: ReportRow): Ticket {
  const team = x.escalationOwner ?? x.ownerTeam;
  const title = `[Crosshairs] ${x.card.toUpperCase()} ${x.rule}: ${x.mfe ?? 'unattributed'} on ${describeResource(x.resource)}`;
  const contract = x.rule === 'unstamped-remote' ? 'Build-plugin mandate: every remote ships @crosshairsjs/build-plugin stamps.'
    : `crosshairs.manifest.json of ${x.mfe ?? 'the writer'}: ${x.rule.startsWith('undeclared') ? `approved.${x.rule === 'undeclared-read' ? 'read' : 'write'} does not cover ${x.resource}` : `rule ${x.rule} on ${x.resource}${x.previousWriter ? ` (previous writer ${x.previousWriter})` : ''}`}`;
  const evidence = x.evidence.map((e) => `${e.file} (session ${e.sessionId}, journey ${e.journeyId}, seq ${e.seq})`);
  const fixLocation = loc(x.fixLocation);
  const body = [
    `Team: ${team ?? 'unknown'}${x.mfe ? ` · MFE: ${x.mfe}` : ''}`,
    `Violated contract: ${contract}`,
    `Seen: ${x.occurrences}x in ${x.sessions} session(s); first ${x.firstSeen.startedAt} (${x.firstSeen.sessionId}), last ${x.lastSeen.startedAt} (${x.lastSeen.sessionId}) on build ${x.lastSeenBuildId ?? 'unknown'}; ${x.seenInLatestSession ? 'present' : 'not present'} in the writer's latest session (build ${x.latestBuildId ?? 'unknown'})`,
    ...(x.incidents.length ? [`Incidents: ${x.incidents.join(', ')} (${x.confirmedIncidents} confirmed)`] : []),
    `Suggested fix location: ${fixLocation} (attribution ${x.fixLocation.confidence}). How to fix is the owning team's call.`,
    'Evidence:', ...evidence.map((e) => `- ${e}`),
    `Dedupe key: ${x.fingerprint}`,
    `Reproduce offline: npx crosshairs report --json | (filter fingerprint ${x.fingerprint})${x.incidents[0] ? `; npx crosshairs explain ${x.incidents[0]}` : ''}`,
  ].join('\n');
  return { title, team, mfe: x.mfe, contract, evidence, fixLocation, fingerprint: x.fingerprint, body };
}

export function ticketFromExplain(r: ExplainResult): Ticket {
  const w = r.writer;
  const team = w?.ownerTeam ?? r.victim.ownerTeam;
  const title = w
    ? `[Crosshairs] ${r.causalityStatus === 'confirmed' ? 'Confirmed' : 'Possible'} cause of ${r.victim.error.name} in ${r.victim.mfe ?? '?'}: ${w.mfe ?? '?'} ${w.rule} on ${describeResource(w.resource)}`
    : `[Crosshairs] ${r.victim.error.name} in ${r.victim.mfe ?? '?'} (cause unknown)`;
  const contract = w ? `crosshairs.manifest.json of ${w.mfe}: ${w.rule} on ${w.resource}${w.subKey && w.subKey !== '$' ? ` (sub-key ${w.subKey})` : ''}` : 'none identified (causalityStatus unknown: see crosshairs coverage)';
  const fixLocation = w ? loc({ file: w.file, line: w.line, symbol: w.symbol }) : loc({ file: r.victim.file, line: r.victim.line, symbol: r.victim.symbol });
  const evidence = [`incidents/${r.incidentId}.json (session ${r.envelope.sessionId}, journey ${r.envelope.journeyId})`];
  const body = [
    `Team: ${team ?? 'unknown'}`,
    `What happened: ${r.summary.join(' ')}`,
    `Violated contract: ${contract}`,
    `Suggested fix location: ${fixLocation}. How to fix is the owning team's call.`,
    ...(r.fixes.filter((f) => f.kind === 'primary').slice(0, 2).map((f) => `Option: ${f.text}`)),
    'Evidence:', ...evidence.map((e) => `- ${e}`),
    `Dedupe key: ${r.fingerprint}`,
    `Reproduce offline: npx crosshairs explain ${r.incidentId}`,
  ].join('\n');
  return { title, team, mfe: w?.mfe ?? r.victim.mfe, contract, evidence, fixLocation, fingerprint: r.fingerprint, body };
}

export const fmtTicket = (t: Ticket) => `${t.title}\n\n${t.body}`;
