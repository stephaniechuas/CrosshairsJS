import { copyFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { previewValue, sortKeys, exportArtifacts, CLI_SCHEMA_VERSION, RUNTIME_VERSION, type ExportFilter, type Snapshot, type Incident, type TrailEvent, type CrosshairsManifest } from '@crosshairsjs/runtime';
import { explainIncident, explainCards, formatExplain, formatCards, findManifests } from './explain.js';
import { loadArtifact, loadStore, clean, type LoadedSnapshot } from './store.js';
import { report, compliance, coverageFor, journey, incidents, diff, map, tail, status, manifestCheck } from './fleet.js';
import { fmtReport, fmtCompliance, fmtCoverage, fmtJourney, fmtIncidents, fmtDiff, fmtMap, fmtTail, fmtStatus, fmtManifestCheck, ticketFromRow, ticketFromExplain, fmtTicket } from './format.js';
import { init, doctor, fmtInit, fmtDoctor } from './onboarding.js';
import { dashboardData, renderDashboard } from './dashboard.js';
import { requestArtifacts, parseHeaders } from './request.js';
export * from './explain.js';
export * from './fleet.js';
export { loadStore, loadArtifact, clean, scopeOf, type Store } from './store.js';
export { ticketFromRow, ticketFromExplain, fmtTicket } from './format.js';
export { init, doctor } from './onboarding.js';
export { dashboardData, renderDashboard } from './dashboard.js';
export { requestArtifacts, parseHeaders } from './request.js';

/** Exit codes: the contract agents and CI rely on. */
export const EXIT = { ok: 0, notFound: 1, usage: 2, unknownCausality: 3, checkFailed: 4, degraded: 5 } as const;

export interface ImpactNode { id: string; kind: 'resource' | 'function' | 'mfe'; depth: number; via: string; relation: string; helper?: boolean }
export const MAX_IMPACT_DEPTH = 6;
/** A function that reads this many distinct resources is a shared helper (e.g. readJson): shown once, not expanded. */
export const HELPER_READS = 3;
export interface ImpactResult {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION;
  kind: 'impact';
  envelope: Snapshot['envelope'];
  target: string;
  matched: string[];
  depth: number;
  requestedDepth: number;
  ownership: boolean;
  nodes: ImpactNode[];
  violations: Array<{ resource: string; card: string; rule: string; mfe: string | null; ownerTeam: string | null; offendingSymbol: string | null; seq: number; fingerprint: string | null }>;
  lastWriters: Record<string, Array<{ mfe: string | null; seq: number; subKey: string }>>;
  coverage: Snapshot['coverage'];
}

/** Bounded impact query over the seam graph in latest.json. */
export function impact(snap: Snapshot, target: string, depth = 2, opts: { ownership?: boolean; requestedDepth?: number } = {}): ImpactResult {
  const ownership = opts.ownership !== false;
  const reads = new Map<string, Set<string>>();
  const edges = new Map<string, Array<{ to: string; rel: string }>>();
  const kindOf = new Map<string, ImpactNode['kind']>();
  const add = (a: string, b: string, rel: string, ka: ImpactNode['kind'], kb: ImpactNode['kind']) => {
    if (!edges.has(a)) edges.set(a, []); if (!edges.has(b)) edges.set(b, []);
    edges.get(a)!.push({ to: b, rel }); edges.get(b)!.push({ to: a, rel: `${rel} (reverse)` });
    kindOf.set(a, ka); kindOf.set(b, kb);
  };
  for (const e of snap.trail as TrailEvent[]) {
    // An error names the MFE it happened in, not a shared resource, so it adds no seam edge.
    if (!e.resource || e.kind === 'lifecycle' || e.kind === 'error') continue;
    const actor = e.offendingSymbol ?? (e.mfe ? `mfe::${e.mfe}` : null);
    if (actor) add(actor, e.resource, e.op === 'read' ? 'reads' : e.op === 'dispatch' ? 'dispatches' : 'writes', e.offendingSymbol ? 'function' : 'mfe', 'resource');
    if (e.op === 'read' && e.offendingSymbol) { const r = reads.get(e.offendingSymbol) ?? new Set<string>(); r.add(e.resource); reads.set(e.offendingSymbol, r); }
    if (ownership && e.offendingSymbol && e.mfe) add(`mfe::${e.mfe}`, e.offendingSymbol, 'owns', 'mfe', 'function');
    for (const src of e.causalSource ?? []) add(`custom-event::${src}`, e.resource, 'causes', 'resource', 'resource');
  }
  if (ownership) for (const [res, writers] of Object.entries(snap.lastWriterByResource)) for (const w of writers) if (w.mfe) add(`mfe::${w.mfe}`, res, 'wrote', 'mfe', 'resource');
  const isHelper = (id: string) => (reads.get(id)?.size ?? 0) >= HELPER_READS;
  const all = [...edges.keys()];
  const t = target.trim();
  let matched = all.filter((k) => k === t || k === `mfe::${t}`);
  if (!matched.length) matched = all.filter((k) => k.includes(t));
  const seen = new Map<string, ImpactNode>();
  let frontier = matched.map((m) => ({ id: m, via: m, rel: 'target' }));
  for (const m of matched) seen.set(m, { id: m, kind: kindOf.get(m) ?? 'resource', depth: 0, via: m, relation: 'target' });
  for (let d = 1; d <= depth; d++) {
    const next: typeof frontier = [];
    for (const f of frontier) for (const e of edges.get(f.id) ?? []) {
      if (seen.has(e.to)) continue;
      const helper = isHelper(e.to);
      seen.set(e.to, { id: e.to, kind: kindOf.get(e.to) ?? 'resource', depth: d, via: f.id, relation: e.rel, ...(helper ? { helper: true } : {}) });
      if (!helper) next.push({ id: e.to, via: f.id, rel: e.rel });
      if (seen.size > 500) break;
    }
    frontier = next;
  }
  const ids = new Set(seen.keys());
  const violations = Object.entries(snap.governanceViolationsByResource)
    .filter(([res, list]) => ids.has(res) || list.some((v) => v.offendingSymbol && ids.has(v.offendingSymbol)))
    .flatMap(([res, list]) => list.map((v) => ({ resource: res, card: v.card, rule: v.rule, mfe: v.mfe, ownerTeam: v.ownerTeam, offendingSymbol: v.offendingSymbol, seq: v.seq, fingerprint: v.fingerprint ?? null })));
  const lastWriters: ImpactResult['lastWriters'] = {};
  for (const id of ids) if (snap.lastWriterByResource[id]) lastWriters[id] = snap.lastWriterByResource[id].map((w) => ({ mfe: w.mfe, seq: w.seq, subKey: w.subKey }));
  return clean({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'impact', envelope: snap.envelope, target, matched, depth, requestedDepth: opts.requestedDepth ?? depth, ownership, nodes: [...seen.values()].sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id)), violations, lastWriters, coverage: snap.coverage });
}

