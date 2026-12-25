import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, relative } from 'node:path';
import { promisify } from 'node:util';
import { rejectUnjustified } from './fleet.js';
import { manifestRequests, matchResource, validateManifest, CLI_SCHEMA_VERSION, type ArchivedGlobal, type CrosshairsManifest, type HostPolicy } from '@crosshairsjs/runtime';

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
