import { readFile, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { CLI_SCHEMA_VERSION, RUNTIME_VERSION, parseIgnore, ignoreState, isDate, expiresAt, IgnoreFileError, IGNORE_SCHEMA_URL, FLEET_SCOPE, type IgnoreFile, type IgnoreEntry, type IgnoreState, type CrosshairsManifest, type Violation } from '@crosshairsjs/runtime';
import { report, manifestCheck, type ReportRow } from './fleet.js';
import { scopeOf, type Store, type Scope } from './store.js';
import { dashboardRepositories, type DashboardRepository } from './dashboard.js';

/**
 * The MFE owner's view: one pure projection of the artifacts for one MFE (M). It drives `check --mfe` and
 * `dashboard --mfe`, so CI and the page can never disagree. Findings are split by who has to act:
 * - yours: findings M wrote (writer attribution, like `report`), plus manifest drift. Only these set the exit code.
 * - cross-team: another MFE's finding that touches M. Red (action required) when a confirmed causal chain broke M,
 *   or the other writer has a yellow or red card on a value M reads. Amber (heads-up) for anything else that links them.
 * - needs triage: findings with no known writer on values M uses. Never sets the exit code.
 */
export type ItemLevel = 'red' | 'yellow' | 'amber' | 'info';
export interface MfeItem {
  fingerprint: string;
  section: 'yours' | 'cross-team' | 'needs-triage';
  level: ItemLevel;
  crossTeam: 'action-required' | 'heads-up' | null;
  card: string | null;
  rule: string | null;
  resource: string;
  otherMfe: string | null;
  otherTeam: string | null;
  why: string;
  incidents: string[];
  fixLocation: ReportRow['fixLocation'] | null;
  seenInLatestSession: boolean | null;
  /** Set when an ignore entry exists for this item but no longer hides it. */
  ignore: { state: Exclude<IgnoreState, 'active'>; level: string; reason: string | null; expires: string | null } | null;
}
export interface MfeHidden { fingerprint: string; section: MfeItem['section']; level: ItemLevel; resource: string; reason: string | null; expires: string | null }
export interface MfeViewResult {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION;
  kind: 'mfe-check';
  generatedBy: string;
  generatedAt: string;
  mfe: string;
  ownerTeam: string | null;
  repository: DashboardRepository | null;
  scope: Scope;
  yours: MfeItem[];
  crossTeam: MfeItem[];
  needsTriage: MfeItem[];
  drift: { manifest: 'found' | 'missing'; undeclaredReads: string[]; undeclaredWrites: string[]; unusedApprovals: string[]; unusedGlobals: string[] };
  approvals: Array<{ resource: string; approvalState: string; hostDecision: string | null }>;
  health: { sessionsSeen: number; remounts: number; duplicateCopies: number; degradedSessions: number };
  policyVersion: string | null;
  ignore: { file: string | null; applied: boolean; hiddenCount: number; hidden: MfeHidden[]; staleEntries: string[] };
  failing: string[];
  ok: boolean;
}

const OBSERVED = new Set(['storage', 'cache', 'win', 'css']);
/** Fingerprint of a heads-up with no finding behind it (two MFEs on one value), same shape as the ticket key. */
const headsUpFp = (resource: string, other: string, m: string) => 'fp-' + createHash('sha1').update(`heads-up|${resource}|${other}|${m}`).digest('hex').slice(0, 12);

/** Every MFE the artifacts or manifests know about. */
export function knownMfes(store: Store, manifests: Array<Partial<CrosshairsManifest>> = []): string[] {
  const s = new Set<string>();
  for (const l of store.sessions) {
    for (const k of Object.keys(l.snap.mfes ?? {})) s.add(k);
    for (const c of l.snap.compliance ?? []) if (c.mfe) s.add(c.mfe);
  }
  for (const m of manifests) if (typeof m.mfe === 'string') s.add(m.mfe);
  return [...s].sort();
}

export function mfeView(store: Store, manifests: CrosshairsManifest[], mfe: string, o: { ignore?: IgnoreFile | null; ignoreFile?: string | null; now?: number } = {}): MfeViewResult {
  const now = o.now ?? Date.now();
  // What M read and wrote, and who else wrote or read each of those values.
  const mReads = new Set<string>(); const mWrites = new Set<string>();
  const others = new Map<string, { writes: Set<string>; reads: Set<string> }>(); // resource -> other MFEs
  let remounts = 0; let sessionsSeen = 0; let duplicateCopies = 0;
  for (const l of store.sessions) {
    let mounts = 0; let seen = !!l.snap.mfes?.[mfe] || (l.snap.compliance ?? []).some((c) => c.mfe === mfe && c.loaded);
    for (const e of l.snap.trail ?? []) {
      if (e.kind === 'lifecycle' && e.op === 'mount' && e.mfe === mfe) mounts++;
      if (!e.mfe || !e.resource || !OBSERVED.has(e.kind) || (e.kind === 'win' && e.op === 'define') || (e.kind === 'css' && e.op === 'rule')) continue;
      const read = e.op === 'read';
      if (e.mfe === mfe) { seen = true; (read ? mReads : mWrites).add(e.resource); continue; }
      const x = others.get(e.resource) ?? { writes: new Set<string>(), reads: new Set<string>() };
      (read ? x.reads : x.writes).add(e.mfe); others.set(e.resource, x);
    }
    if (seen) sessionsSeen++;
    remounts += Math.max(0, mounts - 1);
    if (l.snap.health?.latest?.stage1?.dualInstance?.includes(mfe)) duplicateCopies++;
  }
  const touches = (r: string) => mReads.has(r) || mWrites.has(r);
  const teamOf = (m: string | null) => {
    if (!m) return null;
    const mf = manifests.find((x) => x.mfe === m); if (mf) return mf.ownerTeam;
    for (const l of [...store.sessions].reverse()) { const t = (l.snap.mfes as any)?.[m]?.ownerTeam; if (t) return t as string; }
    return null;
  };
  const confirmedAgainst = (r: ReportRow) => store.incidents.some(({ inc }) => inc.causalityStatus === 'confirmed' && inc.enforceable !== false && inc.causalRecord?.writer.mfe === r.mfe && inc.causalRecord?.resource === r.resource && (inc.causalRecord.victim.mfe === mfe || inc.error.mfe === mfe));

  const item = (r: ReportRow, section: MfeItem['section'], level: ItemLevel, why: string): MfeItem => ({
    fingerprint: r.fingerprint, section, level, crossTeam: section === 'cross-team' ? (level === 'red' ? 'action-required' : 'heads-up') : null,
    card: r.card, rule: r.rule, resource: r.resource, otherMfe: section === 'yours' ? null : r.mfe, otherTeam: section === 'yours' ? null : (r.escalationOwner ?? r.ownerTeam),
    why, incidents: r.incidents, fixLocation: r.fixLocation, seenInLatestSession: r.seenInLatestSession, ignore: null,
  });
  const yours: MfeItem[] = []; const crossTeam: MfeItem[] = []; const needsTriage: MfeItem[] = [];
  const linked = new Set<string>(); // `${resource}|${other}` already covered by a finding
  for (const r of report(store).rows) {
    if (r.mfe === mfe) { yours.push(item(r, 'yours', r.card as ItemLevel, `${mfe} wrote this`)); continue; }
    if (r.mfe == null) { if (touches(r.resource)) needsTriage.push(item(r, 'needs-triage', r.card as ItemLevel, `no known writer, on a value ${mfe} uses`)); continue; }
    if (confirmedAgainst(r)) crossTeam.push(item(r, 'cross-team', 'red', `a confirmed causal chain: ${r.mfe}'s write broke ${mfe}`));
    else if (mReads.has(r.resource) && (r.card === 'red' || r.card === 'yellow')) crossTeam.push(item(r, 'cross-team', 'red', `${r.mfe} has a ${r.card} card on a value ${mfe} reads`));
    else if (touches(r.resource)) crossTeam.push(item(r, 'cross-team', 'amber', `${r.mfe} has a ${r.card} finding on a value ${mfe} also uses`));
    else continue;
    linked.add(`${r.resource}|${r.mfe}`);
  }
  for (const [res, x] of [...others.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const pairs: Array<[string, string]> = [];
    if (touches(res)) for (const w of x.writes) pairs.push([w, mWrites.has(res) ? `${w} also writes this value` : `${w} writes a value ${mfe} reads`]);
    if (mWrites.has(res)) for (const rd of x.reads) if (!x.writes.has(rd)) pairs.push([rd, `${rd} reads a value ${mfe} writes`]);
    for (const [other, why] of pairs.sort(([a], [b]) => a.localeCompare(b))) {
      if (linked.has(`${res}|${other}`)) continue;
      linked.add(`${res}|${other}`);
      crossTeam.push({ fingerprint: headsUpFp(res, other, mfe), section: 'cross-team', level: 'amber', crossTeam: 'heads-up', card: null, rule: null, resource: res, otherMfe: other, otherTeam: teamOf(other), why, incidents: [], fixLocation: null, seenInLatestSession: null, ignore: null });
    }
  }
  crossTeam.sort((a, b) => (a.level === b.level ? 0 : a.level === 'red' ? -1 : 1) || a.resource.localeCompare(b.resource));

  // Ignore entries: active ones hide the item (and are counted), expired or escalated ones are shown with a note.
  const entries = new Map<string, IgnoreEntry>((o.ignore?.entries ?? []).map((e) => [e.fingerprint, e]));
  const hidden: MfeHidden[] = []; const used = new Set<string>();
  const sift = (list: MfeItem[]) => list.filter((it) => {
    const e = entries.get(it.fingerprint); if (!e) return true;
    used.add(it.fingerprint);
    const st = ignoreState(e, it.level, now);
    if (st === 'active') { hidden.push({ fingerprint: it.fingerprint, section: it.section, level: it.level, resource: it.resource, reason: e.reason ?? null, expires: e.expires ?? null }); return false; }
    it.ignore = { state: st, level: e.level, reason: e.reason ?? null, expires: e.expires ?? null };
    return true;
  });
  const shownYours = sift(yours); const shownCross = sift(crossTeam); const shownTriage = sift(needsTriage);

  const mf = manifests.find((x) => x.mfe === mfe);
  const mc = mf ? manifestCheck(store, [mf], mfe).manifests[0] : null;
  const drift = { manifest: (mf ? 'found' : 'missing') as 'found' | 'missing', undeclaredReads: mc?.undeclaredReads ?? [], undeclaredWrites: mc?.undeclaredWrites ?? [], unusedApprovals: mc?.unusedApprovals ?? [], unusedGlobals: mc?.unusedGlobals ?? [] };

  const approvals = new Map<string, MfeViewResult['approvals'][number]>();
  for (const l of store.sessions) for (const v of Object.values(l.snap.governanceViolationsByResource ?? {}).flat() as Violation[]) {
    if (v.mfe !== mfe || !v.resource.startsWith('win::')) continue;
    approvals.set(v.resource, { resource: v.resource, approvalState: v.approvalState ?? (v.manifestVersion ? 'host-default' : 'unmanifested'), hostDecision: v.hostDecision ?? null });
  }
  const latest = store.sessions[store.sessions.length - 1]?.snap;
  const policyVersion = latest?.health?.latest?.stage1?.hostPolicy?.policyVersion ?? (latest?.registries as any)?.hostPolicy?.policyVersion ?? null;

  const failing = [
    ...shownYours.filter((i) => i.level === 'red' || i.level === 'yellow').map((i) => `${i.level.toUpperCase()} ${i.rule} on ${i.resource} (${i.fingerprint})`),
    ...drift.undeclaredReads.map((r) => `manifest drift: undeclared read ${r}`),
    ...drift.undeclaredWrites.map((w) => `manifest drift: undeclared write ${w}`),
  ];
  const scope = scopeOf(store);
  return {
    cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'mfe-check', generatedBy: `@crosshairsjs/cli ${RUNTIME_VERSION}`, generatedAt: new Date(now).toISOString(),
    mfe, ownerTeam: teamOf(mfe), repository: dashboardRepositories(store, manifests)[mfe] ?? null, scope,
    yours: shownYours, crossTeam: shownCross, needsTriage: shownTriage, drift,
    approvals: [...approvals.values()].sort((a, b) => a.resource.localeCompare(b.resource)),
    health: { sessionsSeen, remounts, duplicateCopies, degradedSessions: scope.degradedSessions },
    policyVersion,
    ignore: { file: o.ignoreFile ?? null, applied: !!o.ignore, hiddenCount: hidden.length, hidden, staleEntries: [...entries.keys()].filter((k) => !used.has(k)).sort() },
    failing, ok: failing.length === 0,
  };
}

export function fmtMfeView(r: MfeViewResult): string {
  const L: string[] = [];
  L.push(`${r.mfe} (${r.ownerTeam ?? 'team unknown'}) · ${r.ok ? 'nothing of yours is open' : `${r.failing.length} of yours to fix`} · ${r.scope.sessions.length} session(s)`);
  const row = (i: MfeItem) => `  ${i.level.toUpperCase().padEnd(6)} ${(i.rule ?? 'shared value').padEnd(20)} ${i.resource}${i.otherMfe ? `  ${i.otherMfe} (${i.otherTeam ?? '?'})` : ''}  ${i.fingerprint}${i.ignore ? `  [ignore ${i.ignore.state}]` : ''}`;
  L.push('', 'Yours to fix');
  if (!r.yours.length && !r.drift.undeclaredReads.length && !r.drift.undeclaredWrites.length) L.push('  none');
  for (const i of r.yours) L.push(row(i));
  for (const x of r.drift.undeclaredReads) L.push(`  DRIFT  undeclared read       ${x}`);
  for (const x of r.drift.undeclaredWrites) L.push(`  DRIFT  undeclared write      ${x}`);
  if (r.drift.manifest === 'missing') L.push('  (no crosshairs.manifest.json for this MFE: manifest drift unknown)');
  if (r.crossTeam.length) { L.push('', 'Cross-team (red: fix needed on the other side · amber: heads-up)'); for (const i of r.crossTeam) L.push(row(i)); }
  if (r.needsTriage.length) { L.push('', 'Needs triage (no known writer)'); for (const i of r.needsTriage) L.push(row(i)); }
  if (r.approvals.length) { L.push('', 'Approvals'); for (const a of r.approvals) L.push(`  ${a.approvalState.padEnd(15)} ${a.resource}${a.hostDecision ? ` (host ${a.hostDecision})` : ''}`); }
  L.push('', `Health: ${r.health.sessionsSeen} session(s) seen · ${r.health.remounts} remount(s) · ${r.health.duplicateCopies} session(s) with duplicate copies · policy ${r.policyVersion ?? 'none'}`);
  if (r.ignore.applied) L.push(`${r.ignore.hiddenCount} ignored (${r.ignore.file}); see them with --no-ignore${r.ignore.staleEntries.length ? ` · ${r.ignore.staleEntries.length} entr(ies) match nothing here` : ''}`);
  if (r.scope.degradedSessions) L.push(`Evidence degraded in ${r.scope.degradedSessions} session(s).`);
  return L.join('\n');
}

// ------------------------------------------------------------------ ignore file on disk

/** Reads and checks an ignore file. null when the file does not exist; IgnoreFileError when it is not valid. */
export async function loadIgnore(file: string): Promise<IgnoreFile | null> {
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch (e: any) { if (e?.code === 'ENOENT') return null; throw e; }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e: any) { throw new IgnoreFileError([`not JSON: ${String(e?.message ?? e).slice(0, 120)}`]); }
  return parseIgnore(raw);
}

export interface IgnoreAddResult { cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'ignore-add'; file: string; scope: string; added: IgnoreEntry[]; renewed: string[]; entries: number }
/** Adds (or renews) entries. Each fingerprint must be an item the current artifacts show, so its level is known. */
export async function ignoreAdd(file: string, scope: string, adds: Array<{ fingerprint: string; level: IgnoreEntry['level'] }>, o: { reason?: string; expires?: string; now?: number }): Promise<IgnoreAddResult> {
  const now = o.now ?? Date.now();
  const cur = (await loadIgnore(file)) ?? { $schema: IGNORE_SCHEMA_URL, ignoreVersion: 1 as const, scope, entries: [] };
  if (cur.scope !== scope) throw new IgnoreFileError([`${file} is for ${cur.scope}, not ${scope}`]);
  const today = new Date(now).toISOString().slice(0, 10);
  const byFp = new Map(cur.entries.map((e) => [e.fingerprint, e]));
  const added: IgnoreEntry[] = []; const renewed: string[] = [];
  for (const a of adds) {
    // A renewal keeps the reason and expiry it had, unless new ones are given.
    const old = byFp.get(a.fingerprint);
    if (old) renewed.push(a.fingerprint);
    if (old?.expires && !o.expires && expiresAt(old.expires) < now) throw new IgnoreFileError([`${a.fingerprint} expired on ${old.expires}; renew it with a new --expires date`]);
    const reason = o.reason ?? old?.reason; const expires = o.expires ?? old?.expires;
    const e: IgnoreEntry = { fingerprint: a.fingerprint, level: a.level, ...(reason ? { reason } : {}), ...(expires ? { expires } : {}), added: today };
    byFp.set(a.fingerprint, e); added.push(e);
  }
  const next = parseIgnore({ ...cur, entries: [...byFp.values()].sort((x, y) => x.fingerprint.localeCompare(y.fingerprint)) });
  // Written whole, then renamed over the file, so a reader never sees half a file.
  const tmp = `${file}.${process.pid}.${now}.tmp`;
  await writeFile(tmp, JSON.stringify(next, null, 2) + '\n');
  await rename(tmp, file);
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'ignore-add', file, scope, added, renewed, entries: next.entries.length };
}

