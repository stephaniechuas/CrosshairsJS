import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, relative } from 'node:path';
import { promisify } from 'node:util';
import { rejectUnjustified } from './fleet.js';
import { HostPolicyRegistry, manifestRequests, matchResource, validateManifest, CLI_SCHEMA_VERSION, type ArchivedGlobal, type CrosshairsManifest, type HostGrant, type HostPolicy } from '@crosshairsjs/runtime';

/**
 * Idea 6a: the lifecycle of an MFE's window globals after the host approved them. The MFE owns its manifest, so
 * it archives a global it no longer needs (`globals.archived`, with the date) and can restore it exactly within the
 * retention window. The runtime ignores archived entries, so an archived global is no longer declared. Nothing is
 * archived automatically, and the runtime reads no clock: dates are checked here, in the MFE's own CI.
 */
export const DEFAULT_RETENTION_DAYS = 90;
/** doctor warns this many days before the retention window ends. */
export const RETENTION_WARN_DAYS = 15;
const DAY = 86_400_000;
const FROMS = ['reads', 'writes', 'requestedPermissions'] as const;
const MAX_ARCHIVED = 100;
/** A key as one shell word in a printed command (a global can be named $nuxt, a pattern holds a *). */
export const shq = (k: string): string => (/^[A-Za-z0-9_.@/-]+$/.test(k) ? k : `'${k.replace(/'/g, `'\\''`)}'`);
/** The manifest as the build ships it: requests with no justification are rejected (P3), so they aren't declared. */
const effective = (raw: unknown): unknown => (isObj(raw) ? rejectUnjustified(raw).manifest : raw);
type From = typeof FROMS[number];
type Access = ArchivedGlobal['access'];

export interface DeclaredGlobal { key: string; access: Access; from: From; reason?: string; repoRef?: string }

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);

/** Every window global the manifest declares, one row per entry (a key can appear in more than one list). */
export function declaredGlobals(raw: unknown): DeclaredGlobal[] {
  const g = isObj(raw) && isObj(raw.globals) ? raw.globals : {};
  const out: DeclaredGlobal[] = [];
  for (const k of Array.isArray(g.reads) ? g.reads : []) if (typeof k === 'string') out.push({ key: k, access: 'read', from: 'reads' });
  for (const k of Array.isArray(g.writes) ? g.writes : []) if (typeof k === 'string') out.push({ key: k, access: 'write', from: 'writes' });
  for (const p of Array.isArray(g.requestedPermissions) ? g.requestedPermissions : []) {
    if (!isObj(p) || typeof p.key !== 'string' || !['read', 'write', 'readwrite'].includes(p.access)) continue;
    out.push({ key: p.key, access: p.access, from: 'requestedPermissions', ...(typeof p.reason === 'string' ? { reason: p.reason } : {}), ...(typeof p.repoRef === 'string' ? { repoRef: p.repoRef } : {}) });
  }
  return out;
}

/** The manifest's archived globals, and an error for each entry that isn't valid. */
export function archivedGlobals(raw: unknown): { entries: ArchivedGlobal[]; errors: string[] } {
  const list = isObj(raw) && isObj(raw.globals) ? raw.globals.archived : undefined;
  const entries: ArchivedGlobal[] = []; const errors: string[] = [];
  if (list === undefined) return { entries, errors };
  if (!Array.isArray(list)) return { entries, errors: ['globals.archived must be a list'] };
  list.forEach((a: unknown, i: number) => {
    const at = `globals.archived[${i}]`;
    if (!isObj(a) || typeof a.key !== 'string' || !a.key) { errors.push(`${at} has no key`); return; }
    if (!['read', 'write', 'readwrite'].includes(a.access)) { errors.push(`${at} (${a.key}) has no valid access`); return; }
    if (!(FROMS as readonly string[]).includes(a.from)) { errors.push(`${at} (${a.key}) has no valid from (reads, writes or requestedPermissions)`); return; }
    if (dayOf(a.archivedAt) == null) { errors.push(`${at} (${a.key}) has archivedAt ${JSON.stringify(a.archivedAt ?? null)}, not a YYYY-MM-DD date`); return; }
    entries.push({ key: a.key, access: a.access, from: a.from, archivedAt: a.archivedAt, grantRef: typeof a.grantRef === 'string' ? a.grantRef : null, ...(typeof a.reason === 'string' ? { reason: a.reason } : {}) });
  });
  return { entries, errors };
}

/** A real UTC calendar date written YYYY-MM-DD, as a day number, or null. */
function dayOf(s: unknown): number | null {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s ? null : Math.floor(t / DAY);
}
const today = (now: Date) => now.toISOString().slice(0, 10);
export const ageDays = (a: ArchivedGlobal, now: Date) => Math.floor(now.getTime() / DAY) - (dayOf(a.archivedAt) ?? 0);
const endOf = (a: ArchivedGlobal, days: number) => new Date(((dayOf(a.archivedAt) ?? 0) + days) * DAY).toISOString().slice(0, 10);

export interface RetentionResult { expired: Array<ArchivedGlobal & { age: number }>; expiring: Array<ArchivedGlobal & { age: number; until: string }>; errors: string[] }

/** Archived globals past the retention window (restore refused, request again) and those within 15 days of it. */
export function retention(raw: unknown, now: Date, days = DEFAULT_RETENTION_DAYS): RetentionResult {
  const { entries, errors } = archivedGlobals(raw);
  const out: RetentionResult = { expired: [], expiring: [], errors };
  for (const a of entries) {
    const age = ageDays(a, now);
    // A date ahead of today (beyond a day of clock skew) would stretch the window.
    if (age < -1) { out.errors.push(`globals.archived entry ${a.key} has archivedAt ${a.archivedAt}, which is in the future`); continue; }
    if (age > days) out.expired.push({ ...a, age });
    else if (age >= days - RETENTION_WARN_DAYS) out.expiring.push({ ...a, age, until: endOf(a, days) });
  }
  return out;
}

/** The host default retention from a host policy file, or 90. */
export function retentionDays(policy: HostPolicy | null | undefined): number {
  const d = policy?.archiveRetentionDays;
  return typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 3650 ? d : DEFAULT_RETENTION_DAYS;
}

/** The default base to compare against: the PR's target branch on GitHub Actions, else origin's default branch. */
export const defaultBase = (): string => (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : 'origin/HEAD');
const SAFE_REF = /^(?!-)[A-Za-z0-9._/@{}^~-]{1,200}$/;
const run = promisify(execFile);

/**
 * The same manifest file on the base branch, read with git. `null` when the folder is not in a git work tree
 * (nothing to compare); `{ note }` when the base can't be read; `{ raw: null }` when the file is new on this branch.
 */
export async function baseManifest(file: string, base = defaultBase()): Promise<{ ref: string; raw: unknown } | { ref: string; note: string } | null> {
  const cwd = dirname(file);
  let prefix: string;
  try { prefix = (await run('git', ['rev-parse', '--show-prefix'], { cwd })).stdout.trim(); } catch { return null; }
  if (!SAFE_REF.test(base) || base.includes(':')) return { ref: base, note: `--base ${base} is not a branch or commit name` };
  try { await run('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { cwd }); } catch {
    return { ref: base, note: `couldn't read ${base} in this clone; fetch it (git fetch origin <base branch>) or pass --base <ref>` };
  }
  try {
    const { stdout } = await run('git', ['show', `${base}:${prefix}${basename(file)}`], { cwd, maxBuffer: 4 * 1024 * 1024 });
    try { return { ref: base, raw: JSON.parse(stdout) }; } catch { return { ref: base, note: `${basename(file)} on ${base} is not valid JSON` }; }
  } catch { return { ref: base, raw: null }; }
}