function fmtImpact(r: ImpactResult): string {
  const lines: string[] = [];
  if (!r.matched.length) return `No node matches "${r.target}". Coverage: ${coverageLine(r.coverage)}\n(Unobserved surfaces are not proof of absence.)`;
  lines.push(`Impact of ${r.matched.join(', ')} (depth ${r.depth}${r.requestedDepth > r.depth ? `, capped at ${MAX_IMPACT_DEPTH}: asked ${r.requestedDepth}` : ''}${r.ownership ? '' : ', ownership edges skipped'})`);
  for (const n of r.nodes.slice(0, 60)) lines.push(`${'  '.repeat(n.depth)}- [${n.kind}${n.helper ? ', helper' : ''}] ${n.id}${n.depth ? `  <- ${n.relation} ${n.via}` : ''}${n.helper ? '  (shared helper, not expanded)' : ''}`);
  if (r.nodes.length > 60) lines.push(`  … ${r.nodes.length - 60} more`);
  if (r.violations.length) {
    lines.push('', 'Governance cards:');
    for (const v of r.violations.slice(0, 30)) lines.push(`  ${v.card.toUpperCase().padEnd(6)} ${v.rule.padEnd(20)} ${v.resource}  mfe=${v.mfe ?? '?'} team=${v.ownerTeam ?? '?'} fn=${v.offendingSymbol ?? (v.resource.startsWith('css') ? '(stylesheet)' : '?')} seq=${v.seq}`);
  }
  lines.push('', `Coverage: ${coverageLine(r.coverage)}`);
  return lines.join('\n');
}

