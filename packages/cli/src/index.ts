import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { redactArtifact, previewValue, isSensitiveKey, sortKeys, type Snapshot, type Incident, type TrailEvent } from '@crosshairsjs/runtime';
import { explainIncident, explainCards, formatExplain, formatCards, findManifests } from './explain.js';
export * from './explain.js';

/** Every value printed by the CLI goes through the same redaction as the browser (last line of defense). */
function clean<T>(v: T): T {
  const out = redactArtifact(v) as any;
  const fix = (e: any) => { if (e && typeof e.resource === 'string' && isSensitiveKey(e.resource)) { if ('before' in e) e.before = '[REDACTED]'; if ('after' in e) e.after = '[REDACTED]'; } };
  for (const e of out?.trail ?? []) fix(e);
  for (const l of Object.values(out?.governanceViolationsByResource ?? {})) for (const x of l as any[]) fix(x);
  return out;
}

async function loadJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

export interface ImpactNode { id: string; kind: 'resource' | 'function' | 'mfe'; depth: number; via: string; relation: string; helper?: boolean }
export const MAX_IMPACT_DEPTH = 6;
/** A function that reads this many distinct resources is a shared helper (e.g. readJson): shown once, not expanded. */
export const HELPER_READS = 3;
export interface ImpactResult {
  cliSchemaVersion: 1;
  target: string;
  matched: string[];
  depth: number;
  requestedDepth: number;
  ownership: boolean;
  nodes: ImpactNode[];
  violations: Array<{ resource: string; card: string; rule: string; mfe: string | null; ownerTeam: string | null; offendingSymbol: string | null; seq: number }>;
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
    .flatMap(([res, list]) => list.map((v) => ({ resource: res, card: v.card, rule: v.rule, mfe: v.mfe, ownerTeam: v.ownerTeam, offendingSymbol: v.offendingSymbol, seq: v.seq })));
  const lastWriters: ImpactResult['lastWriters'] = {};
  for (const id of ids) if (snap.lastWriterByResource[id]) lastWriters[id] = snap.lastWriterByResource[id].map((w) => ({ mfe: w.mfe, seq: w.seq, subKey: w.subKey }));
  return clean({ cliSchemaVersion: 1, target, matched, depth, requestedDepth: opts.requestedDepth ?? depth, ownership, nodes: [...seen.values()].sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id)), violations, lastWriters, coverage: snap.coverage });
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
  L.push(`  source=${inc.error.source} mfe=${inc.error.mfe ?? '?'} fn=${inc.error.offendingSymbol ?? '?'} component=${inc.error.callingComponent ?? 'null'} (${inc.error.attributionConfidence})`);
  L.push(`  causalityStatus=${inc.causalityStatus} card=${inc.card ?? 'none'} enforceable=${inc.enforceable}`);
  const r = inc.causalRecord;
  if (r) {
    L.push(`  ${r.relation === 'consumed' ? 'CONFIRMED' : 'CORRELATED'}: ${r.writer.mfe ?? '?'} (${r.writer.ownerTeam ?? '?'}, build ${r.writer.buildId ?? '?'}) ${r.writer.rule} on ${r.resource}`);
    L.push(`    writer fn ${r.writer.offendingSymbol ?? '?'} in ${r.writer.enclosingComponent ?? '?'} at seq ${r.writer.seq}`);
    L.push(`    victim ${r.victim.mfe ?? '?'} journey ${r.victim.journey ?? '?'}${r.victim.readSeq ? ` read at seq ${r.victim.readSeq}` : ' (no proven read)'}`);
  }
  L.push('', '  Last events before freeze:');
  for (const e of inc.trail.slice(-12)) L.push(`    #${e.seq} ${e.kind}.${e.op} ${e.resource ?? ''} mfe=${e.mfe ?? '?'}${e.card ? ` [${e.card}:${e.rule}]` : ''}${e.after ? ` after=${e.after}` : ''}`);
  L.push('', `  Coverage: ${coverageLine(inc.coverage)}`);
  return L.join('\n');
}

