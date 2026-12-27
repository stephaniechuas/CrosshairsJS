import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CLI_SCHEMA_VERSION, type Snapshot, type Incident, type Violation, type CrosshairsManifest, type Coverage, type TrailEvent, type Envelope } from '@crosshairsjs/runtime';
import { shq } from './permissions.js';

/**
 * `crosshairs explain`: a deterministic, template-based root-cause explanation of one frozen incident,
 * or of the current governance cards. No LLM, no network, no source files: every sentence is filled
 * from the incident, latest.json and any crosshairs.manifest.json files found on disk.
 */

export interface ExplainParty {
  mfe: string | null;
  ownerTeam: string | null;
  symbol: string | null;
  file: string | null;
  line: number | null;
  attributionConfidence: string | null;
}
export interface ExplainWriter extends ExplainParty {
  buildId: string | null;
  card: 'yellow' | 'info' | 'red';
  rule: string;
  resource: string;
  subKey: string | null;
  before: string | null;
  after: string | null;
}
export interface ExplainVictim extends ExplainParty {
  error: { name: string; message: string; source: string };
}
export interface ShapeChange { subKey: string | null; from: string; to: string }
export interface ExplainFix { owner: string | null; kind: 'primary' | 'hardening'; rule: string; pattern: string; text: string; diff: string[] }
export interface ExplainResult {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION;
  kind: 'explain';
  envelope: Envelope;
  incidentId: string;
  fingerprint: string;
  causalityStatus: 'confirmed' | 'correlated' | 'unknown';
  summary: string[];
  writer: ExplainWriter | null;
  victim: ExplainVictim;
  shapeChange: ShapeChange | null;
  fixes: ExplainFix[];
  alsoAffected: Array<{ mfe: string | null; symbol: string }>;
  lastEvents: string[];
  coverage: Coverage;
  limitations: string[];
}
export interface CardExplanation {
  card: 'yellow' | 'info';
  rule: string;
  resource: string;
  mfe: string | null;
  ownerTeam: string | null;
  symbol: string | null;
  file: string | null;
  line: number | null;
  attributionConfidence: string;
  summary: string;
  fingerprint: string | null;
  fixes: ExplainFix[];
}
export interface ExplainCardsResult {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION;
  kind: 'explain-cards';
  envelope: Envelope;
  cards: CardExplanation[];
  omitted: number;
  coverage: Coverage;
}

export interface ExplainContext { snapshot?: Snapshot | null; manifests?: CrosshairsManifest[] }

// ------------------------------------------------------------------ wording helpers

/** Plain-language name for a canonical resource id. */
export function describeResource(resource: string): string {
  const parts = resource.split('::');
  switch (parts[0]) {
    case 'storage': return `${parts[1] === 'session' ? 'sessionStorage' : 'localStorage'} key "${parts.slice(2).join('::')}"`;
    case 'cache': return `cache "${parts[1]}" entry ${parts.slice(2).join('::')}`;
    case 'win': return `window.${parts.slice(1).join('::')}`;
    case 'css-var': return `CSS variable ${parts.slice(1).join('::')}`;
    case 'css-class': return `"${parts[2]}" on ${parts[1]}`;
    case 'css-rule': return `selector ${parts.slice(2).join('::')}`;
    case 'custom-event': return `event "${parts.slice(1).join('::')}"`;
    default: return resource;
  }
}

/** Symbol without its "<mfe>::<file>#" prefix: remote-react::src/Cart.tsx#Cart.savePrefsUsd -> Cart.savePrefsUsd */
function shortSymbol(symbol: string | null): string | null {
  if (!symbol) return null;
  const i = symbol.indexOf('#');
  return i >= 0 ? symbol.slice(i + 1) : symbol;
}

function where(p: { file: string | null; line: number | null; symbol: string | null; resource?: string }): string {
  const sym = shortSymbol(p.symbol);
  if (p.file && sym) return `${p.file}#${sym}${p.line != null ? `, function at line ${p.line}` : ''}`;
  if (sym) return sym;
  if (p.resource?.startsWith('css')) return '(stylesheet, no function on the stack)';
  return 'no wrapped function on the stack';
}