function coverageLine(c: Snapshot['coverage'] | undefined): string {
  if (!c) return 'unknown';
  return (['storage', 'cacheStorage', 'windowGlobals', 'css', 'asyncContext', 'crossOriginFrames'] as const).map((k) => `${k}=${c[k]}`).join(' ');
}

function fmtIncident(inc: Incident): string {
  const L: string[] = [];
  L.push(`${inc.incidentId}  ${inc.error.name}: ${inc.error.message}`);
  L.push(`  session ${inc.envelope.sessionId} · journey ${inc.envelope.journeyId} · fingerprint ${inc.fingerprint}`);
  L.push(`  source=${inc.error.source} mfe=${inc.error.mfe ?? '?'} fn=${inc.error.offendingSymbol ?? '?'} component=${inc.error.callingComponent ?? 'null'} (${inc.error.attributionConfidence})`);
  L.push(`  causalityStatus=${inc.causalityStatus} card=${inc.card ?? 'none'} enforceable=${inc.enforceable}`);
  const r = inc.causalRecord;
  if (r) {
    L.push(`  ${r.relation === 'consumed' ? 'CONFIRMED' : 'CORRELATED'}: ${r.writer.mfe ?? '?'} (${r.writer.ownerTeam ?? '?'}, build ${r.writer.buildId ?? '?'}) ${r.writer.rule} on ${r.resource}`);
    L.push(`    writer fn ${r.writer.offendingSymbol ?? '?'} in ${r.writer.enclosingComponent ?? '?'} at seq ${r.writer.seq}`);
    L.push(`    victim ${r.victim.mfe ?? '?'} journey ${r.victim.journey ?? '?'}${r.victim.readSeq ? ` read at seq ${r.victim.readSeq}` : ' (no proven read)'}`);
  } else L.push(`  No flagged write is linked. Run: npx crosshairs coverage ${inc.incidentId}`);
  L.push('', '  Last events before freeze:');
  for (const e of inc.trail.slice(-12)) L.push(`    #${e.seq} ${e.kind}.${e.op} ${e.resource ?? ''} mfe=${e.mfe ?? '?'}${e.card ? ` [${e.card}:${e.rule}]` : ''}${e.after ? ` after=${e.after}` : ''}`);
  L.push('', `  Coverage: ${coverageLine(inc.coverage)}`);
  return L.join('\n');
}

/** Saved by `prefix-baseline` and read by a bare `diff`. Covered by the .crosshairs/ gitignore; never read by report or dashboard. */
export const BASELINE = 'prefix-baseline.json';
/** How to get a fresh latest.json from the running app: the CLI can't take a snapshot from the browser itself. */
const FLUSH_HINT = 'In the running app, open the browser console and run:  await window.__CROSSHAIRS__.flush()\n(The tab also flushes when you hide or close it.)';
const provenance = (s: Snapshot) => `session ${s.envelope?.sessionId ?? '?'}, journey ${s.envelope?.journeyId ?? '?'}, seq ${s.seq}`;

