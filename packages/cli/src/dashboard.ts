import { CLI_SCHEMA_VERSION, RUNTIME_VERSION, parseRepository, repositoryWebUrl, ignoreState, IgnoreFileError, FLEET_SCOPE, type IgnoreFile, type CrosshairsManifest, type ManifestRepository } from '@crosshairsjs/runtime';
import type { MfeViewResult } from './mfe.js';
import { report, compliance, incidents, map } from './fleet.js';
import type { Store } from './store.js';

/**
 * Fleet governance dashboard: a static, read-only HTML projection of the same JSON that `report`,
 * `compliance` and `incidents` print. No separate pipeline and no live-only state: the page embeds the CLI
 * results and renders them client-side with textContent only (no HTML from artifacts is ever injected).
 * It degrades honestly: missing, invalid, truncated or degraded evidence is stated at the top.
 * MFE names link to the repository each manifest declares (manifests on disk win over the ones the runtime saw).
 */
export interface DashboardRepository { url: string; directory: string | null; href: string | null }

export interface DashboardData {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION;
  kind: 'dashboard';
  generatedBy: string;
  report: ReturnType<typeof report>;
  compliance: ReturnType<typeof compliance>;
  incidents: Array<ReturnType<typeof incidents>['incidents'][number] & { env: string; offending: string | null }>;
  contested: Array<{ resource: string; writers: string[]; violations: number; sessions: number }>;
  sessions: Array<{ sessionId: string; instanceId: string; journeyId: string; env: string; degraded: boolean; degradedReasons: string[]; unknownPct: number; dropped: number; trailTruncated: boolean }>;
  artifactBase: string;
  repositories: Record<string, DashboardRepository>;
  /** The platform owner's ignore file (scope "fleet"), when one was given. An MFE's file never applies here. */
  ignore: { file: string; hiddenCount: number; hidden: Array<{ fingerprint: string; level: string; resource: string; reason: string | null; expires: string | null }>; staleEntries: string[] } | null;
}