function who(mfe: string | null, team: string | null): string {
  if (!mfe) return 'an unattributed script';
  return team ? `${mfe} (${team})` : mfe;
}

function msBetween(a?: number, b?: number): string | null {
  if (typeof a !== 'number' || typeof b !== 'number') return null;
  const d = Math.round(b - a);
  if (d < 1) return 'less than 1 ms';
  return `${d} ms`;
}

// ------------------------------------------------------------------ shape change

const opaque = (s: string | null | undefined) => s == null || s.includes('[REDACTED]') || s.endsWith('…');

function parseMaybe(s: string): { ok: true; v: unknown } | { ok: false } {
  const t = s.trim();
  if (!/^[[{"]|^-?\d|^(true|false|null)$/.test(t)) return { ok: true, v: s };
  try { return { ok: true, v: JSON.parse(t) }; } catch { return { ok: true, v: s }; }
}

export function describeShape(v: unknown): string {
  if (v === undefined) return 'missing';
  if (v === null) return 'null';
  if (Array.isArray(v)) return `an array of ${v.length}`;
  if (typeof v === 'object') {
    const keys = Object.keys(v as object);
    return keys.length ? `an object with ${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''}` : 'an empty object';
  }
  if (typeof v === 'string') return `the string "${v.length > 24 ? v.slice(0, 23) + '…' : v}"`;
  return `the ${typeof v} ${String(v)}`;
}

const kindOf = (v: unknown) => (v === undefined ? 'missing' : v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/** Detects a change of type at `subKey` (or of the whole value) between two recorded previews. */
export function detectShapeChange(before: string | null | undefined, after: string | null | undefined, subKey?: string | null): ShapeChange | null {
  // A truncated preview can't be parsed reliably; a redacted one is fine as long as the compared part isn't redacted.
  if (before == null || after == null || before.endsWith('…') || after.endsWith('…')) return null;
  const b = parseMaybe(before); const a = parseMaybe(after);
  if (!b.ok || !a.ok) return null;
  const key = subKey && subKey !== '$' ? subKey : null;
  const pick = (v: unknown) => (key ? (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined) : v);
  const x = pick(b.v); const y = pick(a.v);
  if (JSON.stringify(x ?? null).includes('[REDACTED]') || JSON.stringify(y ?? null).includes('[REDACTED]')) return null;
  if (key && (b.v === null || typeof b.v !== 'object')) return null;
  if (kindOf(x) === kindOf(y)) return null;
  return { subKey: key, from: describeShape(x), to: describeShape(y) };
}

// ------------------------------------------------------------------ fix patterns

function writeCall(resource: string, value: string): string | null {
  const parts = resource.split('::');
  const v = value.length > 60 ? value.slice(0, 59) + '…' : value;
  if (parts[0] === 'storage') return `${parts[1] === 'session' ? 'sessionStorage' : 'localStorage'}.setItem('${parts.slice(2).join('::')}', '${v}')`;
  if (parts[0] === 'win') return `window.${parts[1]} = ${v}`;
  if (parts[0] === 'css-var') return `:root { ${parts[1]}: ${v}; }`;
  if (parts[0] === 'css-class') return `${parts[1]} { ${parts[2]}: ${v}; }`;
  if (parts[0] === 'cache') return `(await caches.open('${parts[1]}')).put('${parts.slice(2).join('::')}', response)`;
  return null;
}

/** A key the writer's own manifest approves, derived from its first exact-prefix write pattern for the same surface. */
function ownKeyFor(resource: string, manifest: CrosshairsManifest | undefined): string | null {
  if (!manifest) return null;
  const parts = resource.split('::');
  const surface = parts[0] === 'storage' ? `storage::${parts[1]}::` : parts[0] === 'css-var' ? 'css-var::' : parts[0] === 'cache' ? 'cache::' : parts[0] === 'win' ? 'win::' : null;
  if (!surface) return null;
  const name = parts[parts.length - 1];
  const leaf = name.split(/[:.]/).pop() || name;
  for (const p of manifest.approved?.write ?? []) {
    if (!p.startsWith(surface) || !p.endsWith('*')) continue;
    const prefix = p.slice(surface.length, -1);
    if (!prefix) continue;
    if (parts[0] === 'storage') return `${surface}${prefix}${leaf}`;
    if (parts[0] === 'css-var') return `css-var::${prefix}${leaf.replace(/^--/, '')}`;
  }
  return null;
}

function fixesFor(rule: string, x: {
  resource: string; mfe: string | null; team: string | null; victimTeam?: string | null; previousWriter?: string | null;
  subKey?: string | null; before?: string | null; after?: string | null; shape?: ShapeChange | null; selector?: string | null;
  manifest?: CrosshairsManifest; scopePrefix?: string | null; enclosingComponent?: string | null;
  previousScopePrefix?: string | null; hardening?: boolean;
}): ExplainFix[] {
  const res = describeResource(x.resource);
  const out: ExplainFix[] = [];
  const add = (kind: ExplainFix['kind'], owner: string | null, pattern: string, text: string, diff: string[] = []) => out.push({ owner, kind, rule, pattern, text, diff });
  const minus = x.after != null && !opaque(x.after) ? writeCall(x.resource, x.after) : null;
  const ownKey = ownKeyFor(x.resource, x.manifest);
  switch (rule) {
    case 'cross-mfe-clobber': {
      const shape = x.shape?.subKey ? `${x.shape.subKey} as ${x.shape.from}` : x.shape ? x.shape.from : null;
      add('primary', x.team, 'keep-shape',
        shape ? `Keep the shape ${x.previousWriter ?? 'the previous writer'} wrote: write ${shape}, not ${x.shape!.to}.`
              : `Keep the shape ${x.previousWriter ?? 'the previous writer'} wrote for ${x.subKey ? `"${x.subKey}" in ` : ''}${res}.`,
        minus && shape ? [`- ${minus}`, `+ ${writeCall(x.resource, `<same value with ${shape}>`)}`] : []);
      if (ownKey) add('primary', x.team, 'own-key', `Or keep ${x.mfe}'s value in its own ${describeResource(ownKey)} and stop writing ${res}.`,
        minus ? [`- ${minus}`, `+ ${writeCall(ownKey, x.after!)}`] : []);
      else add('primary', x.team, 'own-key', `Or keep ${x.mfe}'s value under a key its manifest approves for writing, and stop writing ${res}.`);
      if (x.hardening !== false) add('hardening', x.victimTeam ?? null, 'guard-read', x.shape?.subKey
        ? `Check that ${x.shape.subKey} is ${x.shape.from} before using it, and fall back when it isn't.`
        : `Check the type of the value read from ${res} before using it, and fall back when it isn't what you expect.`);
      break;
    }
    case 'undeclared-write':
      if (ownKey) add('primary', x.team, 'own-key', `Write ${x.mfe}'s value to its own ${describeResource(ownKey)} instead of ${res}.`,
        minus ? [`- ${minus}`, `+ ${writeCall(ownKey, x.after!)}`] : []);
      else add('primary', x.team, 'own-key', `Write to a key in ${x.mfe}'s approved namespace instead of ${res}.`);
      add('primary', x.team, 'declare', `Or, if ${x.mfe} must write ${res}, add "${x.resource}" to approved.write in its crosshairs.manifest.json and agree it with the team that owns it.`);
      break;
    case 'dormant-grant':
      add('primary', x.team, 'declare', `If ${x.mfe} still needs ${res}, declare it again: crosshairs permissions restore ${shq(x.resource.slice(5))} --mfe ${x.mfe}, or add it to globals in its crosshairs.manifest.json.`);
      add('primary', x.team, 'remove', `Otherwise remove the code that touches ${res}; the host can then drop the grant.`);
      break;
    case 'undeclared-read':
      add('primary', x.team, 'declare', `Add "${x.resource}" to approved.read in ${x.mfe}'s crosshairs.manifest.json, so the dependency is visible.`);
      add('primary', x.team, 'contract', `Or read the value through a shared contract the owning team publishes, so a change to ${res} can't silently break ${x.mfe}.`);
      break;
    case 'zombie-write':
      add('primary', x.team, 'cleanup', `Clear the timer, listener or subscription in the unmount path of ${x.enclosingComponent ?? 'the component that scheduled it'}.`);
      add('hardening', x.team, 'epoch-guard', 'Ignore callbacks that run after their component unmounted.');
      break;
    case 'secret-write':
      add('primary', x.team, 'remove', `Remove the write to ${res}. Keep tokens in memory or in an httpOnly cookie, never in shared storage or window.`);
      break;
    case 'css-var-collision': {
      const bare = (p?: string | null) => (p ?? '').replace(/^\./, '').replace(/-$/, '');
      const prefix = bare(x.scopePrefix);
      const prev = bare(x.previousScopePrefix);
      const name = x.resource.split('::')[1];
      if (prev && name.startsWith(`--${prev}-`)) {
        add('primary', x.team, 'own-var', `Stop redefining ${name}: it carries ${x.previousWriter ?? 'another MFE'}'s ${prev} prefix.${prefix ? ` Use a --${prefix}- variable of ${x.mfe}'s own.` : ''}`);
        if (x.hardening !== false) add('hardening', x.victimTeam ?? null, 'fallback', `Read ${name} with a fallback value, so a redefinition by another MFE is visible in review.`);
        break;
      }
      const renamed = prefix ? `--${prefix}-${name.replace(/^--/, '').replace(new RegExp(`^${prefix}-`), '')}` : null;
      add('primary', x.team, 'rename-var', renamed && renamed !== name
        ? `Rename ${x.mfe}'s variable to ${renamed} instead of redefining ${name} on :root.`
        : `Stop redefining ${name} on :root; set it on ${x.mfe}'s own root element instead.`,
        minus && renamed && renamed !== name ? [`- ${minus}`, `+ :root { ${renamed}: ${x.after}; }`] : []);
      if (x.hardening !== false) add('hardening', x.victimTeam ?? null, 'fallback', `Read ${name} with a fallback value, so a redefinition by another MFE is visible in review.`);
      break;
    }
    case 'css-class-collision': {
      const sel = x.resource.split('::')[1];
      add('primary', x.team, 'scope-selector', x.scopePrefix
        ? `Scope ${x.mfe}'s rule under its own ${x.scopePrefix} prefix so it can't restyle ${x.previousWriter ?? 'another MFE'}'s ${sel}.`
        : `Scope ${x.mfe}'s ${sel} rule to its own container so it can't restyle ${x.previousWriter ?? 'another MFE'}'s elements.`);
      if (x.hardening !== false) add('hardening', x.victimTeam ?? null, 'scope-selector', `Scope ${x.previousWriter ? `${x.previousWriter}'s` : 'the original'} ${sel} rule with its own prefix too.`);
      break;
    }
    case 'css-selector-bleed':
      add('primary', x.team, 'scope-selector', x.scopePrefix
        ? `Prefix the selector ${x.selector ?? ''} with ${x.mfe}'s ${x.scopePrefix} scope.`.replace('  ', ' ')
        : `Scope the selector ${x.selector ?? ''} to ${x.mfe}'s own container.`.replace('  ', ' '));
      break;
    case 'unstamped-remote':
      add('primary', x.team, 'adopt-plugin', `Add pluginCrosshairs() from @crosshairsjs/build-plugin to ${x.mfe}'s build and ship crosshairs.manifest.json (run npx crosshairs init, then npx crosshairs doctor).`);
      break;
    case 'event-cycle':
    case 'event-depth-exceeded':
      add('primary', x.team, 'break-cycle', `Stop dispatching ${res} again from its own handler chain.`);
      break;
    default:
      break;
  }
  return out;
}

/** A team-owned fix-pattern template from the writer's manifest (fixTemplates[rule]) comes first, as a location hint only. */
function withTemplate(m: CrosshairsManifest | undefined, rule: string, team: string | null, fixes: ExplainFix[]): ExplainFix[] {
  const t = m?.fixTemplates?.[rule];
  if (typeof t !== 'string' || !t.trim()) return fixes;
  return [{ owner: team, kind: 'primary', rule, pattern: 'team-template', text: t.trim().slice(0, 300), diff: [] }, ...fixes];
}

// ------------------------------------------------------------------ incident explanation

function manifestOf(ctx: ExplainContext, mfe: string | null): CrosshairsManifest | undefined {
  return mfe ? ctx.manifests?.find((m) => m.mfe === mfe) : undefined;
}
function teamOf(ctx: ExplainContext, mfe: string | null, fallback?: string | null): string | null {
  if (fallback) return fallback;
  if (!mfe) return null;
  return ctx.snapshot?.mfes?.[mfe]?.ownerTeam ?? manifestOf(ctx, mfe)?.ownerTeam ?? null;
}

function relevantLimitations(cov: Coverage, resource: string | null): string[] {
  const kw: Array<[RegExp, RegExp]> = [
    [/^storage::/, /Storage/], [/^cache::/, /Cache/], [/^win::/, /window globals/], [/^css/, /CSS|stylesheet|Shadow/],
  ];
  const out = new Set<string>();
  for (const [r, l] of kw) if (resource && r.test(resource)) for (const x of cov.limitations ?? []) if (l.test(x)) out.add(x);
  if (cov.asyncContext !== 'active') for (const x of cov.limitations ?? []) if (/async\/await/.test(x)) out.add(x);
  return [...out];
}

function eventLine(e: TrailEvent): string {
  return `#${e.seq} ${e.kind}.${e.op} ${e.resource ?? ''} mfe=${e.mfe ?? '?'}${e.card ? ` [${e.card}:${e.rule}]` : ''}`.replace(/\s+/g, ' ').trim();
}

export function explainIncident(inc: Incident, ctx: ExplainContext = {}): ExplainResult {
  const err = inc.error;
  const rec = inc.causalRecord;
  const victimMfe = rec?.victim.mfe ?? err.mfe;
  const victimTeam = teamOf(ctx, victimMfe, rec?.victim.ownerTeam ?? err.ownerTeam ?? null);
  const victim: ExplainVictim = {
    mfe: victimMfe, ownerTeam: victimTeam, symbol: err.offendingSymbol, file: err.offendingFile ?? null, line: err.offendingLine ?? null,
    attributionConfidence: err.attributionConfidence, error: { name: err.name, message: err.message, source: err.source },
  };
  const victimName = who(victimMfe, victimTeam);
  const status = inc.causalityStatus;
  const summary: string[] = [];
  const crashed = `${victimName} crashed with ${err.name}: ${err.message}${shortSymbol(err.offendingSymbol) ? ` in ${shortSymbol(err.offendingSymbol)}` : ''}.`;
  summary.push(crashed);

  let writer: ExplainWriter | null = null;
  let shape: ShapeChange | null = null;
  let fixes: ExplainFix[] = [];
  if (rec && status !== 'unknown') {
    const w = rec.writer;
    const wTeam = teamOf(ctx, w.mfe, w.ownerTeam);
    const flagged = Object.values(ctx.snapshot?.governanceViolationsByResource ?? {}).flat().find((v) => v.seq === w.seq);
    writer = {
      mfe: w.mfe, ownerTeam: wTeam, buildId: w.buildId && w.buildId !== 'unknown' ? w.buildId : null, symbol: w.offendingSymbol,
      file: w.offendingFile ?? null, line: w.offendingLine ?? null, attributionConfidence: w.attributionConfidence ?? null,
      card: 'yellow', rule: w.rule, resource: rec.resource, subKey: w.subKey ?? null, before: w.before ?? null, after: w.after ?? null,
    };
    shape = detectShapeChange(w.before, w.after, w.subKey);
    const ago = msBetween(w.t, err.t);
    const res = describeResource(rec.resource);
    const wrote = `${who(w.mfe, wTeam)} wrote ${res}${ago ? ` ${ago} earlier` : ' earlier'}`;
    const shapeText = shape ? `${shape.subKey ? `${shape.subKey}` : 'the value'} changed from ${shape.from} to ${shape.to}` : null;
    if (status === 'confirmed') {
      summary.push(`${wrote}${shapeText ? `: ${shapeText}` : ''}.`);
      summary.push(`${victimMfe ?? 'The failing code'} then read that value in the same chain of calls.`);
    } else {
      summary.push(`${wrote}${shapeText ? ` (${shapeText})` : ''}, but ${victimMfe ?? 'the failing code'} never read it in the same chain of calls, so this may be unrelated.`);
    }
    const m = manifestOf(ctx, w.mfe);
    fixes = withTemplate(m, w.rule, wTeam, fixesFor(w.rule, {
      resource: rec.resource, mfe: w.mfe, team: wTeam, victimTeam, previousWriter: flagged?.previousWriter ?? victimMfe, subKey: w.subKey ?? null,
      before: w.before, after: w.after, shape, selector: flagged?.selector ?? null, manifest: m, scopePrefix: m?.css?.scopePrefix ?? null,
      enclosingComponent: w.enclosingComponent, previousScopePrefix: manifestOf(ctx, flagged?.previousWriter ?? null)?.css?.scopePrefix ?? null,
      hardening: status === 'confirmed',
    }));
  } else {
    summary.push('No earlier Yellow write is linked to it.');
  }

  const alsoAffected: ExplainResult['alsoAffected'] = [];
  if (rec && status !== 'unknown') {
    const seen = new Set<string>();
    for (const e of inc.trail) {
      if (e.resource !== rec.resource || e.op !== 'read' || !e.offendingSymbol) continue;
      if (e.mfe === rec.writer.mfe || e.offendingSymbol === err.offendingSymbol || e.seq === rec.victim.readSeq || seen.has(e.offendingSymbol)) continue;
      if (e.mfe === victimMfe) continue;
      seen.add(e.offendingSymbol);
      alsoAffected.push({ mfe: e.mfe, symbol: e.offendingSymbol });
    }
    alsoAffected.sort((a, b) => a.symbol.localeCompare(b.symbol));
  }
  const lastEvents = status === 'unknown' ? inc.trail.filter((e) => e.kind !== 'lifecycle').slice(-6, -1).map(eventLine) : [];
  return {
    cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'explain', envelope: inc.envelope, incidentId: inc.incidentId, fingerprint: inc.fingerprint, causalityStatus: status, summary, writer, victim,
    shapeChange: shape, fixes, alsoAffected, lastEvents, coverage: inc.coverage, limitations: relevantLimitations(inc.coverage, rec?.resource ?? null),
  };
}

export function formatExplain(r: ExplainResult, opts: { alsoAffected?: boolean } = {}): string {
  const L: string[] = [];
  const v = r.victim;
  L.push(`Incident ${r.incidentId} · ${v.error.name} in ${who(v.mfe, v.ownerTeam)} · causalityStatus: ${r.causalityStatus}`);
  L.push('', 'What happened');
  for (const s of r.summary) L.push(`  ${s}`);
  if (r.writer) {
    const w = r.writer;
    L.push('', r.causalityStatus === 'confirmed' ? 'Who did it' : 'Possible cause');
    L.push(`  ${who(w.mfe, w.ownerTeam)}${w.buildId ? ` build ${w.buildId}` : ''} · ${where({ ...w, resource: w.resource })} · confidence ${w.attributionConfidence ?? 'unknown'}`);
    L.push(`  Card: ${w.card.toUpperCase()} ${w.rule} on ${w.resource}${w.subKey && w.subKey !== '$' ? `, subkey ${w.subKey}` : ''}`);
  }
  L.push('', 'Who broke');
  L.push(`  ${who(v.mfe, v.ownerTeam)} · ${where(v)} · confidence ${v.attributionConfidence ?? 'unknown'}`);
  const primary = r.fixes.filter((f) => f.kind === 'primary');
  const hardening = r.fixes.filter((f) => f.kind === 'hardening');
  const fixBlock = (title: string, list: ExplainFix[]) => {
    if (!list.length) return;
    L.push('', `${title}${list[0].owner ? `, owner ${list[0].owner}` : ''}`);
    for (const f of list) { L.push(`  ${f.text}`); for (const d of f.diff) L.push(`    ${d}`); }
  };
  fixBlock(r.causalityStatus === 'confirmed' ? 'Suggested fix' : 'Suggested fix, if related', primary);
  fixBlock('Hardening (optional)', hardening);
  if (opts.alsoAffected !== false && r.alsoAffected.length) {
    L.push('', 'Also affected (not failed yet)');
    for (const a of r.alsoAffected) L.push(`  ${a.mfe ?? '?'} · ${shortSymbol(a.symbol)} also reads ${r.writer ? describeResource(r.writer.resource) : 'it'}`);
  }
  if (r.lastEvents.length) {
    L.push('', 'Last events before the error');
    for (const e of r.lastEvents) L.push(`  ${e}`);
  }
  L.push('', 'Coverage');
  L.push(`  ${(['storage', 'cacheStorage', 'windowGlobals', 'css', 'asyncContext', 'crossOriginFrames'] as const).map((k) => `${k}=${r.coverage[k]}`).join(' ')}`);
  for (const l of r.limitations) L.push(`  ${l}`);
  return L.join('\n');
}

// ------------------------------------------------------------------ cards explanation

function cardSummary(v: Violation, team: string | null): string {
  const res = describeResource(v.resource);
  const by = who(v.mfe, team);
  const change = v.before != null && v.after != null && !opaque(v.before) && !opaque(v.after) ? ` (${v.before} to ${v.after})` : v.after != null && !opaque(v.after) ? ` (now ${v.after})` : '';
  switch (v.rule) {
    case 'undeclared-read': return `${by} read ${res}, which its manifest doesn't declare.`;
    case 'dormant-grant': return `${by} used its host grant for ${res}, which its manifest no longer declares.`;
    case 'undeclared-write': return `${by} wrote ${res}, outside the keys its manifest approves${change}.`;
    case 'cross-mfe-clobber': return `${by} overwrote ${v.subKey ? `"${v.subKey}" in ` : ''}${res}, last written by ${v.previousWriter ?? 'another MFE'}${change}.`;
    case 'zombie-write': return `${by} wrote ${res} after its component unmounted (epoch ${v.epoch ?? '?'}, active ${v.activeEpoch ?? 'none'}).`;
    case 'css-var-collision': return `${by} redefined ${res} on :root, which ${v.previousWriter ?? 'another MFE'} had set${change}.`;
    case 'css-class-collision': return `${by} restyled ${res}, which ${v.previousWriter ?? 'another MFE'} had set${change}.`;
    case 'css-selector-bleed': return `${by} added the unscoped selector ${v.selector ?? res}, which can style other MFEs.`;
    case 'event-cycle': return `${by} dispatched ${res} again from inside its own handler chain.`;
    case 'event-depth-exceeded': return `${by} dispatched ${res} past the CustomEvent depth limit.`;
    case 'secret-write': return `${by} wrote a sensitive key, ${res}. The value isn't recorded.`;
    case 'unstamped-remote': return `${by} loaded and ran without build-plugin stamps, so its writes can't be attributed to a function.`;
    default: return `${by} triggered ${v.rule} on ${res}.`;
  }
}

export function explainCards(snap: Snapshot, ctx: ExplainContext = {}, limit = 20): ExplainCardsResult {
  const all = Object.values(snap.governanceViolationsByResource ?? {}).flat()
    .filter((v) => v.card === 'yellow' || v.card === 'info')
    .sort((a, b) => (a.card === b.card ? a.seq - b.seq : a.card === 'yellow' ? -1 : 1));
  const seen = new Set<string>();
  const cards: CardExplanation[] = [];
  let omitted = 0;
  const c = { ...ctx, snapshot: ctx.snapshot ?? snap };
  for (const v of all) {
    const k = `${v.card}|${v.rule}|${v.resource}|${v.mfe}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (cards.length >= limit) { omitted++; continue; }
    const team = teamOf(c, v.mfe, v.ownerTeam);
    const m = manifestOf(c, v.mfe);
    const victimTeam = v.previousWriter ? teamOf(c, v.previousWriter) : null;
    cards.push({
      card: v.card as 'yellow' | 'info', rule: v.rule, resource: v.resource, mfe: v.mfe, ownerTeam: team, symbol: v.offendingSymbol,
      file: v.offendingFile ?? null, line: v.offendingLine ?? null, attributionConfidence: v.attributionConfidence,
      summary: cardSummary(v, team),
      fingerprint: v.fingerprint ?? null,
      fixes: withTemplate(m, v.rule, team, fixesFor(v.rule, {
        resource: v.resource, mfe: v.mfe, team, victimTeam, previousWriter: v.previousWriter ?? null, subKey: v.subKey ?? null,
        before: v.before ?? null, after: v.after ?? null, shape: detectShapeChange(v.before, v.after, v.subKey), selector: v.selector ?? null,
        manifest: m, scopePrefix: m?.css?.scopePrefix ?? null, enclosingComponent: v.enclosingComponent,
        previousScopePrefix: manifestOf(c, v.previousWriter ?? null)?.css?.scopePrefix ?? null,
      })),
    });
  }
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'explain-cards', envelope: snap.envelope, cards, omitted, coverage: snap.coverage };
}

export function formatCards(r: ExplainCardsResult): string {
  if (!r.cards.length) return `No Yellow or Info cards in latest.json.\n\nCoverage: ${(['storage', 'cacheStorage', 'windowGlobals', 'css', 'asyncContext', 'crossOriginFrames'] as const).map((k) => `${k}=${r.coverage[k]}`).join(' ')}\n(Unobserved surfaces are not proof of absence.)`;
  const L: string[] = [`${r.cards.length} card(s), Yellow first`];
  for (const c of r.cards) {
    L.push('', `${c.card.toUpperCase()} ${c.rule} · ${c.resource}`);
    L.push(`  ${c.summary}`);
    L.push(`  At ${where(c)} · confidence ${c.attributionConfidence}`);
    const f = c.fixes[0];
    if (f) { L.push(`  Fix${f.owner ? ` (owner: ${f.owner})` : ''}: ${f.text}`); for (const d of f.diff) L.push(`    ${d}`); }
  }
  if (r.omitted) L.push('', `… ${r.omitted} more not shown`);
  L.push('', `Coverage: ${(['storage', 'cacheStorage', 'windowGlobals', 'css', 'asyncContext', 'crossOriginFrames'] as const).map((k) => `${k}=${r.coverage[k]}`).join(' ')}`);
  return L.join('\n');
}

// ------------------------------------------------------------------ manifest discovery

const SKIP = /^(node_modules|\.git|dist.*|\.crosshairs|test-results|playwright-report|coverage)$/;

/** Finds crosshairs.manifest.json files under `root` (depth 5, skipping build output), one per mfe. */
export async function findManifests(root: string, depth = 5): Promise<CrosshairsManifest[]> {
  const out = new Map<string, CrosshairsManifest>();
  for (const { raw } of await findManifestFiles(root, depth)) if (!out.has(raw.mfe)) out.set(raw.mfe, raw);
  return [...out.values()].sort((a, b) => a.mfe.localeCompare(b.mfe));
}

/** Every crosshairs.manifest.json under `root` with its path, in walk order (two files for one mfe are both listed). */
export async function findManifestFiles(root: string, depth = 5): Promise<Array<{ file: string; raw: CrosshairsManifest }>> {
  const out: Array<{ file: string; raw: CrosshairsManifest }> = [];
  const walk = async (dir: string, d: number): Promise<void> => {
    if (d < 0) return;
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.isFile() && e.name === 'crosshairs.manifest.json') {
        try {
          const m = JSON.parse(await readFile(join(dir, e.name), 'utf8')) as CrosshairsManifest;
          if (m && typeof m.mfe === 'string') out.push({ file: join(dir, e.name), raw: m });
        } catch { /* ignore unreadable manifests */ }
      } else if (e.isDirectory() && !SKIP.test(e.name)) await walk(join(dir, e.name), d - 1);
    }
  };
  await walk(root, depth);
  return out;
}