export interface IgnoreListResult { cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'ignore-list'; file: string; scope: string; entries: Array<IgnoreEntry & { state: IgnoreState | 'not-seen'; seenLevel: string | null }> }
export function ignoreList(file: string, ig: IgnoreFile, levelOf: (fp: string) => string | null, now = Date.now()): IgnoreListResult {
  return {
    cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'ignore-list', file, scope: ig.scope,
    entries: ig.entries.map((e) => { const lv = levelOf(e.fingerprint); return { ...e, state: lv == null ? (e.expires && now > expiresAt(e.expires) ? 'expired' : 'not-seen') : ignoreState(e, lv, now), seenLevel: lv }; }),
  };
}
export const fmtIgnoreList = (r: IgnoreListResult) => [`${r.file} · scope ${r.scope} · ${r.entries.length} entr(ies)`, ...r.entries.map((e) => `  ${e.state.padEnd(9)} ${e.fingerprint} ${e.level.padEnd(6)} ${e.expires ? `until ${e.expires}` : 'no expiry'}${e.reason ? `  ${e.reason}` : ''}`)].join('\n');

/** Checks --expires: a real date, not already past (end of day UTC). */
export function checkExpires(d: string | undefined, now = Date.now()): string | null {
  if (d === undefined) return null;
  if (!isDate(d)) return '--expires must be a date like 2027-01-31';
  if (expiresAt(d) < now) return `--expires ${d} is already past`;
  return null;
}
export { FLEET_SCOPE };
