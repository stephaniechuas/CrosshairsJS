import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { previewValue, sortKeys, exportArtifacts, CLI_SCHEMA_VERSION, RUNTIME_VERSION, type ExportFilter, type Snapshot, type Incident, type TrailEvent, type CrosshairsManifest, type HostPolicy } from '@crosshairsjs/runtime';
import { explainIncident, explainCards, formatExplain, formatCards, findManifests, findManifestFiles } from './explain.js';
import { manifestWrite, fmtManifestWrite, ManifestWriteError } from './manifest-write.js';
import { permissions, fmtPermissions, PermissionsError, retentionDays, permissionRequests, fmtPermissionRequests, REQUEST_STATES, decide, fmtDecide, type RequestState } from './permissions.js';
import { loadArtifact, loadStore, clean, type LoadedSnapshot } from './store.js';
import { report, compliance, coverageFor, journey, incidents, diff, map, tail, status, manifestCheck, scenario } from './fleet.js';
import { fmtReport, fmtCompliance, fmtCoverage, fmtJourney, fmtScenario, fmtIncidents, fmtDiff, fmtMap, fmtTail, fmtStatus, fmtManifestCheck, ticketFromRow, ticketFromExplain, fmtTicket } from './format.js';
import { init, doctor, fmtInit, fmtDoctor } from './onboarding.js';
import { dashboardData, renderDashboard, renderMfeDashboard } from './dashboard.js';
import { mfeView, knownMfes, fmtMfeView, loadIgnore, ignoreAdd, ignoreList, fmtIgnoreList, checkExpires } from './mfe.js';
import { IgnoreFileError, IGNORE_FILE, FLEET_SCOPE, type IgnoreFile } from '@crosshairsjs/runtime';
import { requestArtifacts, parseHeaders } from './request.js';
export * from './explain.js';
export * from './fleet.js';
export { loadStore, loadArtifact, clean, scopeOf, type Store } from './store.js';
export { ticketFromRow, ticketFromExplain, fmtTicket } from './format.js';
export { init, doctor } from './onboarding.js';
export { dashboardData, renderDashboard, renderMfeDashboard } from './dashboard.js';
export { mfeView, knownMfes, loadIgnore, ignoreAdd, ignoreList, type MfeViewResult, type MfeItem } from './mfe.js';
export { requestArtifacts, parseHeaders } from './request.js';
export { permissions, declaredGlobals, archivedGlobals, droppedGlobals, dormantGrants, retention, permissionRequests, decide, type PermissionsResult, type DecideResult, type RequestsResult, type RequestRow, type RequestState } from './permissions.js';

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
  report --scenario <id> [--run R] [--all]
                                  One test scenario across runs: in how many runs each finding appeared,
                                  on the first attempt or only on a retry (tags from @crosshairsjs/playwright)
  compliance                      Adoption: unstamped or stale remotes, missing manifests, partial surfaces
  incidents [--writer M] [--victim M] [--status S] [--journey J]
                                  Incident list; --writer M = incidents where M was the writer
  journey <journeyId>             Everything recorded under one journeyId, across sessions
  diff <a.json> <b.json>          Snapshot diff: new writers, violations new in b or not seen in b, new remotes
  status [--session <id>]         Collector health report (start and latest) and registries
  dashboard [--out file.html]     Static read-only fleet dashboard (same data as report/compliance/incidents);
                                  MFE names link to each manifest's repository (--manifests dir);
                                  --ignore <file> hides the platform's ignored findings (scope "fleet")