const HELP = `crosshairs <command>   (CrosshairsJS ${RUNTIME_VERSION}; offline, no network unless a command says so)

Per incident
  incident [latest|<id>]          Frozen first-error incident with causality status
  explain [latest|<id>]           Why it happened, who caused it, who broke, where to fix  [--ticket]
  explain --cards                 Explain the current Yellow and Info cards (no incident needed)
  coverage [latest|<id>]          Why attribution failed (untagged MFE, async boundary, Zone, third-party script)
  tail [-n N]                     Last N trail events, with ring truncation and loss
  impact <target> [--depth N] [--no-ownership]
                                  Seam graph around a resource, function or MFE (default depth 2, max 6)
  map                             Which MFE reads and writes which resource; contested resources
Fleet (persisted sessions under --dir)
  report [--all] [--writer M] [--team T] [--rule R] [--ticket]
                                  Violation digest by team, deduplicated by fingerprint
  compliance                      Adoption: unstamped or stale remotes, missing manifests, partial surfaces
  incidents [--writer M] [--victim M] [--status S] [--journey J]
                                  Incident list; --writer M = incidents where M was the writer
  journey <journeyId>             Everything recorded under one journeyId, across sessions
  prefix-baseline [--force]       Save latest.json as prefix-baseline.json, before you fix something
  diff [<baseline.json>] [<b.json>]
                                  Snapshot diff: new writers, violations new in b or not seen in b, new remotes.
                                  No files: prefix-baseline.json against latest.json. One file: that file against latest.json
  status [--session <id>]         Collector health report (start and latest) and registries
  dashboard [--out file.html]     Static read-only fleet dashboard (same data as report/compliance/incidents)
MFE teams
  manifest --check [--mfe M]      Do observed reads/writes match approved.read/write? (exit 4 if not)
  init --mfe M --team T [--host] [--force]
                                  Scaffold crosshairs.manifest.json and print the build plugin setup
  doctor [--mfe M] [--dist dir]   Verify manifest, stamps in the build output and plugin version (exit 4 on failure)
Workflow helpers
  request --from <sink URL> [--header "Name: value"]...
                                  Copy the artifacts a sink serves into --dir for offline queries.
                                  CROSSHAIRS_TOKEN, if set, is sent as "Authorization: Bearer <token>"
                                  --header @file reads one header per line. Headers need https (or localhost)
  reset [--yes]                   Delete the artifacts in --dir (keeps prefix-baseline.json)
  artifacts [--mfe M] [--since-epoch N] [--route-epoch N] [--fingerprint F] [--limit N]
                                  Stage 1 incident artifacts (artifact.schema.json), redacted and ordered by fingerprint

Options: --dir <path> (default ./.crosshairs)  --json (cliSchemaVersion ${CLI_SCHEMA_VERSION})  --manifests <dir> (default .)
         --strict (exit 5 when the evidence is degraded)  --no-also-affected
Exit codes: 0 ok · 1 no artifact · 2 usage or confirmation needed · 3 causality unknown · 4 check failed · 5 degraded (--strict)`;

const VALUE_FLAGS = ['since-epoch', 'route-epoch', 'fingerprint', 'limit', 'depth', 'dir', 'manifests', 'writer', 'victim', 'team', 'rule', 'status', 'journey', 'session', 'out', 'mfe', 'dist', 'from', 'header', 'n'];