/** Globals the base branch declared that this manifest neither declares nor archives. */
export function droppedGlobals(raw: unknown, base: unknown): DeclaredGlobal[] {
  const now = new Set(declaredGlobals(raw).map((g) => g.key));
  const archived = new Set(archivedGlobals(raw).entries.map((a) => a.key));
  const seen = new Set<string>();
  return declaredGlobals(effective(base)).filter((g) => !now.has(g.key) && !archived.has(g.key) && !seen.has(`${g.from}|${g.key}`) && seen.add(`${g.from}|${g.key}`));
}

/** Host grants for this MFE's window globals that its manifest doesn't declare: dormant until the platform drops them. */
export function dormantGrants(policy: HostPolicy, raw: unknown, mfe: string): Array<{ key: string; access: Access; repoRef: string | null }> {
  const m = validateManifest(effective(raw), () => undefined);
  // Same reading as the runtime: each granted access counts only while the manifest declares that access.
  const one = (res: string, mode: 'read' | 'write') => !!m && (manifestRequests(m, res, mode)
    // A pattern grant still counts while the manifest declares any key it covers for that access.
    || declaredGlobals(m).some((g) => (mode === 'read' || g.access !== 'read') && matchResource(res.slice(5), g.key)));
  const declares = (res: string, access: Access) => (access === 'readwrite' ? one(res, 'read') && one(res, 'write') : one(res, access));
  return (Array.isArray(policy.grants) ? policy.grants : [])
    .filter((g) => g && g.mfe === mfe && g.state === 'approved' && typeof g.resource === 'string' && g.resource.startsWith('win::'))
    .filter((g) => !declares(g.resource, g.access))
    .map((g) => ({ key: g.resource.slice(5), access: g.access, repoRef: g.repoRef ?? null }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export class PermissionsError extends Error { constructor(msg: string, readonly code: 'usage' | 'notFound') { super(msg); } }

export interface PermissionsResult {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'permissions'; action: 'archive' | 'restore' | 'prune'; mfe: string; file: string;
  changed: ArchivedGlobal[];
}

/** The MFE's own manifest file, refusing the host's (its globals are the host's own, not requests). */
export async function ownManifest(files: Array<{ file: string; raw: CrosshairsManifest }>, mfe: string, cwd: string, what: string): Promise<{ file: string; text: string; doc: Record<string, any> }> {
  const own = files.filter((f) => f.raw.mfe === mfe);
  if (!own.length) throw new PermissionsError(`No crosshairs.manifest.json for ${mfe} under these manifests. Pass --manifests <the MFE's folder>.`, 'notFound');
  if (own.length > 1) throw new PermissionsError(`${own.length} manifests for ${mfe}: ${own.map((f) => relative(cwd, f.file)).join(', ')}. Pass --manifests <the MFE's own folder> so only one is written.`, 'usage');
  const { file } = own[0];
  const text = await readFile(file, 'utf8');
  const doc = JSON.parse(text) as Record<string, any>;
  if (doc.role === 'host' || mfe === 'host') throw new PermissionsError(`${mfe} is the host's manifest. ${what} only edits a remote's manifest; the host approves and drops grants in its own policy.`, 'usage');
  return { file, text, doc };
}

/** Writes the manifest back with its own indent and line endings. */
export async function saveManifest(file: string, text: string, doc: unknown): Promise<void> {
  const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  await writeFile(file, (JSON.stringify(doc, null, indent) + (text.endsWith('\n') ? '\n' : '')).replace(/\n/g, eol));
}

/** Puts an archived entry back in the list it came from, exactly as it was. */
export function putBack(doc: Record<string, any>, a: ArchivedGlobal): void {
  doc.globals ??= {};
  const list: unknown[] = (doc.globals[a.from] ??= []);
  if (a.from === 'requestedPermissions') list.push({ key: a.key, access: a.access, ...(a.reason !== undefined ? { reason: a.reason } : {}), ...(a.grantRef ? { repoRef: a.grantRef } : {}) });
  else list.push(a.key);
}

function dropArchived(doc: Record<string, any>, keep: (a: unknown) => boolean): void {
  doc.globals.archived = doc.globals.archived.filter(keep);
  if (!doc.globals.archived.length) delete doc.globals.archived;
}

/**
 * `permissions archive <key>`: moves the global from the manifest (or, when the team already deleted it by hand,
 * from the base branch's manifest) into globals.archived with today's UTC date. `restore <key>`: puts the entry back
 * as it was (at the end of its list), within the retention window. `prune`: deletes archived entries past the window.
 */
export async function permissions(action: PermissionsResult['action'], o: { files: Array<{ file: string; raw: CrosshairsManifest }>; mfe: string; key?: string; base?: string; now?: Date; days?: number; cwd?: string }): Promise<PermissionsResult> {
  const cwd = o.cwd ?? process.cwd(); const now = o.now ?? new Date(); const days = o.days ?? DEFAULT_RETENTION_DAYS;
  const { file, text, doc } = await ownManifest(o.files, o.mfe, cwd, `permissions ${action}`);
  const arch = archivedGlobals(doc);
  if (arch.errors.length) throw new PermissionsError(`${relative(cwd, file)}: ${arch.errors.join('; ')}. Fix globals.archived by hand first.`, 'usage');
  const key = o.key ?? '';
  const changed: ArchivedGlobal[] = [];
  if (action === 'archive') {
    const own = declaredGlobals(doc).filter((g) => g.key === key);
    let rows = own;
    if (!own.length) {
      const done = arch.entries.find((a) => a.key === key);
      if (done) throw new PermissionsError(`${key} is already archived (on ${done.archivedAt}).`, 'usage');
      const b = await baseManifest(file, o.base);
      rows = b && 'raw' in b ? droppedGlobals(doc, b.raw).filter((g) => g.key === key) : [];
      if (!rows.length) throw new PermissionsError(`${o.mfe}'s manifest doesn't declare the global ${key}${b && 'raw' in b ? `, and neither did ${b.ref}` : ''}. Check the name with crosshairs doctor --mfe ${o.mfe}.`, 'usage');
    }
    for (const g of own) {
      const list = doc.globals[g.from] as unknown[];
      const i = list.findIndex((x) => (g.from === 'requestedPermissions' ? isObj(x) && x.key === key : x === key));
      if (i >= 0) list.splice(i, 1);
    }
    doc.globals ??= {};
    doc.globals.archived ??= [];
    if (doc.globals.archived.length + rows.length > MAX_ARCHIVED) throw new PermissionsError(`globals.archived is full (${MAX_ARCHIVED} entries). Run crosshairs permissions prune --mfe ${o.mfe}, or delete entries the MFE won't restore.`, 'usage');
    for (const g of rows) {
      const a: ArchivedGlobal = { key, access: g.access, from: g.from, archivedAt: today(now), grantRef: g.repoRef ?? null, ...(g.reason !== undefined ? { reason: g.reason } : {}) };
      doc.globals.archived.push(a); changed.push(a);
    }
  } else if (action === 'restore') {
    const rows = arch.entries.filter((a) => a.key === key);
    if (!rows.length) throw new PermissionsError(`${key} is not in ${o.mfe}'s globals.archived.`, 'usage');
    if (declaredGlobals(doc).some((g) => g.key === key)) throw new PermissionsError(`${key} is already declared in ${o.mfe}'s manifest; delete its globals.archived entry by hand if it's left over.`, 'usage');
    // An older entry for the same key and list (archived, restored, archived again) gives way to the newest.
    const newest = [...new Map([...rows].sort((a, b) => a.archivedAt.localeCompare(b.archivedAt)).map((a) => [a.from, a])).values()];
    const old = newest.find((a) => ageDays(a, now) > days);
    if (old) throw new PermissionsError(`${key} was archived on ${old.archivedAt}, more than ${days} days ago, so its approval can't be restored. Run crosshairs permissions prune --mfe ${o.mfe}, then request it again (manifest --check --write, or a globals.requestedPermissions entry with a reason).`, 'usage');
    for (const a of newest) { putBack(doc, a); changed.push(a); }
    dropArchived(doc, (x) => !(isObj(x) && x.key === key));
  } else {
    const old = arch.entries.filter((a) => ageDays(a, now) > days);
    const gone = new Set(old.map((a) => `${a.key}|${a.archivedAt}|${a.from}`));
    if (old.length) dropArchived(doc, (x) => !(isObj(x) && gone.has(`${x.key}|${x.archivedAt}|${x.from}`)));
    changed.push(...old);
  }
  if (changed.length) await saveManifest(file, text, doc);
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'permissions', action, mfe: o.mfe, file: relative(cwd, file) || file, changed };
}

export function fmtPermissions(r: PermissionsResult): string {
  if (r.action === 'prune') return r.changed.length
    ? [`Pruned ${r.changed.length} archived global(s) from ${r.file}:`, ...r.changed.map((a) => `  - ${a.key} (${a.access}, archived ${a.archivedAt})`), 'If the MFE still needs one, request it again. Commit the change.'].join('\n')
    : `Nothing to prune in ${r.file}: no archived global is past the retention window.`;
  const verb = r.action === 'archive' ? 'Archived' : 'Restored';
  return [...r.changed.map((a) => `${verb} ${a.key} (${a.access}, ${a.from}${a.grantRef ? `, grant ${a.grantRef}` : ''}) in ${r.file}${r.action === 'archive' ? ` on ${a.archivedAt}` : ''}.`),
    r.action === 'archive' ? 'Commit the change. The runtime no longer counts the host grant once the host requires declarations; the host can drop the grant later.' : 'Commit the change. The host grant counts again.'].join('\n');
}

// ------------------------------------------------------------------ permissions list (idea 7)

/** The state of one window-global request against the host policy. Approved and rejected states are listed too. */
export const REQUEST_STATES = ['pending', 'partial', 'approved', 'host-allowed', 'denied', 'revoked', 'no-justification', 'unknown'] as const;
export type RequestState = typeof REQUEST_STATES[number];

/** Where a request sits in the manifest: the globals lists, or a `win::` pattern in approved.read or approved.write. */
export type RequestFrom = From | 'approved.read' | 'approved.write';

export interface RequestRow {
  mfe: string; ownerTeam: string | null; key: string; access: Access; from: RequestFrom; reason: string | null; repoRef: string | null;
  state: RequestState;
  /** The ticket on the host's grant for this MFE and key, when the platform team recorded one. */
  ticketRef: string | null;
  /** Why the state isn't what the host may expect, e.g. an approval the runtime ignores for want of a commit SHA. */
  note: string | null;
  file: string;
}
export interface RequestsResult {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'permissions-list';
  /** null: no --host-policy, so no request has a decided state. */
  hostPolicy: { file: string; policyVersion: string | null } | null;
  filters: { mfe: string | null; state: RequestState | null };
  counts: Record<RequestState, number>;
  rows: RequestRow[];
  /** Manifest files that couldn't be read as a manifest (the rest are still listed). */
  problems: string[];
}

const SHA = /^[0-9a-f]{40}$/i;

/** Every window-global request in a manifest: the globals lists, plus `win::` entries in approved.read and approved.write (the runtime reads both as requests). */
function requestsOf(raw: unknown): Array<Omit<DeclaredGlobal, 'from'> & { from: RequestFrom }> {
  const out: Array<Omit<DeclaredGlobal, 'from'> & { from: RequestFrom }> = [...declaredGlobals(raw)];
  const ap = isObj(raw) && isObj(raw.approved) ? raw.approved : {};
  const reasons = isObj(ap.reasons) ? ap.reasons : {};
  for (const k of ['read', 'write'] as const) {
    for (const r of Array.isArray(ap[k]) ? ap[k] : []) {
      if (typeof r !== 'string' || !r.startsWith('win::') || r.length <= 5) continue;
      out.push({ key: r.slice(5), access: k, from: `approved.${k}`, ...(typeof reasons[r] === 'string' ? { reason: reasons[r] } : {}) });
    }
  }
  return out;
}

/**
 * Every window global each remote requests (globals.reads, globals.writes, globals.requestedPermissions), with its
 * state under the host policy, using the runtime's HostPolicyRegistry so the precedence can't drift: the allowlist
 * first, then a denial or revocation over any approval. Read-only, no network. Without a host policy every request
 * is `unknown`, never `pending`, because an approved one would read as waiting.
 */
export function permissionRequests(files: Array<{ file: string; raw: unknown }>, o: { policy?: HostPolicy | null; policyFile?: string; mfe?: string; state?: RequestState; cwd?: string } = {}): RequestsResult {
  const cwd = o.cwd ?? process.cwd();
  const reg = new HostPolicyRegistry(); if (o.policy) reg.set(o.policy);
  const grants = (Array.isArray(o.policy?.grants) ? o.policy!.grants : []) as Array<Partial<HostGrant>>;
  const rows: RequestRow[] = []; const problems: string[] = [];
  for (const f of files) {
    const rel = relative(cwd, f.file) || f.file;
    const m = validateManifest(f.raw, () => undefined);
    if (!m) { problems.push(`${rel}: not a valid manifest`); continue; }
    // The host's own globals are its own, not requests.
    if (m.role === 'host' || (m.mfe === 'host' && m.role !== 'remote')) continue;
    // The entries the build drops for want of a reason (P3): in the manifest, missing from what ships.
    const sig = (g: { from: string; key: string; access: string; reason?: string }) => `${g.from}|${g.key}|${g.access}|${g.reason ?? ''}`;
    const kept = new Map<string, number>();
    for (const g of requestsOf(effective(f.raw))) kept.set(sig(g), (kept.get(sig(g)) ?? 0) + 1);
    for (const g of requestsOf(f.raw)) {
      const res = `win::${g.key}`;
      let state: RequestState; let note: string | null = null;
      const left = kept.get(sig(g)) ?? 0;
      if (left) kept.set(sig(g), left - 1);
      if (!left) state = 'no-justification';
      else if (!o.policy) state = 'unknown';
      else if (reg.hostAllows(res)) state = 'host-allowed';
      else {
        const modes: Array<'read' | 'write'> = g.access === 'readwrite' ? ['read', 'write'] : [g.access];
        const ds = modes.map((mode) => {
          // As the runtime's granted(): an approved write covers the read, even over a read denial.
          if (mode === 'read' && reg.decision(m.mfe, res, 'write') === 'approved') return 'approved';
          return reg.decision(m.mfe, res, mode);
        });
        if (ds.includes('revoked')) state = 'revoked';
        else if (ds.includes('denied')) state = 'denied';
        else if (ds.every((d) => d === 'approved')) state = 'approved';
        else if (ds.includes('approved') || reg.anyApproved(m.mfe, res)) state = 'partial';
        else state = 'pending';
        if (state === 'pending' || state === 'partial') {
          const shaLess = grants.some((x) => x && x.mfe === m.mfe && x.state === 'approved' && typeof x.resource === 'string' && matchResource(x.resource, res)
            && !(typeof x.repoRef === 'string' && SHA.test(x.repoRef.split('@').pop() ?? '')));
          if (shaLess) note = 'the host policy approves this without a 40-character commit SHA in repoRef, so the runtime ignores the approval';
        }
        // A pattern request: the runtime decides per key, so a grant on a narrower key covers that key only.
        if (g.key.includes('*')) {
          const narrower = grants.filter((x) => x && x.mfe === m.mfe && typeof x.resource === 'string' && x.resource !== res && matchResource(res, x.resource)).map((x) => `${x.state} ${String(x.resource).slice(5)}`);
          if (narrower.length) note = [note, `this is a pattern; the host decides some keys it covers on their own (${[...new Set(narrower)].slice(0, 5).join(', ')})`].filter(Boolean).join('; ');
        }
      }
      const ticket = grants.find((x) => x && x.mfe === m.mfe && x.resource === res && typeof x.ticketRef === 'string')?.ticketRef ?? null;
      rows.push({ mfe: m.mfe, ownerTeam: m.ownerTeam ?? null, key: g.key, access: g.access as Access, from: g.from, reason: g.reason ?? null, repoRef: g.repoRef ?? null, state, ticketRef: ticket, note, file: rel });
    }
  }
  const order = (s: RequestState) => REQUEST_STATES.indexOf(s);
  rows.sort((a, b) => order(a.state) - order(b.state) || a.mfe.localeCompare(b.mfe) || a.key.localeCompare(b.key) || a.from.localeCompare(b.from));
  // Counts cover every state for the MFE asked for (or all MFEs); rows only the state asked for.
  const ofMfe = rows.filter((r) => !o.mfe || r.mfe === o.mfe);
  const counts = Object.fromEntries(REQUEST_STATES.map((s) => [s, 0])) as Record<RequestState, number>;
  for (const r of ofMfe) counts[r.state]++;
  const shown = ofMfe.filter((r) => !o.state || r.state === o.state);
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'permissions-list', hostPolicy: o.policy ? { file: o.policyFile ?? 'host policy', policyVersion: typeof o.policy.policyVersion === 'string' ? o.policy.policyVersion : null } : null,
    filters: { mfe: o.mfe ?? null, state: o.state ?? null }, counts, rows: shown, problems };
}

export function fmtPermissionRequests(r: RequestsResult): string {
  const label: Record<RequestState, string> = { pending: 'pending', partial: 'partly approved', approved: 'approved', 'host-allowed': 'host allows', denied: 'denied', revoked: 'revoked', 'no-justification': 'rejected: no justification', unknown: 'unknown' };
  const L = [`Permission requests · ${r.hostPolicy ? `${r.hostPolicy.file}${r.hostPolicy.policyVersion ? ` (policy ${r.hostPolicy.policyVersion})` : ''}` : 'no host policy given'}`,
    REQUEST_STATES.filter((s) => r.counts[s]).map((s) => `${r.counts[s]} ${label[s]}`).join(' · ') || 'No window-global requests in these manifests.'];
  if (!r.hostPolicy && r.counts.unknown) L.push('Pass --host-policy <file> (the JSON the host passes to boot({ hostPolicy })) to see which requests are pending.');
  if (r.filters.mfe || r.filters.state) L.push(`Showing ${r.rows.length}${r.filters.state ? ` ${label[r.filters.state]}` : ''}${r.filters.mfe ? ` for ${r.filters.mfe}` : ''}.`);
  for (const x of r.rows) {
    L.push('', `  ${label[x.state].padEnd(16)} ${x.mfe} (${x.ownerTeam ?? '?'}) · ${x.key} · ${x.access} · ${x.from}`);
    L.push(`  ${''.padEnd(16)} reason: ${x.reason?.trim() ? JSON.stringify(x.reason) : x.from === 'requestedPermissions' ? 'none' : x.from.startsWith('approved.') ? 'none in approved.reasons' : '(globals.' + x.from + ' has no reason field)'}${x.repoRef ? ` · repoRef ${x.repoRef}` : ''}${x.ticketRef ? ` · ticket ${x.ticketRef}` : ''} · ${x.file}`);
    if (x.note) L.push(`  ${''.padEnd(16)} ${x.note}`);
  }
  if (r.problems.length) L.push('', `Skipped ${r.problems.length} file(s): ${r.problems.join('; ')}`);
  return L.join('\n');
}

// ------------------------------------------------------------------ permissions approve and deny (idea 7)

export interface DecideResult {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'permissions-decide'; action: 'approve' | 'deny'; mfe: string; key: string; file: string;
  /** The grant written to the host policy. */
  grant: HostGrant;
  /** Grants for the same MFE and key that the new one replaced; `keptAs` names the access left when one was only narrowed. */
  replaced: Array<HostGrant & { keptAs?: 'read' | 'write' }>;
  /** The request's state under the policy after the write, as permissions list reads it. */
  state: RequestState;
  /** Something still decides otherwise, e.g. a denial on a pattern that covers the key. */
  warnings: string[];
}

const MAX_GRANTS = 2000;

/**
 * `permissions approve|deny <key> --mfe M --host-policy file`: writes the platform team's decision on a remote's
 * request into the host policy JSON (the object the host passes to boot({ hostPolicy })). The grant replaces the
 * earlier grants for the same MFE, key and access; a grant for the other access stays, narrowed. The runtime reads an
 * approved write as covering the read, so approving the write also drops a read denial, and denying only the read is
 * refused while a write approval stands. approve needs the request in M's manifest and a repoRef pinned to a full
 * 40-character commit SHA (from --ref, else the request's own repoRef), because the runtime ignores any other
 * approval. deny writes `revoked` where the same access was approved, else `denied`.
 */
export async function decide(action: 'approve' | 'deny', o: { files: Array<{ file: string; raw: unknown }>; mfe: string; key: string; policyFile: string; access?: Access; ref?: string; ticket?: string; cwd?: string }): Promise<DecideResult> {
  const cwd = o.cwd ?? process.cwd();
  const res = `win::${o.key}`;
  if (o.ticket !== undefined && !/^[^\u0000-\u001f\u007f]{1,100}$/.test(o.ticket.trim())) throw new PermissionsError('--ticket-ref must be 1 to 100 characters on one line, e.g. PLAT-123.', 'usage');
  const ticket = o.ticket?.trim();
  const list = permissionRequests(o.files, { mfe: o.mfe, cwd }).rows.filter((r) => r.key === o.key);
  const asked = list.filter((r) => r.state !== 'no-justification');
  let text: string; let doc: Record<string, any>;
  try { text = await readFile(o.policyFile, 'utf8'); } catch { throw new PermissionsError(`No host policy file at ${relative(cwd, o.policyFile) || o.policyFile}. Write the JSON the host passes to boot({ hostPolicy }) to a file first, and import it there.`, 'notFound'); }
  const bom = text.startsWith('\uFEFF');
  try { doc = JSON.parse(bom ? text.slice(1) : text); } catch { throw new PermissionsError(`${relative(cwd, o.policyFile)} is not valid JSON.`, 'usage'); }
  if (!isObj(doc)) throw new PermissionsError(`${relative(cwd, o.policyFile)} is not a host policy object.`, 'usage');
  if (doc.grants !== undefined && !Array.isArray(doc.grants)) throw new PermissionsError(`grants in ${relative(cwd, o.policyFile)} is not a list.`, 'usage');
  const grants: unknown[] = doc.grants ?? [];
  const same = (g: unknown): g is HostGrant => isObj(g) && g.mfe === o.mfe && g.resource === res;
  const old = grants.filter(same) as HostGrant[];
  const merge = (rows: RequestRow[]): Access | null => {
    const r = rows.some((x) => x.access !== 'write'); const w = rows.some((x) => x.access !== 'read');
    return r && w ? 'readwrite' : w ? 'write' : r ? 'read' : null;
  };
  let grant: HostGrant;
  if (action === 'approve') {
    if (!asked.length) {
      throw new PermissionsError(list.length
        ? `${o.mfe} requests ${o.key} with no reason, so the build rejects the request (no justification). The team writes why in its manifest first.`
        : `${o.mfe} doesn't request the global ${o.key} in a manifest under --manifests. Only a requested global can be approved; check the name with crosshairs permissions list --mfe ${o.mfe}.`, list.length ? 'usage' : 'notFound');
    }
    const need = merge(asked)!;
    const access = o.access ?? need;
    if (need !== 'readwrite' && access !== need) throw new PermissionsError(`${o.mfe} requests ${o.key} for ${need} only. Approve what it requests (--access ${need}), or ask the team to request ${access}.`, 'usage');
    const ref = o.ref ?? asked.find((r) => r.repoRef)?.repoRef ?? null;
    if (!ref) throw new PermissionsError(`No commit to pin the approval to: the request has no repoRef. Pass --ref <repository>@<40-character commit SHA> of the commit that added the request.`, 'usage');
    if (!SHA.test(ref.split('@').pop() ?? '') || ref.length > 300) throw new PermissionsError(`--ref ${ref} doesn't end in a full 40-character commit SHA, and the runtime ignores an approval without one. Pass --ref <repository>@<sha>.`, 'usage');
    grant = { mfe: o.mfe, resource: res, access, state: 'approved', repoRef: ref, ...(ticket ? { ticketRef: ticket } : {}) };
  } else {
    if (!asked.length && !list.length && !old.length) throw new PermissionsError(`${o.mfe} doesn't request the global ${o.key} under --manifests, and the host policy has no grant for it. Check the name with crosshairs permissions list --mfe ${o.mfe}.`, 'notFound');
    const access = o.access ?? merge(list) ?? old.find((g) => ['read', 'write', 'readwrite'].includes(g.access))?.access ?? 'readwrite';
    // Set below: revoked where an approval stood for the same access, else denied.
    grant = { mfe: o.mfe, resource: res, access, state: 'denied', ...(o.ref ? { repoRef: o.ref } : {}), ...(ticket ? { ticketRef: ticket } : {}) };
  }
  // The new grant replaces only the accesses it decides: an old grant for the other access stays, narrowed.
  const modesOf = (a: unknown): Array<'read' | 'write'> => (a === 'readwrite' ? ['read', 'write'] : a === 'read' || a === 'write' ? [a] : []);
  const newModes = modesOf(grant.access);
  // An approved write covers the read at runtime, so it replaces a read denial too.
  const replaces = action === 'approve' && newModes.includes('write') ? ['read', 'write'] : newModes;
  if (action === 'deny') grant.state = old.some((g) => g.state === 'approved' && modesOf(g.access).some((m) => newModes.includes(m))) ? 'revoked' : 'denied';
  const kept: unknown[] = []; const replaced: DecideResult['replaced'] = [];
  for (const g of grants) {
    if (!same(g)) { kept.push(g); continue; }
    // A read approval stays beside a write approval; only a denial or revocation of the read is replaced by it.
    const hit = (m: 'read' | 'write') => replaces.includes(m) && (newModes.includes(m) || g.state !== 'approved');
    const left = modesOf(g.access).filter((m) => !hit(m));
    if (left.length === modesOf(g.access).length && left.length) { kept.push(g); continue; }
    replaced.push(left.length ? { ...g, keptAs: left[0] } : g);
    if (left.length) kept.push({ ...g, access: left[0] });
  }
  // A deny must take effect: as the runtime reads it, no grant left (a write approval covers the read; a pattern
  // grant covers the key) may still approve an access being denied. Refused before anything is written.
  const allows = (p: HostPolicy, m: 'read' | 'write') => { const r = new HostPolicyRegistry(); r.set(p); return r.decision(o.mfe, res, m) === 'approved' || (m === 'read' && r.decision(o.mfe, res, 'write') === 'approved'); };
  if (action === 'deny') {
    const still = newModes.filter((m) => allows({ ...(doc as HostPolicy), grants: [...kept, grant] as HostGrant[] }, m));
    if (still.length) throw new PermissionsError(`Another grant would still approve the ${still.join(' and ')} of ${o.key} for ${o.mfe}: an approved write covers the read, and a pattern grant covers every key it matches. Deny the write too (--access readwrite), or narrow the pattern grant in the host policy. Nothing was written.`, 'usage');
  }
  if (kept.length + 1 > MAX_GRANTS) throw new PermissionsError(`The host policy holds ${kept.length} grants, and the runtime reads only the first ${MAX_GRANTS}. Drop grants the remotes no longer declare first (crosshairs doctor --host-policy lists them).`, 'usage');
  doc.grants = [...kept, grant];
  await saveManifest(o.policyFile, bom ? text.slice(1) : text, doc);
  if (bom) await writeFile(o.policyFile, '\uFEFF' + await readFile(o.policyFile, 'utf8'));
  const after = permissionRequests(o.files, { mfe: o.mfe, policy: doc as HostPolicy, cwd }).rows.filter((r) => r.key === o.key && r.state !== 'no-justification');
  // The rows this decision touched: a key can be requested in more than one list.
  const touched = after.filter((r) => modesOf(r.access).some((m) => newModes.includes(m)));
  const state = (touched.find((r) => r.state === (action === 'approve' ? 'approved' : grant.state)) ?? touched[0] ?? after[0])?.state ?? (action === 'approve' ? 'approved' : grant.state as RequestState);
  const warnings: string[] = [];
  const reg = new HostPolicyRegistry(); reg.set(doc as HostPolicy);
  if (action === 'approve') {
    const modes: Array<'read' | 'write'> = grant.access === 'readwrite' ? ['read', 'write'] : [grant.access];
    for (const m of modes) {
      const d = reg.decision(o.mfe, res, m);
      // The runtime allows a read when the write is approved, whatever decides the read.
      if (m === 'read' && reg.decision(o.mfe, res, 'write') === 'approved') continue;
      if (d === 'denied' || d === 'revoked') warnings.push(`another grant in the host policy (a pattern that covers ${o.key}) still ${d === 'denied' ? 'denies' : 'revokes'} the ${m}, and a denial always wins`);
    }
    const need = merge(asked);
    // An approved write covers the read, so only a read approval of a write request leaves it partly approved.
    if (need && need !== grant.access && grant.access === 'read') warnings.push(`the request asks for ${need}; this approves only ${grant.access}, so the request stays partly approved`);
  } else if (reg.hostAllows(res)) warnings.push(`the host's allow list covers ${o.key}, so any remote may still use it`);
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'permissions-decide', action, mfe: o.mfe, key: o.key, file: relative(cwd, o.policyFile) || o.policyFile, grant, replaced, state, warnings };
}

export function fmtDecide(r: DecideResult): string {
  const g = r.grant;
  const L = [`${g.state === 'approved' ? 'Approved' : g.state === 'revoked' ? 'Revoked' : 'Denied'} ${r.key} (${g.access}) for ${r.mfe}${g.repoRef ? `, pinned to ${g.repoRef}` : ''}${g.ticketRef ? `, ticket ${g.ticketRef}` : ''}, in ${r.file}.`];
  if (r.replaced.length) L.push(`It replaces ${r.replaced.length} earlier grant(s) for ${r.key}: ${r.replaced.map((x) => `${x.state} ${x.access}${x.keptAs ? ` (kept as ${x.state} ${x.keptAs})` : ''}`).join(', ')}.`);
  for (const w of r.warnings) L.push(`Warning: ${w}.`);
  L.push(`The request is now ${r.state}.`);
  L.push('Commit the change in the host repo. The runtime applies it on the next page load; bump policyVersion if the host publishes one.');
  return L.join('\n');
}