/** mfe -> repository, from the manifests each session registered, then from manifest files (which win). */
export function dashboardRepositories(store: Store, manifests: Array<Partial<CrosshairsManifest>> = []): Record<string, DashboardRepository> {
  const out: Record<string, DashboardRepository> = {};
  const put = (mfe: unknown, raw: unknown) => {
    if (typeof mfe !== 'string' || !mfe) return;
    const r: ManifestRepository | undefined = parseRepository(raw);
    if (r) out[mfe] = { url: r.url, directory: r.directory ?? null, href: repositoryWebUrl(r) };
  };
  for (const l of store.sessions) for (const m of ((l.snap.registries as any)?.contracts?.manifests ?? []) as Array<{ mfe?: unknown; repository?: unknown }>) if (m?.repository) put(m.mfe, m.repository);
  for (const m of manifests) if (m?.repository) put(m.mfe, m.repository);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

export function dashboardData(store: Store, artifactBase = '', manifests: Array<Partial<CrosshairsManifest>> = [], o: { ignore?: IgnoreFile | null; ignoreFile?: string; now?: number } = {}): DashboardData {
  const rep = report(store, { all: false });
  let ignore: DashboardData['ignore'] = null;
  if (o.ignore) {
    if (o.ignore.scope !== FLEET_SCOPE) throw new IgnoreFileError([`the fleet view only reads an ignore file with scope "${FLEET_SCOPE}"; this one is for ${o.ignore.scope}`]);
    const byFp = new Map(o.ignore.entries.map((e) => [e.fingerprint, e]));
    const hidden: NonNullable<DashboardData['ignore']>['hidden'] = [];
    const used = new Set<string>();
    rep.rows = rep.rows.filter((r) => {
      const e = byFp.get(r.fingerprint); if (!e) return true;
      used.add(r.fingerprint);
      if (ignoreState(e, r.card, o.now ?? Date.now()) !== 'active') return true;
      hidden.push({ fingerprint: r.fingerprint, level: r.card, resource: r.resource, reason: e.reason ?? null, expires: e.expires ?? null });
      return false;
    });
    ignore = { file: o.ignoreFile ?? 'crosshairs.ignore.json', hiddenCount: hidden.length, hidden, staleEntries: [...byFp.keys()].filter((k) => !used.has(k)).sort() };
  }
  const comp = compliance(store);
  const envOf = new Map(store.sessions.map((l) => [l.snap.envelope.sessionId, l.snap.env]));
  const inc = incidents(store).incidents.map((i) => ({ ...i, env: envOf.get(i.sessionId) ?? 'unknown', offending: i.writer }));
  const contested = new Map<string, { resource: string; writers: Set<string>; violations: number; sessions: Set<string> }>();
  for (const l of store.sessions) {
    const m = map(l.snap);
    for (const c of m.contested) {
      const e = contested.get(c.resource) ?? { resource: c.resource, writers: new Set<string>(), violations: 0, sessions: new Set<string>() };
      for (const w of c.writers) e.writers.add(w);
      e.sessions.add(l.snap.envelope.sessionId);
      contested.set(c.resource, e);
    }
    for (const v of Object.values(l.snap.governanceViolationsByResource ?? {}).flat()) {
      if (v.card === 'info') continue;
      const e = contested.get(v.resource) ?? { resource: v.resource, writers: new Set<string>(), violations: 0, sessions: new Set<string>() };
      e.violations++; if (v.mfe) e.writers.add(v.mfe); e.sessions.add(l.snap.envelope.sessionId);
      contested.set(v.resource, e);
    }
  }
  return {
    cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'dashboard', generatedBy: `@crosshairsjs/cli ${RUNTIME_VERSION}`,
    report: rep, compliance: comp, incidents: inc,
    contested: [...contested.values()].filter((c) => c.writers.size > 1 || c.violations > 1)
      .map((c) => ({ resource: c.resource, writers: [...c.writers].sort(), violations: c.violations, sessions: c.sessions.size }))
      .sort((a, b) => b.writers.length - a.writers.length || b.violations - a.violations || a.resource.localeCompare(b.resource)).slice(0, 50),
    sessions: store.sessions.map((l) => ({
      sessionId: l.snap.envelope.sessionId, instanceId: l.snap.envelope.instance.instanceId, journeyId: l.snap.envelope.journeyId, env: l.snap.env,
      degraded: !!l.snap.health?.latest?.degraded, degradedReasons: l.snap.health?.latest?.degradedReasons ?? [],
      unknownPct: l.snap.health?.latest?.attributionUnknown.pct ?? 0, dropped: l.snap.health?.latest?.droppedEvents.total ?? 0, trailTruncated: !!l.snap.trailTruncated,
    })),
    artifactBase,
    repositories: dashboardRepositories(store, manifests),
    ignore,
  };
}

const CSS = `
body{font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;color:#1b1f24;background:#f6f7f9}
header{background:#14213d;color:#fff;padding:16px 24px}header h1{margin:0;font-size:20px}header p{margin:4px 0 0;opacity:.85}header code{background:rgba(255,255,255,.15);color:#fff}
main{padding:16px 24px;display:grid;gap:16px}section{background:#fff;border:1px solid #dde1e6;border-radius:8px;padding:12px 16px}
h2{font-size:16px;margin:0 0 8px}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:5px 8px;border-bottom:1px solid #eef0f3;vertical-align:top}
th{font-weight:600;color:#4a5361;font-size:12px;text-transform:uppercase;letter-spacing:.03em}code{font:12px ui-monospace,Menlo,monospace;background:#f1f3f5;padding:1px 4px;border-radius:3px}
.banner{padding:10px 14px;border-radius:6px;background:#fff4e5;border:1px solid #f5c26b}.ok{background:#e8f6ee;border-color:#8fd1a8}
.red{color:#b42318;font-weight:600}.yellow{color:#9a6700;font-weight:600}.info{color:#3559a8}.muted{color:#6b7280}
.tag{display:inline-block;font-size:11px;padding:0 6px;border-radius:9px;background:#eef0f3;margin-right:4px}
.filters{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}.filters input,.filters select{font:inherit;padding:4px 6px}
.bar{height:8px;background:#e5484d;border-radius:4px}.bary{background:#f5a524}
a{color:#2453c7;text-decoration:none}a:hover{text-decoration:underline}`;


const IGNORE_JS = `
// "Ignore selected": the page is static and read-only, so it builds the command that writes the ignore file.
const sq = (s) => "'" + String(s).replace(/'/g, "'\\\\''") + "'";
function ignorePanel(host, scopeArgs, count, hidden, stale, file) {
  scopeArgs = scopeArgs + (D.cliArgs || '');
  const picked = new Map();
  const reason = el('input', { type: 'text', 'aria-label': 'Reason', placeholder: 'Reason (needed for a red item)', size: '40' });
  const expires = el('input', { type: 'date', 'aria-label': 'Expires' });
  const btn = el('button', { type: 'button' }, 'Ignore selected');
  const out = el('textarea', { readonly: 'readonly', rows: '2', cols: '90', 'aria-label': 'Ignore command' });
  const msg = el('span', { class: 'muted', role: 'status' });
  const refresh = () => { btn.textContent = 'Ignore selected (' + picked.size + ')'; };
  btn.onclick = () => {
    if (!picked.size) { msg.textContent = 'Select one or more items first.'; return; }
    const red = [...picked.values()].some((l) => l === 'red');
    if (red && !reason.value.trim()) { msg.textContent = 'A red item needs a reason.'; out.value = ''; return; }
    out.value = 'npx crosshairs ignore add ' + [...picked.keys()].join(' ') + scopeArgs + (reason.value.trim() ? ' --reason=' + sq(reason.value.trim()) : '') + (expires.value ? ' --expires ' + expires.value : '');
    out.select();
    const done = () => { msg.textContent = 'Copied. Run it in the repo, then commit ' + file + '.'; };
    const fallback = () => { msg.textContent = 'Copy the command above (Ctrl or Cmd+C).'; };
    try { navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(out.value).then(done, fallback) : fallback(); } catch (e) { fallback(); }
  };
  host.append(el('div', { class: 'filters' }, reason, expires, btn, msg), out);
  const list = el('details', {}, el('summary', {}, count + ' ignored'), hidden.length ? table(['Fingerprint', 'Level', 'Resource', 'Reason', 'Until'], hidden.map((h) => el('tr', {}, el('td', {}, code(h.fingerprint)), el('td', { class: h.level }, h.level), el('td', {}, code(h.resource)), el('td', {}, h.reason || '-'), el('td', {}, h.expires || 'no expiry')))) : el('p', { class: 'muted' }, 'Nothing is ignored.'));
  host.append(list);
  if (stale.length) host.append(el('p', { class: 'muted' }, stale.length + ' entr(ies) in ' + file + ' match nothing here: ' + stale.join(', ')));
  refresh();
  return (fp, level) => { if (!fp) return ''; const c = el('input', { type: 'checkbox', 'aria-label': 'Select ' + fp }); c.onchange = () => { if (c.checked) picked.set(fp, level); else picked.delete(fp); refresh(); }; return c; };
}`;

const BASE_JS = `
const D = JSON.parse(document.getElementById('crosshairs-data').textContent);
const el = (t, attrs, ...kids) => { const e = document.createElement(t); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') e.className = v; else e.setAttribute(k, v); } for (const k of kids) e.append(k == null ? '' : k instanceof Node ? k : String(k)); return e; };
const table = (head, rows) => el('table', {}, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))), el('tbody', {}, ...rows));
const code = (s) => el('code', {}, s);
// An MFE name, linked to its manifest's repository when it declares one (http(s) links only).
const mfe = (name) => { const r = name && D.repositories[name]; return r && r.href && (r.href.startsWith('https://') || r.href.startsWith('http://')) ? el('a', { href: r.href, target: '_blank', rel: 'noopener noreferrer', title: r.url + (r.directory ? ' · ' + r.directory : '') }, name) : (name || '?'); };
const mfes = (names) => { const f = document.createDocumentFragment(); names.forEach((n, i) => { if (i) f.append(', '); f.append(mfe(n)); }); return f; };
const $ = (id) => document.getElementById(id);`;

const SCRIPT = `
// Honest degradation banner.
(() => {
  const c = D.compliance.summary, s = D.report.scope, b = $('banner');
  const msgs = [c.text];
  if (s.problems.length) msgs.push(s.problems.length + ' artifact(s) skipped as invalid or unreadable');
  const trunc = D.sessions.filter((x) => x.trailTruncated).length; if (trunc) msgs.push(trunc + ' session(s) with a truncated trail');
  if (s.currentSessionOnly) msgs.push('no persisted history: this is the current session only');
  b.textContent = msgs.join(' · ');
  if (!s.degradedSessions && !s.problems.length && !s.currentSessionOnly && c.reporting === c.remotes) b.classList.add('ok');
})();
// Leaderboard by team, with trend.
(() => {
  const trend = {}; for (const r of D.report.rows) { if (r.pendingApproval) continue; const t = r.escalationOwner || r.ownerTeam || '(unattributed)'; trend[t] = trend[t] || { latest: 0, notLatest: 0 }; trend[t][r.seenInLatestSession ? 'latest' : 'notLatest']++; }
  const max = Math.max(1, ...D.report.byTeam.map((t) => t.findings));
  $('leaderboard').append(table(['Team', 'MFEs', 'Findings', 'Red', 'Yellow', 'Info', 'Pending approval', 'In latest session / not', ''], D.report.byTeam.map((t) => el('tr', {},
    el('td', {}, t.team), el('td', {}, mfes(t.mfes)), el('td', {}, t.findings), el('td', { class: 'red' }, t.red), el('td', { class: 'yellow' }, t.yellow), el('td', { class: 'info' }, t.info),
    el('td', { class: 'muted' }, t.pendingApproval || 0),
    el('td', {}, ((trend[t.team] || {}).latest || 0) + ' / ' + ((trend[t.team] || {}).notLatest || 0)),
    el('td', { style: 'width:120px' }, el('div', { class: 'bar' + (t.red ? '' : ' bary'), style: 'width:' + Math.round(100 * t.findings / max) + '%' }))))));
  if (D.report.byTeam.some((t) => t.pendingApproval)) $('leaderboard').append(el('p', { class: 'muted' }, 'Pending approval: window globals a remote requested that the host has not decided yet. They are not counted as findings. List them with ', code('npx crosshairs permissions list --state pending --host-policy <file>'), ', and the partly approved ones with ', code('--state partial'), '.'));
  if (!D.ignore) $('ignore').append(el('p', { class: 'muted' }, 'No fleet ignore file: nothing is hidden. Pass --ignore with a file whose scope is fleet.'));
  const pick = ignorePanel($('ignore'), '', D.ignore ? D.ignore.hiddenCount : 0, D.ignore ? D.ignore.hidden : [], D.ignore ? D.ignore.staleEntries : [], D.ignore ? D.ignore.file : 'crosshairs.ignore.json');
  $('findings').append(table(['', 'Card', 'Rule', 'Resource', 'Writer', 'Latest session', 'Seen', 'Fix location', 'Drill down'], D.report.rows.map((r) => el('tr', {}, el('td', {}, pick(r.fingerprint, r.card)),
    r.pendingApproval ? el('td', { class: 'muted' }, 'PENDING APPROVAL') : el('td', { class: r.card }, r.card.toUpperCase()), el('td', {}, r.rule), el('td', {}, code(r.resource)), el('td', {}, mfe(r.mfe), ' (' + (r.escalationOwner || r.ownerTeam || '?') + ')'),
    el('td', {}, el('span', { class: 'tag' }, r.seenInLatestSession ? 'present' : 'not present')), el('td', {}, r.occurrences + 'x in ' + r.sessions + ' session(s)'),
    el('td', {}, r.fixLocation.file ? code(r.fixLocation.file + (r.fixLocation.line != null ? ':' + r.fixLocation.line : '')) : el('span', { class: 'muted' }, r.fixLocation.symbol || 'no function on the stack')),
    el('td', {}, code(r.fingerprint), ' ', r.incidents[0] ? code('npx crosshairs explain ' + r.incidents[0]) : code('npx crosshairs report --ticket'))))));
})();
// Contested resources.
$('contested').append(D.contested.length ? table(['Resource', 'Writers', 'Flagged writes', 'Sessions'], D.contested.map((c) => el('tr', {}, el('td', {}, code(c.resource)), el('td', {}, mfes(c.writers)), el('td', {}, c.violations), el('td', {}, c.sessions)))) : el('p', { class: 'muted' }, 'No resource has more than one writer or repeated violations.'));
// Adoption / compliance board.
$('compliance').append(table(['Remote', 'Team', 'Repository', 'Stamp', 'Plugin', 'Manifest', 'Tier', 'Sessions', 'Findings'], D.compliance.remotes.map((r) => el('tr', {},
  el('td', {}, mfe(r.mfe)), el('td', {}, r.ownerTeam || '?'),
  el('td', {}, D.repositories[r.mfe] ? code(D.repositories[r.mfe].url.replace(/^(?:git[+])?https?:[/][/]/, '') + (D.repositories[r.mfe].directory ? '/' + D.repositories[r.mfe].directory : '')) : el('span', { class: 'yellow' }, 'not declared')), el('td', { class: r.stamp === 'stamped' ? '' : 'yellow' }, r.stamp), el('td', {}, r.pluginVersions.join(', ') || '-'),
  el('td', { class: r.manifest === 'present' ? '' : 'yellow' }, r.manifest), el('td', {}, r.coverageTier), el('td', {}, r.sessionsSeen), el('td', { class: r.actionable ? 'yellow' : 'muted' }, r.findings.join('; ') || 'ok')))));
$('health').append(table(['Session', 'Journey', 'Env', 'Unknown attribution', 'Dropped', 'Evidence'], D.sessions.map((s) => el('tr', {},
  el('td', {}, code(s.sessionId)), el('td', {}, s.journeyId), el('td', {}, s.env), el('td', {}, s.unknownPct + '%'), el('td', {}, s.dropped),
  el('td', { class: s.degraded ? 'yellow' : 'muted' }, s.degraded ? 'degraded: ' + s.degradedReasons.join('; ') : 'complete')))));
// Incident feed with filters.
(() => {
  const keys = [['sessionId', 'Session'], ['journeyId', 'Journey'], ['offending', 'Offending MFE'], ['victim', 'Victim MFE'], ['causalityStatus', 'Causality'], ['env', 'Env']];
  const f = $('incident-filters'); const sel = {};
  for (const [k, label] of keys) {
    const vals = [...new Set(D.incidents.map((i) => i[k]).filter(Boolean))].sort();
    const s = el('select', { 'aria-label': label }, el('option', { value: '' }, label + ': all'), ...vals.map((v) => el('option', { value: v }, v)));
    s.onchange = render; sel[k] = s; f.append(s);
  }
  function render() {
    const host = $('incidents'); host.textContent = '';
    const rows = D.incidents.filter((i) => keys.every(([k]) => !sel[k].value || i[k] === sel[k].value));
    if (!rows.length) { host.append(el('p', { class: 'muted' }, D.incidents.length ? 'No incident matches the filters.' : 'No incidents recorded.')); return; }
    host.append(table(['Incident', 'Causality', 'Writer', 'Victim', 'Error', 'Journey', 'Evidence'], rows.map((i) => el('tr', {},
      el('td', {}, code(i.incidentId)), el('td', { class: i.causalityStatus === 'confirmed' ? 'red' : i.causalityStatus === 'correlated' ? 'yellow' : 'muted' }, i.causalityStatus),
      el('td', {}, i.writer ? mfe(i.writer) : '-'), el('td', {}, i.victim ? mfe(i.victim) : '-'), el('td', {}, i.error), el('td', {}, i.journeyId),
      el('td', {}, el('a', { href: D.artifactBase + i.file }, i.file), ' ', code('npx crosshairs explain ' + i.incidentId))))));
  }
  render();
})();`;

/** The folders and file the page was built from, so the copied `ignore add` command reads and writes the same ones. */
export interface CliArgs { dir?: string; manifests?: string; ignore?: string | null }
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const cliArgString = (c: CliArgs) => (c.dir ? ` --dir ${shq(c.dir)}` : '') + (c.manifests ? ` --manifests ${shq(c.manifests)}` : '') + (c.ignore ? ` --ignore ${shq(c.ignore)}` : '');

export function renderDashboard(data: DashboardData, cli: CliArgs = {}): string {
  // JSON inside <script type="application/json">: escape < so artifact text can never close the tag.
  const json = JSON.stringify({ ...data, cliArgs: cliArgString(cli) }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>CrosshairsJS fleet governance</title><style>${CSS}</style></head>
<body><header><h1>CrosshairsJS fleet governance</h1><p>Read-only projection of the persisted artifacts · ${data.generatedBy} · reproducible with <code>npx crosshairs report --json</code>, <code>compliance --json</code>, <code>incidents --json</code></p></header>
<main>
<div id="banner" class="banner" role="status"></div>
<section><h2>Violation leaderboard</h2><div id="leaderboard"></div></section>
<section><h2>Findings (deduplicated by fingerprint)</h2><div id="findings"></div><div id="ignore"></div></section>
<section><h2>Contested resources</h2><div id="contested"></div></section>
<section><h2>Adoption and compliance</h2><div id="compliance"></div></section>
<section><h2>Collector health per session</h2><div id="health"></div></section>
<section><h2>Incident feed</h2><div id="incident-filters" class="filters"></div><div id="incidents"></div></section>
</main>
<script type="application/json" id="crosshairs-data">${json}</script>
<script>${BASE_JS}${IGNORE_JS}${SCRIPT}</script>
</body></html>
`;
}

const MFE_SCRIPT = `
const V = D;
$('banner').textContent = [V.ok ? 'Nothing of yours is open' : V.failing.length + ' of yours to fix', V.scope.sessions.length + ' session(s)', V.scope.degradedSessions ? 'evidence degraded in ' + V.scope.degradedSessions + ' session(s)' : 'evidence complete', V.scope.problems.length ? V.scope.problems.length + ' artifact(s) skipped as invalid' : '', 'generated ' + V.generatedAt].filter(Boolean).join(' · ');
if (V.ok && !V.scope.degradedSessions && !V.scope.problems.length) $('banner').classList.add('ok');
const scopeArgs = ' --mfe ' + V.mfe;
const pick = ignorePanel($('ignore'), scopeArgs, V.ignore.hiddenCount, V.ignore.hidden, V.ignore.staleEntries, V.ignore.file || 'crosshairs.ignore.json');
const note = (i) => i.ignore ? el('span', { class: 'tag' }, 'ignore ' + i.ignore.state) : '';
const rows = (list, other) => list.length ? table(['', 'Level', 'Rule', 'Resource', ...(other ? ['Other MFE', 'Why', 'Dedupe key'] : ['Seen', 'Fix location', 'Drill down'])], list.map((i) => el('tr', {},
  el('td', {}, pick(i.fingerprint, i.level)), el('td', { class: i.level === 'amber' ? 'yellow' : i.level }, i.level.toUpperCase(), ' ', note(i)), el('td', {}, i.rule || 'shared value'), el('td', {}, code(i.resource)),
  ...(other ? [el('td', {}, i.otherMfe ? mfe(i.otherMfe) : '-', ' (' + (i.otherTeam || '?') + ')'), el('td', {}, i.why), el('td', {}, code(i.fingerprint))]
    : [el('td', {}, el('span', { class: 'tag' }, i.seenInLatestSession === false ? 'not in latest session' : 'in latest session')),
       el('td', {}, i.fixLocation && i.fixLocation.file ? code(i.fixLocation.file + (i.fixLocation.line != null ? ':' + i.fixLocation.line : '')) : el('span', { class: 'muted' }, (i.fixLocation && i.fixLocation.symbol) || 'no function on the stack')),
       el('td', {}, code(i.fingerprint), ' ', i.incidents[0] ? code('npx crosshairs explain ' + i.incidents[0]) : '')])))) : el('p', { class: 'muted' }, 'None.');
$('yours').append(rows(V.yours, false));
const dr = [...V.drift.undeclaredReads.map((r) => ['undeclared read', r]), ...V.drift.undeclaredWrites.map((w) => ['undeclared write', w])];
$('drift').append(V.drift.manifest === 'missing' ? el('p', { class: 'yellow' }, 'No crosshairs.manifest.json for this MFE, so drift is unknown. Pass --manifests.')
  : dr.length ? table(['Drift', 'Resource'], dr.map(([k, r]) => el('tr', {}, el('td', { class: 'red' }, k), el('td', {}, code(r))))) : el('p', { class: 'muted' }, 'The manifest matches what this MFE did.'));
if (V.drift.unusedApprovals.length) $('drift').append(el('p', { class: 'muted' }, 'Approved but not seen: ', ...V.drift.unusedApprovals.map(code)));
if (V.drift.unusedGlobals?.length) $('drift').append(el('p', { class: 'yellow' }, 'Declared globals not seen (archive them if no longer needed): ', ...V.drift.unusedGlobals.map((k) => code('npx crosshairs permissions archive ' + (/^[A-Za-z0-9_.@\/-]+$/.test(k) ? k : "'" + k.replace(/'/g, "'\\\\''") + "'") + ' --mfe ' + V.mfe))));
$('cross').append(rows(V.crossTeam, true));
$('triage').append(rows(V.needsTriage, true));
$('approvals').append(V.approvals.length ? table(['Global', 'Approval state', 'Host decision'], V.approvals.map((a) => el('tr', {}, el('td', {}, code(a.resource)), el('td', {}, a.approvalState), el('td', {}, a.hostDecision || '-')))) : el('p', { class: 'muted' }, 'No window-global findings for this MFE.'));
$('health').append(table(['Sessions seen', 'Remounts', 'Sessions with duplicate copies', 'Policy version'], [el('tr', {}, el('td', {}, V.health.sessionsSeen), el('td', {}, V.health.remounts), el('td', { class: V.health.duplicateCopies ? 'yellow' : '' }, V.health.duplicateCopies), el('td', {}, V.policyVersion || 'none'))]));`;

/** The MFE owner's page: the same data as `check --mfe --json`, embedded and rendered with textContent only. */
export function renderMfeDashboard(view: MfeViewResult, cli: CliArgs = {}): string {
  const data = { ...view, repositories: view.repository ? { [view.mfe]: view.repository } : {}, cliArgs: cliArgString(cli) };
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const name = view.mfe.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>CrosshairsJS · ${name}</title><style>${CSS}</style></head>
<body><header><h1>CrosshairsJS · <span id="mfe-name"></span></h1><p>MFE owner view · ${view.generatedBy} · reproducible with <code>npx crosshairs check --mfe ${name} --json</code></p></header>
<main>
<div id="banner" class="banner" role="status"></div>
<section><h2>Yours to fix</h2><div id="yours"></div><h2>Manifest drift</h2><div id="drift"></div></section>
<section><h2>Cross-team: red needs a fix on the other side, amber is a heads-up</h2><div id="cross"></div></section>
<section><h2>Needs triage (no known writer)</h2><div id="triage"></div></section>
<section><h2>Ignore</h2><div id="ignore"></div></section>
<section><h2>Approvals for window globals</h2><div id="approvals"></div></section>
<section><h2>Health</h2><div id="health"></div></section>
</main>
<script type="application/json" id="crosshairs-data">${json}</script>
<script>${BASE_JS}${IGNORE_JS}$('mfe-name').append(mfe(D.mfe), ' (' + (D.ownerTeam || 'team unknown') + ')');${MFE_SCRIPT}</script>
</body></html>
`;
}