const HELP = `crosshairs <command>

  impact <target> [--depth N] [--no-ownership]
                                  Seam graph around a resource id, function id, or MFE (default depth 2, max 6)
  incident [latest|<id>]          Frozen first-error incident with causality status
  explain [latest|<id>]           Why the incident happened, who caused it, who broke, and what to change
  explain --cards                 Explain the current Yellow and Info cards in latest.json (no incident needed)
  reset [--yes]                   Delete .crosshairs/*.json artifacts (dev only)

Options: --dir <path> (default ./.crosshairs)  --json (cliSchemaVersion 1)
         --manifests <dir> (where to look for crosshairs.manifest.json, default .)  --no-also-affected`;

export async function main(argv: string[], io: { out: (s: string) => void; err: (s: string) => void } = { out: (s) => process.stdout.write(s + '\n'), err: (s) => process.stderr.write(s + '\n') }): Promise<number> {
  const flags = new Map<string, string | true>();
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const [k, v] = a.slice(2).split('='); if (v !== undefined) flags.set(k, v); else if (['depth', 'dir', 'manifests'].includes(k)) flags.set(k, argv[++i]); else flags.set(k, true); }
    else pos.push(a);
  }
  const dir = resolve(String(flags.get('dir') ?? '.crosshairs'));
  const json = flags.has('json');
  const [cmd, arg] = pos;
  try {
    if (cmd === 'impact') {
      if (!arg) { io.err('usage: crosshairs impact <target> [--depth N]'); return 2; }
      const requested = Math.max(0, Number(flags.get('depth') ?? 2) || 0);
      const depth = Math.min(MAX_IMPACT_DEPTH, requested);
      const snap = await loadJson<Snapshot>(join(dir, 'latest.json'));
      const r = impact(snap, arg, depth, { ownership: !flags.has('no-ownership'), requestedDepth: requested });
      io.out(json ? JSON.stringify(sortKeys(r), null, 2) : fmtImpact(r));
      return r.matched.length ? 0 : 1;
    }
    if (cmd === 'incident') {
      const which = !arg || arg === 'latest' ? join(dir, 'incident-latest.json') : join(dir, 'incidents', `${arg.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
      const inc = clean(await loadJson<Incident>(which));
      io.out(json ? JSON.stringify(sortKeys({ cliSchemaVersion: 1, ...inc }), null, 2) : fmtIncident(inc));
      return 0;
    }
    if (cmd === 'explain') {
      const manifests = await findManifests(resolve(String(flags.get('manifests') ?? '.')));
      const snap = await loadJson<Snapshot>(join(dir, 'latest.json')).catch(() => null);
      if (flags.has('cards')) {
        if (!snap) { io.err(`No latest.json in ${dir}. Run the app with Crosshairs enabled and flush first.`); return 1; }
        const r = clean(explainCards(clean(snap), { manifests }));
        io.out(json ? JSON.stringify(sortKeys(r), null, 2) : formatCards(r));
        return 0;
      }
      const which = !arg || arg === 'latest' ? join(dir, 'incident-latest.json') : join(dir, 'incidents', `${arg.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
      const inc = clean(await loadJson<Incident>(which));
      const r = clean(explainIncident(inc, { snapshot: snap ? clean(snap) : null, manifests }));
      io.out(json ? JSON.stringify(sortKeys(r), null, 2) : formatExplain(r, { alsoAffected: !flags.has('no-also-affected') }));
      return r.causalityStatus === 'unknown' ? 3 : 0;
    }
    if (cmd === 'reset') {
      if (!flags.has('yes')) { io.err(`This deletes the JSON artifacts in ${dir}. Re-run with --yes.`); return 2; }
      let n = 0;
      try { await stat(dir); } catch { io.out('Nothing to reset.'); return 0; }
      for (const f of await readdir(dir)) if (f.endsWith('.json')) { await rm(join(dir, f)); n++; }
      try { for (const f of await readdir(join(dir, 'incidents'))) if (f.endsWith('.json')) { await rm(join(dir, 'incidents', f)); n++; } } catch { /* none */ }
      io.out(json ? JSON.stringify({ cliSchemaVersion: 1, removed: n }) : `Removed ${n} artifact(s) from ${dir}.`);
      return 0;
    }
    io.out(HELP);
    return cmd ? 2 : 0;
  } catch (e: any) {
    io.err(e?.code === 'ENOENT' ? `No artifact found (${e.path}). Run the app with Crosshairs enabled and flush first.` : `crosshairs: ${previewValue(null, String(e?.message ?? e))}`);
    return 1;
  }
}