MFE teams
  check --mfe M [--ignore file] [--no-ignore]
                                  What M has to fix, cross-team red and amber, drift, approvals, health.
                                  Exit 4 only for M's own yellow or red findings or manifest drift
  dashboard --mfe M [--out file.html] [--ignore file]
                                  The same, as a static page with "Ignore selected"
  ignore add <fp>... [--mfe M] [--reason "..."] [--expires YYYY-MM-DD] [--ignore file]
                                  Note findings in crosshairs.ignore.json (red needs a reason)
  ignore list [--mfe M] [--ignore file]
                                  Each entry and whether it still hides its finding
  manifest --check [--mfe M]      Do observed reads/writes match approved.read/write? (exit 4 if not, or if a request has no reason)
  manifest --check --write --mfe M
                                  Opt-in: add M's undeclared reads/writes to its manifest with an empty reason each,
                                  and print the diff; exit 4 until the team writes every reason.
                                  An archived global is restored instead of requested again
                                  (--host-policy file sets the retention window)
  permissions list [--mfe M] [--state S] [--host-policy file]
                                  Every window global the remotes request, with its state under the host policy:
                                  pending, partial, approved, host-allowed, denied, revoked, no-justification
                                  (unknown without --host-policy). --state pending lists what waits for the host
  permissions approve <key> --mfe M --host-policy file [--access A] [--ref <repository>@<sha>] [--ticket-ref ID]
                                  Platform team: write an approved grant for M's request into the host policy JSON,
                                  pinned to a commit SHA (--ref, else the request's repoRef); --ticket-ref records the
                                  decision's ticket (e.g. PLAT-123) as ticketRef
  permissions deny <key> --mfe M --host-policy file [--access A] [--ticket-ref ID]
                                  Write a denial (revoked where an approval stood) into the host policy JSON
  permissions archive <key> --mfe M [--base ref]
                                  Move a window global M no longer needs into globals.archived, dated
  permissions restore <key> --mfe M [--host-policy file]
                                  Put an archived global back exactly, within the retention window (90 days)
  permissions prune --mfe M [--host-policy file]
                                  Delete archived globals past the retention window
  init --mfe M --team T [--repository URL] [--host] [--force]
                                  Scaffold crosshairs.manifest.json and print the build plugin setup
  doctor [--mfe M] [--dist dir] [--base ref] [--host-policy file]
                                  Verify manifest, stamps in the build output and plugin version (exit 4 on failure),
                                  archived globals, globals dropped since the base branch, dormant host grants
Workflow helpers
  request --from <sink URL> [--header "Name: value"]...
                                  Copy the artifacts a sink serves into --dir for offline queries.
                                  CROSSHAIRS_TOKEN, if set, is sent as "Authorization: Bearer <token>"
                                  --header @file reads one header per line. Headers need https (or localhost)
  reset [--yes]                   Delete the artifacts in --dir
  artifacts [--mfe M] [--since-epoch N] [--route-epoch N] [--fingerprint F] [--limit N]
                                  Stage 1 incident artifacts (artifact.schema.json), redacted and ordered by fingerprint

Options: --dir <path> (default ./.crosshairs)  --json (cliSchemaVersion ${CLI_SCHEMA_VERSION})  --manifests <dir> (default .)
         --strict (exit 5 when the evidence is degraded)  --no-also-affected
Exit codes: 0 ok · 1 no artifact · 2 usage or confirmation needed · 3 causality unknown · 4 check failed · 5 degraded (--strict)`;

/** File name for an MFE's page: its id with unsafe characters replaced, plus a short hash when anything was replaced. */
const pageName = (m: string) => { const safe = m.replace(/[^A-Za-z0-9._-]/g, '_'); return safe === m ? m : `${safe}-${createHash('sha1').update(m).digest('hex').slice(0, 6)}`; };

const VALUE_FLAGS = ['since-epoch', 'route-epoch', 'fingerprint', 'limit', 'depth', 'dir', 'manifests', 'writer', 'victim', 'team', 'rule', 'status', 'journey', 'session', 'out', 'mfe', 'dist', 'from', 'header', 'n', 'scenario', 'run', 'repository', 'ignore', 'reason', 'expires', 'base', 'host-policy', 'state', 'ref', 'access', 'ticket-ref'];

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
      // A value flag never takes the next --flag as its value (`--mfe --dir x` leaves --mfe empty).
      const val = v !== undefined ? v : VALUE_FLAGS.includes(k) ? (argv[i + 1]?.startsWith('--') ? undefined : argv[++i]) : true;
      flags.set(k, val as string | true);
      if (typeof val === 'string') multi.set(k, [...(multi.get(k) ?? []), val]);
    } else pos.push(a);
  }
  // A value flag given with no value (`--mfe=`, `--ignore --json`) is a usage error, never a silent default.
  const empty = VALUE_FLAGS.filter((k) => flags.has(k) && !(typeof flags.get(k) === 'string' && (flags.get(k) as string).trim()));
  if (empty.length) { io.err(`--${empty[0]} needs a value`); return EXIT.usage; }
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
  // --host-policy: the host's policy JSON (the object it passes to boot({ hostPolicy })), for retention and dormant grants.
  const hostPolicyFile = async (): Promise<HostPolicy | null | number> => {
    const f = str('host-policy');
    if (!f) return null;
    try { const p = JSON.parse((await readFile(resolve(f), 'utf8')).replace(/^\uFEFF/, '')); if (p && typeof p === 'object' && !Array.isArray(p)) return p as HostPolicy; io.err(`${f} is not a host policy object.`); return EXIT.usage; }
    catch (e: any) { io.err(e?.code === 'ENOENT' ? `No host policy file at ${f}.` : `${f} is not valid JSON.`); return e?.code === 'ENOENT' ? EXIT.notFound : EXIT.usage; }
  };
  const strictExit = (degraded: boolean) => (flags.has('strict') && degraded ? EXIT.degraded : EXIT.ok);
  // check --mfe and dashboard --mfe: the MFE view, or an exit code when it can't be built.
  const mfeFor = async (store: Awaited<ReturnType<typeof loadStore>>, manifests: CrosshairsManifest[]) => {
    const m = str('mfe');
    if (!m) { io.err('usage: crosshairs check --mfe <id> [--ignore file] [--no-ignore] [--strict]'); return EXIT.usage; }
    if (flags.has('ignore') && flags.has('no-ignore')) { io.err('--ignore and --no-ignore cannot be used together'); return EXIT.usage; }
    if (!store.sessions.length) { io.err(`No artifacts in ${dir}. Flush from the app, or copy them from a sink with crosshairs request.`); return EXIT.notFound; }
    const known = knownMfes(store, manifests);
    if (!known.includes(m)) { io.err(`No MFE ${m} in these artifacts or manifests. Known: ${known.join(', ') || 'none'}.`); return EXIT.usage; }
    let ignore: IgnoreFile | null = null; let file: string | null = null;
    if (!flags.has('no-ignore')) {
      file = resolve(str('ignore') ?? IGNORE_FILE);
      ignore = await loadIgnore(file);
      if (!ignore && str('ignore')) { io.err(`No ignore file at ${file}.`); return EXIT.notFound; }
      if (ignore && ignore.scope !== m) {
        // An explicit file for another scope is a mistake; the default file belongs to someone else, so it is left out.
        if (str('ignore')) { io.err(`${file} is for ${ignore.scope}, not ${m}. Pass --ignore with ${m}'s file, or --no-ignore.`); return EXIT.usage; }
        io.err(`Note: ${file} is for ${ignore.scope}, not ${m}, so nothing is hidden. Pass --ignore with ${m}'s file.`);
        ignore = null;
      }
      if (!ignore) file = null;
    }
    return mfeView(store, manifests, m, { ignore, ignoreFile: file });
  };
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
        const sc = str('scenario');
        if (flags.has('scenario') || flags.has('run')) {
          if (!sc) { io.err('usage: crosshairs report --scenario <id> [--run <runId>]'); return EXIT.usage; }
          const r = scenario(store, sc, { run: str('run'), all: flags.has('all') });
          print(r, fmtScenario(r));
          return r.sessions ? EXIT.ok : EXIT.notFound;
        }
        const r = report(store, { all: flags.has('all'), writer: str('writer'), team: str('team'), rule: str('rule') });
        if (flags.has('ticket')) { const ts = r.rows.filter((x) => !x.pendingApproval && (x.card !== 'info' || flags.has('all'))).map(ticketFromRow); print({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'ticket', tickets: ts }, ts.map(fmtTicket).join('\n\n---\n\n') || 'No findings to ticket.'); }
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
      case 'diff': {
        if (!arg || !arg2) { io.err('usage: crosshairs diff <a.json> <b.json>  (snapshot files, e.g. before and after a fix)'); return EXIT.usage; }
        const a = await loadArtifact<Snapshot>(resolve(arg), 'latest'); const b = await loadArtifact<Snapshot>(resolve(arg2), 'latest');
        if (!a || !b) { io.err('both arguments must be valid latest.json snapshots'); return EXIT.usage; }
        const r = diff(a.value, b.value);
        print(r, fmtDiff(r));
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
        const manifests = await findManifests(resolve(str('manifests') ?? '.'));
        if (flags.has('mfe')) {
          const v = await mfeFor(store, manifests);
          if (typeof v === 'number') return v;
          const out = resolve(str('out') ?? join(dir, `dashboard-${pageName(v.mfe)}.html`));
          await writeFile(out, renderMfeDashboard(v, { dir, manifests: resolve(str('manifests') ?? '.'), ignore: v.ignore.file }));
          print({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'dashboard-written', file: out, sessions: store.sessions.length, incidents: store.incidents.length }, `Wrote ${out} (${v.mfe}: ${v.failing.length} of yours to fix, ${v.crossTeam.length} cross-team, ${v.ignore.hiddenCount} ignored).`);
          return EXIT.ok;
        }
        // The fleet view reads only an ignore file it is given, and only one with scope "fleet".
        let ignore: IgnoreFile | null = null;
        if (str('ignore')) {
          ignore = await loadIgnore(resolve(str('ignore')!));
          if (!ignore) { io.err(`No ignore file at ${resolve(str('ignore')!)}.`); return EXIT.notFound; }
          if (ignore.scope !== FLEET_SCOPE) { io.err(`The fleet view only reads an ignore file with scope "${FLEET_SCOPE}"; ${str('ignore')} is for ${ignore.scope}.`); return EXIT.usage; }
        }
        const out = resolve(str('out') ?? join(dir, 'dashboard.html'));
        const data = dashboardData(store, out.startsWith(dir) ? '' : `${dir}/`, manifests, { ignore, ignoreFile: str('ignore') });
        await writeFile(out, renderDashboard(data, { dir, manifests: resolve(str('manifests') ?? '.'), ignore: str('ignore') ? resolve(str('ignore')!) : null }));
        print({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'dashboard-written', file: out, sessions: store.sessions.length, incidents: store.incidents.length }, `Wrote ${out} (${store.sessions.length} session(s), ${store.incidents.length} incident(s)).`);
        return EXIT.ok;
      }
      case 'check': {
        const store = await loadStore(dir);
        const v = await mfeFor(store, await findManifests(resolve(str('manifests') ?? '.')));
        if (typeof v === 'number') return v;
        // An MFE the manifests name but no session loaded has no evidence: never a pass.
        if (!v.health.sessionsSeen) { io.err(`No session in ${dir} loaded ${v.mfe}, so there is nothing to check yet.`); return EXIT.notFound; }
        print(v, fmtMfeView(v));
        if (!v.ok) return EXIT.checkFailed;
        return strictExit(v.scope.degradedSessions > 0 || v.scope.problems.length > 0);
      }
      case 'ignore': {
        const sub = arg;
        if (sub !== 'add' && sub !== 'list') { io.err('usage: crosshairs ignore add <fp>... [--mfe M] [--reason "..."] [--expires YYYY-MM-DD] | ignore list [--mfe M]'); return EXIT.usage; }
        const scope = str('mfe') ?? FLEET_SCOPE;
        const file = resolve(str('ignore') ?? IGNORE_FILE);
        const store = await loadStore(dir);
        const manifests = await findManifests(resolve(str('manifests') ?? '.'));
        // The level each fingerprint shows at now: from the MFE view for --mfe, from report for the fleet.
        const levels = new Map<string, string>();
        if (scope === FLEET_SCOPE) for (const r of report(store).rows) levels.set(r.fingerprint, r.card);
        else { const vw = mfeView(store, manifests, scope); for (const i of [...vw.yours, ...vw.crossTeam, ...vw.needsTriage]) levels.set(i.fingerprint, i.level); }
        if (sub === 'list') {
          const ig = await loadIgnore(file);
          if (!ig) { io.err(`No ignore file at ${file}.`); return EXIT.notFound; }
          if (ig.scope !== scope) { io.err(`${file} is for ${ig.scope}, not ${scope}.`); return EXIT.usage; }
          const r = ignoreList(file, ig, (fp) => levels.get(fp) ?? null);
          print(r, fmtIgnoreList(r));
          return EXIT.ok;
        }
        const fps = pos.slice(2);
        if (!fps.length) { io.err('usage: crosshairs ignore add <fp>... (fingerprints from check --mfe or the dashboard)'); return EXIT.usage; }
        const bad = checkExpires(str('expires'));
        if (bad) { io.err(bad); return EXIT.usage; }
        const missing = fps.filter((f) => !levels.has(f));
        if (missing.length) { io.err(`Not in these artifacts${scope === FLEET_SCOPE ? '' : ` for ${scope}`}: ${missing.join(', ')}. Manifest drift can't be ignored; fix the manifest.`); return EXIT.notFound; }
        const reds = fps.filter((f) => levels.get(f) === 'red');
        if (reds.length && !str('reason')?.trim()) { io.err(`A red item needs a reason: ${reds.join(', ')}. Add --reason "...".`); return EXIT.usage; }
        const r = await ignoreAdd(file, scope, fps.map((f) => ({ fingerprint: f, level: levels.get(f) as any })), { reason: str('reason')?.trim(), expires: str('expires') });
        print(r, `${file}: ${r.added.length} entr(ies) written${r.renewed.length ? ` (${r.renewed.length} renewed)` : ''}, ${r.entries} in total. Commit it with the change.`);
        return EXIT.ok;
      }
      case 'manifest': {
        if (!flags.has('check') && !flags.has('write')) { io.err('usage: crosshairs manifest --check [--mfe M] [--write] [--manifests dir]'); return EXIT.usage; }
        if (flags.has('write') && !str('mfe')) { io.err('manifest --write needs --mfe <id>: it edits one MFE\'s own manifest'); return EXIT.usage; }
        const store = await loadStore(dir);
        if (!store.sessions.length) { io.err(`No artifacts in ${dir} to check against.`); return EXIT.notFound; }
        if (flags.has('write')) {
          try {
            const hp = await hostPolicyFile();
            if (typeof hp === 'number') return hp;
            const w = await manifestWrite(store, await findManifestFiles(resolve(str('manifests') ?? '.')), str('mfe')!, process.cwd(), { days: retentionDays(hp) });
            print(w, fmtManifestWrite(w));
            return w.ok ? EXIT.ok : EXIT.checkFailed;
          } catch (e) {
            if (e instanceof ManifestWriteError) { io.err(e.message); return e.code === 'usage' ? EXIT.usage : EXIT.notFound; }
            throw e;
          }
        }
        const manifests: CrosshairsManifest[] = await findManifests(resolve(str('manifests') ?? '.'));
        const r = manifestCheck(store, manifests, str('mfe'));
        print(r, fmtManifestCheck(r));
        return r.ok && r.manifests.length ? EXIT.ok : EXIT.checkFailed;
      }
      case 'permissions': {
        const sub = arg;
        if (sub === 'list') {
          const st = str('state');
          if (st && !(REQUEST_STATES as readonly string[]).includes(st)) { io.err(`--state must be one of ${REQUEST_STATES.join(', ')}`); return EXIT.usage; }
          if (arg2) { io.err('usage: crosshairs permissions list [--mfe M] [--state pending] [--manifests dir] [--host-policy file]'); return EXIT.usage; }
          const hp = await hostPolicyFile();
          if (typeof hp === 'number') return hp;
          const r = permissionRequests(await findManifestFiles(resolve(str('manifests') ?? '.')), { policy: hp, policyFile: str('host-policy'), mfe: str('mfe'), state: st as RequestState | undefined });
          print(r, fmtPermissionRequests(r));
          return EXIT.ok;
        }
        if (sub === 'approve' || sub === 'deny') {
          const acc = str('access');
          if (!arg2 || !str('mfe') || !str('host-policy') || (acc && !['read', 'write', 'readwrite'].includes(acc))) { io.err(`usage: crosshairs permissions ${sub} <key> --mfe M --host-policy file [--access read|write|readwrite]${sub === 'approve' ? ' [--ref <repository>@<commit SHA>]' : ''} [--ticket-ref ID] [--manifests dir]`); return EXIT.usage; }
          try {
            const r = await decide(sub, { files: await findManifestFiles(resolve(str('manifests') ?? '.')), mfe: str('mfe')!, key: arg2, policyFile: resolve(str('host-policy')!), access: acc as 'read' | undefined, ref: str('ref'), ticket: str('ticket-ref') });
            print(r, fmtDecide(r));
            return EXIT.ok;
          } catch (e) {
            if (e instanceof PermissionsError) { io.err(e.message); return e.code === 'usage' ? EXIT.usage : EXIT.notFound; }
            throw e;
          }
        }
        if (!['archive', 'restore', 'prune'].includes(sub ?? '') || !str('mfe') || (sub !== 'prune' && !arg2)) { io.err('usage: crosshairs permissions list [--mfe M] [--state S] | permissions approve|deny <key> --mfe M --host-policy file | permissions archive|restore <key> --mfe M [--manifests dir] [--base ref] [--host-policy file] | permissions prune --mfe M'); return EXIT.usage; }
        const hp = await hostPolicyFile();
        if (typeof hp === 'number') return hp;
        try {
          const r = await permissions(sub as 'archive', { files: await findManifestFiles(resolve(str('manifests') ?? '.')), mfe: str('mfe')!, key: arg2, base: str('base'), days: retentionDays(hp) });
          print(r, fmtPermissions(r));
          return EXIT.ok;
        } catch (e) {
          if (e instanceof PermissionsError) { io.err(e.message); return e.code === 'usage' ? EXIT.usage : EXIT.notFound; }
          throw e;
        }
      }
      case 'init': {
        if (!str('mfe') || !str('team')) { io.err('usage: crosshairs init --mfe <id> --team <ownerTeam> [--repository URL] [--host] [--force] [--manifests dir]'); return EXIT.usage; }
        if (!/^[A-Za-z0-9@/._-]{1,80}$/.test(str('mfe')!)) { io.err('--mfe must be letters, digits, @ / . _ -'); return EXIT.usage; }
        const r = await init({ mfe: str('mfe')!, team: str('team')!, dir: resolve(str('manifests') ?? '.'), force: flags.has('force'), host: flags.has('host'), repository: str('repository') });
        print(r, fmtInit(r));
        return r.created ? EXIT.ok : EXIT.usage;
      }
      case 'doctor': {
        const store = await loadStore(dir).catch(() => null);
        const hp = await hostPolicyFile();
        if (typeof hp === 'number') return hp;
        const r = await doctor({ manifestsDir: resolve(str('manifests') ?? '.'), mfe: str('mfe'), dist: str('dist') ? resolve(str('dist')!) : undefined, store, runtimeVersion: RUNTIME_VERSION, base: str('base'), hostPolicy: hp });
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
        for (const f of await readdir(dir)) if (f.endsWith('.json') || /^dashboard(-[A-Za-z0-9._-]+)?\.html$/.test(f)) { await rm(join(dir, f)); n++; }
        try { for (const f of await readdir(join(dir, 'incidents'))) if (f.endsWith('.json')) { await rm(join(dir, 'incidents', f)); n++; } } catch { /* none */ }
        try { for (const s of await readdir(join(dir, 'sessions'))) for (const f of await readdir(join(dir, 'sessions', s))) if (f.endsWith('.json') || f.endsWith('.jsonl')) { await rm(join(dir, 'sessions', s, f)); n++; } } catch { /* none */ }
        io.out(json ? JSON.stringify({ cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'reset', removed: n }) : `Removed ${n} artifact(s) from ${dir}.`);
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
    if (e instanceof IgnoreFileError) { io.err(e.message); return EXIT.usage; }
    io.err(e?.code === 'ENOENT' ? `No artifact found (${e.path}). Run the app with Crosshairs enabled and flush first.` : `crosshairs: ${previewValue(null, String(e?.message ?? e))}`);
    return EXIT.notFound;
  }
}