export async function main(argv: string[], io: { out: (s: string) => void; err: (s: string) => void } = { out: (s) => process.stdout.write(s + '\n'), err: (s) => process.stderr.write(s + '\n') }): Promise<number> {
  const flags = new Map<string, string | true>();
  const multi = new Map<string, string[]>();
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-n') { flags.set('n', argv[++i]); continue; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const v = eq > 0 ? a.slice(eq + 1) : undefined;
      const val = v !== undefined ? v : VALUE_FLAGS.includes(k) ? argv[++i] : true;
      flags.set(k, val);
      if (typeof val === 'string') multi.set(k, [...(multi.get(k) ?? []), val]);
    } else pos.push(a);
  }
  const str = (k: string) => (typeof flags.get(k) === 'string' ? (flags.get(k) as string) : undefined);
  const dir = resolve(str('dir') ?? '.crosshairs');
  const json = flags.has('json');
  const print = (obj: unknown, text: string) => io.out(json ? JSON.stringify(sortKeys(obj), null, 2) : text);
  const [cmd, arg, arg2] = pos;
  const incidentFile = (a?: string) => (!a || a === 'latest' ? join(dir, 'incident-latest.json') : join(dir, 'incidents', `${a.replace(/[^A-Za-z0-9._-]/g, '_')}.json`));
  const needLatest = async (): Promise<LoadedSnapshot> => {
    const l = await loadArtifact<Snapshot>(join(dir, 'latest.json'), 'latest');
    if (!l) throw Object.assign(new Error('latest.json is not a valid Crosshairs artifact'), { code: 'EINVALID' });
    return { file: 'latest.json', snap: l.value, migratedFrom: l.migratedFrom };
  };
  const needIncident = async (a?: string): Promise<Incident> => {
    const l = await loadArtifact<Incident>(incidentFile(a), 'incident');
    if (!l) throw Object.assign(new Error('incident artifact is not valid'), { code: 'EINVALID' });
    return l.value;
  };
  const strictExit = (degraded: boolean) => (flags.has('strict') && degraded ? EXIT.degraded : EXIT.ok);
  try {
    switch (cmd) {
      case 'impact': {
        if (!arg) { io.err('usage: crosshairs impact <target> [--depth N]'); return EXIT.usage; }
        const requested = Math.max(0, Number(str('depth') ?? 2) || 0);
        const snap = (await needLatest()).snap;
        const r = impact(snap, arg, Math.min(MAX_IMPACT_DEPTH, requested), { ownership: !flags.has('no-ownership'), requestedDepth: requested });
        print(r, fmtImpact(r));
        return r.matched.length ? EXIT.ok : EXIT.notFound;
      }
      case 'artifacts': {
        // Stage 1 Journey 5: deterministic, redacted incident artifacts (artifact.schema.json) from latest.json.
        const num = (k: string) => { const v = str(k); if (v === undefined) return undefined; const n = Number(v); return Number.isInteger(n) && n >= 0 ? n : NaN; };
        const filter: ExportFilter = {};
        for (const [flag, key] of [['since-epoch', 'sinceEpoch'], ['route-epoch', 'routeEpoch'], ['limit', 'limit']] as const) {
          const n = num(flag);
          if (Number.isNaN(n)) { io.err(`usage: --${flag} takes a whole number`); return EXIT.usage; }
          if (n !== undefined) filter[key] = n;
        }
        if (str('mfe')) filter.mfeId = str('mfe');
        if (str('fingerprint')) filter.fingerprint = str('fingerprint');
        const r = exportArtifacts((await needLatest()).snap, filter);
        const lines = r.artifacts.map((a) => `${a.governance.card.toUpperCase().padEnd(6)} ${a.incidentClass.padEnd(24)} ${a.owner.mfeId} · ${a.sink.target} · ${a.fingerprint.slice(0, 19)}`);
        io.out(json ? JSON.stringify(sortKeys(r), null, 2) : `${r.matched} artifact(s)${r.truncated ? `, showing ${r.artifacts.length}` : ''}\n${lines.join('\n')}`.trimEnd());
        return r.matched ? EXIT.ok : EXIT.notFound;
      }
      case 'incident': {
        const inc = await needIncident(arg);
        print({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'incident', ...inc }, fmtIncident(inc));
        return EXIT.ok;
      }
      case 'explain': {
        const manifests = await findManifests(resolve(str('manifests') ?? '.'));
        const snap = await needLatest().then((l) => l.snap).catch(() => null);
        if (flags.has('cards')) {
          if (!snap) { io.err(`No valid latest.json in ${dir}. Run the app with Crosshairs enabled and flush first.`); return EXIT.notFound; }
          const r = clean(explainCards(snap, { manifests }));
          print(r, formatCards(r));
          return strictExit(!!snap.health?.latest?.degraded);
        }
        const inc = await needIncident(arg);
        const r = clean(explainIncident(inc, { snapshot: snap, manifests }));
        if (flags.has('ticket')) { const t = ticketFromExplain(r); print({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'ticket', tickets: [t] }, fmtTicket(t)); }
        else print(r, formatExplain(r, { alsoAffected: !flags.has('no-also-affected') }));
        return r.causalityStatus === 'unknown' ? EXIT.unknownCausality : EXIT.ok;
      }
      case 'coverage': {
        const inc = await needIncident(arg);
        // Use the incident's own session snapshot when the store has it; latest.json may be another tab or session.
        const store = await loadStore(dir).catch(() => null);
        const own = store?.sessions.filter((l) => l.snap.envelope?.sessionId === inc.envelope?.sessionId && l.snap.envelope?.instance?.instanceId === inc.envelope?.instance?.instanceId).pop()
          ?? store?.sessions.filter((l) => l.snap.envelope?.sessionId === inc.envelope?.sessionId).pop();
        const snap = own?.snap ?? await needLatest().then((l) => (l.snap.envelope?.sessionId === inc.envelope?.sessionId ? l.snap : null)).catch(() => null);
        const r = clean(coverageFor(inc, snap));
        print(r, fmtCoverage(r));
        return EXIT.ok;
      }
      case 'tail': {
        const r = tail((await needLatest()).snap, Number(str('n') ?? 20) || 20);
        print(r, fmtTail(r));
        return EXIT.ok;
      }
      case 'map': {
        const r = map((await needLatest()).snap);
        print(r, fmtMap(r));
        return EXIT.ok;
      }
      case 'report': {
        const store = await loadStore(dir);
        if (!store.sessions.length) { io.err(`No artifacts in ${dir}. Flush from the app, or copy them from a sink with crosshairs request.`); return EXIT.notFound; }
        const r = report(store, { all: flags.has('all'), writer: str('writer'), team: str('team'), rule: str('rule') });
        if (flags.has('ticket')) { const ts = r.rows.filter((x) => x.card !== 'info' || flags.has('all')).map(ticketFromRow); print({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'ticket', tickets: ts }, ts.map(fmtTicket).join('\n\n---\n\n') || 'No findings to ticket.'); }
        else print(r, fmtReport(r));
        return strictExit(r.scope.degradedSessions > 0);
      }
      case 'compliance': {
        const store = await loadStore(dir);
        if (!store.sessions.length) { io.err(`No artifacts in ${dir}.`); return EXIT.notFound; }
        const r = compliance(store);
        print(r, fmtCompliance(r));
        return strictExit(r.scope.degradedSessions > 0);
      }
      case 'incidents': {
        const r = incidents(await loadStore(dir), { writer: str('writer'), victim: str('victim'), status: str('status'), journey: str('journey') });
        print(r, fmtIncidents(r));
        return EXIT.ok;
      }
      case 'journey': {
        if (!arg) { io.err('usage: crosshairs journey <journeyId>'); return EXIT.usage; }
        const r = journey(await loadStore(dir), arg);
        print(r, fmtJourney(r));
        return r.sessions.length || r.incidents.length ? EXIT.ok : EXIT.notFound;
      }
      case 'prefix-baseline': {
        const target = join(dir, BASELINE);
        const existing = await stat(target).then(() => true, () => false);
        if (existing && !flags.has('force')) {
          const old = await loadArtifact<Snapshot>(target, 'latest').catch(() => null);
          io.err(`${BASELINE} already exists${old ? ` (${provenance(old.value)})` : ''}. Run diff to check your fix, or re-run with --force to replace it.`);
          return EXIT.usage;
        }
        // Copy first, then validate the copy and move it into place: what is checked is exactly what is kept,
        // even if the dev middleware rewrites latest.json meanwhile. A byte copy also means an older schema still migrates.
        const tmp = `${target}.${process.pid}.tmp`;
        try { await copyFile(join(dir, 'latest.json'), tmp); }
        catch (e: any) { if (e?.code !== 'ENOENT') throw e; io.err(`No latest.json in ${dir}. Reproduce the problem with Crosshairs on, then flush.\n${FLUSH_HINT}\nThen run prefix-baseline again.`); return EXIT.notFound; }
        let l: Awaited<ReturnType<typeof loadArtifact<Snapshot>>> = null;
        try {
          l = await loadArtifact<Snapshot>(tmp, 'latest').catch(() => null);
          if (!l) { io.err(`latest.json in ${dir} is not a valid snapshot, so no baseline was saved.`); return EXIT.notFound; }
          await rename(tmp, target);
        } finally { await rm(tmp, { force: true }); }
        const builds = Object.entries(l.value.mfes ?? {}).map(([m, x]) => ({ mfe: m, buildId: x?.buildId ?? null })).sort((a, b) => a.mfe.localeCompare(b.mfe));
        print({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'prefix-baseline', file: target, replaced: existing, envelope: l.value.envelope, builds },
          [`Saved ${BASELINE} (${provenance(l.value)})${existing ? ', replacing the old one' : ''}.`, ...builds.map((b) => `  ${b.mfe} build ${b.buildId ?? '?'}`), '', 'Now fix it, reproduce the journey, then run: npx crosshairs diff'].join('\n'));
        return EXIT.ok;
      }
      case 'diff': {
        if (pos.length > 3) { io.err('usage: crosshairs diff [<baseline.json>] [<b.json>]'); return EXIT.usage; }
        if (arg && arg2) { // two files: unchanged
          const a = await loadArtifact<Snapshot>(resolve(arg), 'latest'); const b = await loadArtifact<Snapshot>(resolve(arg2), 'latest');
          if (!a || !b) { io.err('both arguments must be valid latest.json snapshots'); return EXIT.usage; }
          const r = diff(a.value, b.value);
          print(r, fmtDiff(r));
          return EXIT.ok;
        }
        // Zero or one file: the baseline is checked before anything else is read.
        const baseFile = arg ? resolve(arg) : join(dir, BASELINE);
        if (!(await stat(baseFile).then((x) => x.isFile(), () => false))) {
          if (arg) { io.err(`${arg} not found (or not a file).`); return EXIT.usage; }
          io.err([`No ${BASELINE} in ${dir}, so there is nothing to compare against.`, 'Either pass a baseline you already have:  npx crosshairs diff <baseline.json>',
            `or stash your changes (or check out the commit before the fix), reproduce, run  npx crosshairs prefix-baseline,  then come back and run diff again.`].join('\n'));
          return EXIT.notFound;
        }
        const a = await loadArtifact<Snapshot>(baseFile, 'latest').catch(() => null);
        // Exit 2 for a file you named, 1 for a stored artifact that is missing or invalid, as everywhere else.
        if (!a) { io.err(`${arg ?? BASELINE} is not a valid snapshot.`); return arg ? EXIT.usage : EXIT.notFound; }
        let b: LoadedSnapshot;
        try { b = await needLatest(); }
        catch (e: any) { if (e?.code !== 'ENOENT') throw e; io.err(`No latest.json in ${dir} to compare with the baseline. Repeat the steps in the app after the fix, then flush.\n${FLUSH_HINT}\nThen run diff again.`); return EXIT.notFound; }
        const ea = a.value.envelope; const eb = b.snap.envelope;
        if (ea && eb && ea.sessionId === eb.sessionId && ea.instance?.instanceId === eb.instance?.instanceId && a.value.seq === b.snap.seq) {
          io.err(`latest.json is the same snapshot as the baseline (${provenance(b.snap)}). Repeat the steps in the app after the fix, then flush.\n${FLUSH_HINT}\nThen run diff again.`);
          return EXIT.notFound;
        }
        if (!ea || !eb) io.err('Warning: a snapshot has no envelope, so I cannot tell which session it came from.');
        else if (ea.journeyId !== eb.journeyId) io.err(`Warning: different journeys (${ea.journeyId} -> ${eb.journeyId}). The diff may show changes the fix didn't cause.`);
        const r = { ...diff(a.value, b.snap), baseline: { file: arg ? resolve(arg) : join(dir, BASELINE), current: join(dir, 'latest.json') } };
        print(r, [`Baseline ${arg ?? BASELINE}: ${provenance(a.value)}`, `Current  latest.json: ${provenance(b.snap)}`, fmtDiff(r)].join('\n'));
        return EXIT.ok;
      }
      case 'status': {
        let l: LoadedSnapshot | null = null;
        if (str('session')) { const store = await loadStore(dir); l = [...store.sessions].reverse().find((x) => x.snap.envelope.sessionId === str('session')) ?? null; }
        else l = await needLatest();
        if (!l) { io.err(`No snapshot for session ${str('session')} in ${dir}.`); return EXIT.notFound; }
        const r = status(l);
        print(r, fmtStatus(r));
        return strictExit(!!l.snap.health?.latest?.degraded);
      }
      case 'dashboard': {
        const store = await loadStore(dir);
        const out = resolve(str('out') ?? join(dir, 'dashboard.html'));
        const data = dashboardData(store, out.startsWith(dir) ? '' : `${dir}/`);
        await writeFile(out, renderDashboard(data));
        print({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'dashboard-written', file: out, sessions: store.sessions.length, incidents: store.incidents.length }, `Wrote ${out} (${store.sessions.length} session(s), ${store.incidents.length} incident(s)).`);
        return EXIT.ok;
      }
      case 'manifest': {
        if (!flags.has('check')) { io.err('usage: crosshairs manifest --check [--mfe M] [--manifests dir]'); return EXIT.usage; }
        const store = await loadStore(dir);
        if (!store.sessions.length) { io.err(`No artifacts in ${dir} to check against.`); return EXIT.notFound; }
        const manifests: CrosshairsManifest[] = await findManifests(resolve(str('manifests') ?? '.'));
        const r = manifestCheck(store, manifests, str('mfe'));
        print(r, fmtManifestCheck(r));
        return r.ok && r.manifests.length ? EXIT.ok : EXIT.checkFailed;
      }
      case 'init': {
        if (!str('mfe') || !str('team')) { io.err('usage: crosshairs init --mfe <id> --team <ownerTeam> [--host] [--force] [--manifests dir]'); return EXIT.usage; }
        if (!/^[A-Za-z0-9@/._-]{1,80}$/.test(str('mfe')!)) { io.err('--mfe must be letters, digits, @ / . _ -'); return EXIT.usage; }
        const r = await init({ mfe: str('mfe')!, team: str('team')!, dir: resolve(str('manifests') ?? '.'), force: flags.has('force'), host: flags.has('host') });
        print(r, fmtInit(r));
        return r.created ? EXIT.ok : EXIT.usage;
      }
      case 'doctor': {
        const store = await loadStore(dir).catch(() => null);
        const r = await doctor({ manifestsDir: resolve(str('manifests') ?? '.'), mfe: str('mfe'), dist: str('dist') ? resolve(str('dist')!) : undefined, store, runtimeVersion: RUNTIME_VERSION });
        print(r, fmtDoctor(r));
        return r.ok ? EXIT.ok : EXIT.checkFailed;
      }
      case 'request': {
        if (!str('from')) { io.err('usage: crosshairs request --from <sink URL, e.g. https://sink.example.internal/__crosshairs> [--header "Name: value"] [--dir]'); return EXIT.usage; }
        let headers: Record<string, string>;
        try { headers = parseHeaders(multi.get('header') ?? [], process.env.CROSSHAIRS_TOKEN || undefined); } catch (e: any) { io.err(String(e?.message ?? e)); return EXIT.usage; }
        const r = await requestArtifacts({ from: str('from')!, dir, headers });
        print(r, `Copied ${r.files.length} artifact(s) from ${r.from} into ${dir}${r.failed.length ? ` (${r.failed.length} failed: ${r.failed.slice(0, 5).join(', ')})` : ''}.`);
        return r.files.length ? EXIT.ok : EXIT.notFound;
      }
      case 'reset': {
        if (!flags.has('yes')) { io.err(`This deletes the JSON artifacts in ${dir}. Re-run with --yes.`); return EXIT.usage; }
        let n = 0;
        try { await stat(dir); } catch { io.out('Nothing to reset.'); return EXIT.ok; }
        let kept = false;
        for (const f of await readdir(dir)) if (f === BASELINE) kept = true; else if (f.endsWith('.json') || f.endsWith('.tmp') || f === 'dashboard.html') { await rm(join(dir, f)); n++; }
        try { for (const f of await readdir(join(dir, 'incidents'))) if (f.endsWith('.json')) { await rm(join(dir, 'incidents', f)); n++; } } catch { /* none */ }
        try { for (const s of await readdir(join(dir, 'sessions'))) for (const f of await readdir(join(dir, 'sessions', s))) if (f.endsWith('.json') || f.endsWith('.jsonl')) { await rm(join(dir, 'sessions', s, f)); n++; } } catch { /* none */ }
        io.out(json ? JSON.stringify({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'reset', removed: n, ...(kept ? { kept: [BASELINE] } : {}) }) : `Removed ${n} artifact(s) from ${dir}.${kept ? ` Kept ${BASELINE}; delete it yourself or replace it with prefix-baseline --force.` : ''}`);
        return EXIT.ok;
      }
      case undefined: case 'help':
        io.out(HELP);
        return EXIT.ok;
      default:
        io.err(`Unknown command "${previewValue(null, cmd)}".`);
        io.out(HELP);
        return EXIT.usage;
    }
  } catch (e: any) {
    io.err(e?.code === 'ENOENT' ? `No artifact found (${e.path}). Run the app with Crosshairs enabled and flush first.` : `crosshairs: ${previewValue(null, String(e?.message ?? e))}`);
    return EXIT.notFound;
  }
}
