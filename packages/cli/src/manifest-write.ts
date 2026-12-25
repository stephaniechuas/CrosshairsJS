import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { manifestRequests, matchResource, validateManifest, CLI_SCHEMA_VERSION, type CrosshairsManifest } from '@crosshairsjs/runtime';
import { manifestCheck, report, rejectUnjustified } from './fleet.js';
import type { Store } from './store.js';
import { ageDays, archivedGlobals, putBack, saveManifest, DEFAULT_RETENTION_DAYS } from './permissions.js';

/**
 * `manifest --check --write --mfe M` (opt-in): adds the reads and writes that M's own code did and its manifest
 * doesn't declare, each with an empty reason for the team to fill in. The build rejects a request with an empty
 * reason (reason: no justification), so an auto-filled request never takes effect without the team's word on it.
 * It never removes an entry, never puts a window global into approved (globals go to requestedPermissions, which
 * the host still decides), never edits a host manifest and never writes a wildcard.
 */
export interface ManifestWriteResult {
  cliSchemaVersion: typeof CLI_SCHEMA_VERSION; kind: 'manifest-write'; mfe: string; file: string;
  added: Array<{ resource: string; entry: 'approved.read' | 'approved.write' | 'globals.requestedPermissions'; access: 'read' | 'write' | 'readwrite' }>;
  skipped: Array<{ resource: string; access: 'read' | 'write'; reason: string }>;
  /** Requests in the manifest with an empty reason: the build rejects them, with the reason "no justification", until the team writes one. */
  rejected: string[];
  /** Archived globals put back as they were (within the retention window), in place of a new request. */
  restored: Array<{ resource: string; access: 'read' | 'write' | 'readwrite'; archivedAt: string }>;
  /** Keys whose reason --write emptied, because the key now also covers a new access (a read that became a write). */
  cleared: string[];
  /** Sessions whose trail dropped older events: what was observed is a lower bound. */
  truncatedSessions: number;
  ok: boolean;
}

export class ManifestWriteError extends Error { constructor(msg: string, readonly code: 'usage' | 'notFound') { super(msg); } }

const MAX_APPROVED = 500; const MAX_PERMS = 100; const MAX_PATTERN = 300; const MAX_GLOBAL_KEY = 80;

export async function manifestWrite(store: Store, files: Array<{ file: string; raw: CrosshairsManifest }>, mfe: string, cwd = process.cwd(), opts: { now?: Date; days?: number } = {}): Promise<ManifestWriteResult> {
  const own = files.filter((f) => f.raw.mfe === mfe);
  if (!own.length) throw new ManifestWriteError(`No crosshairs.manifest.json for ${mfe} under these manifests. Run crosshairs init, or pass --manifests <the MFE's folder>.`, 'notFound');
  if (own.length > 1) throw new ManifestWriteError(`${own.length} manifests for ${mfe}: ${own.map((f) => relative(cwd, f.file)).join(', ')}. Pass --manifests <the MFE's own folder> so only one is written.`, 'usage');
  const { file } = own[0];
  const text = await readFile(file, 'utf8');
  const doc = JSON.parse(text) as Record<string, any>;
  const errors: string[] = [];
  if (!validateManifest(doc, (e) => errors.push(e)) || errors.length) throw new ManifestWriteError(`${relative(cwd, file)} is not a valid manifest (${errors.join('; ') || 'no mfe or ownerTeam'}); run crosshairs doctor --mfe ${mfe}.`, 'usage');
  // init --host writes role "host"; before that, it wrote an empty watchGlobals and no role.
  if (doc.role === 'host' || mfe === 'host' || (doc.role !== 'remote' && Array.isArray(doc.watchGlobals) && !doc.watchGlobals.length)) throw new ManifestWriteError(`${mfe} looks like the host's manifest (role "host", or an empty watchGlobals with no role). --write only edits a remote's manifest; the host approves access in its own policy. If ${mfe} is a remote, add "role": "remote".`, 'usage');

  const check = manifestCheck(store, [doc as CrosshairsManifest], mfe).manifests[0];
  const others = files.filter((f) => f.raw.mfe !== mfe).map((f) => validateManifest(f.raw, () => undefined)).filter((m): m is CrosshairsManifest => !!m);
  const multi = (res: string) => [doc as CrosshairsManifest, ...others].some((o) => Array.isArray(o.multiWriter) && o.multiWriter.some((p) => typeof p === 'string' && matchResource(p, res)));
  const flagged = new Map<string, string>();
  for (const r of report(store, { all: true, writer: mfe }).rows) {
    if (r.mfe === mfe && (r.card === 'red' || /clobber/.test(r.rule)) && !flagged.has(r.resource)) flagged.set(r.resource, `${r.card.toUpperCase()} ${r.rule} finding (${r.fingerprint}): fix it or approve it on purpose by hand`);
  }

  const skipped: ManifestWriteResult['skipped'] = [];
  const why = (res: string, access: 'read' | 'write'): string | null => {
    const key = res.startsWith('win::') ? res.slice(5) : res;
    if (key.includes('*')) return 'the observed key holds a *, which the manifest would read as a wildcard';
    if (res.startsWith('win::') ? key.length > MAX_GLOBAL_KEY : res.length > MAX_PATTERN) return 'the key is longer than the manifest allows';
    if (flagged.has(res)) return flagged.get(res)!;
    if (access === 'write') {
      const owner = others.find((o) => manifestRequests(o, res, 'write'));
      if (owner && !multi(res)) return `${owner.mfe} declares this write; agree on one writer, or list it in multiWriter`;
    }
    return null;
  };
  // Already in the manifest, rejected for want of a reason: nothing to add, the team writes the reason.
  const pending = (r: string, mode: 'read' | 'write') => manifestRequests(doc as CrosshairsManifest, r, mode);
  check.undeclaredWrites = check.undeclaredWrites.filter((r) => !pending(r, 'write'));
  check.undeclaredReads = check.undeclaredReads.filter((r) => !pending(r, 'read'));
  const writes = check.undeclaredWrites.filter((r) => { const w = why(r, 'write'); if (w) skipped.push({ resource: r, access: 'write', reason: w }); return !w; });
  const reads = check.undeclaredReads.filter((r) => { const w = why(r, 'read'); if (w) skipped.push({ resource: r, access: 'read', reason: w }); return !w; });

  const added: ManifestWriteResult['added'] = [];
  const approvedOf = (k: 'read' | 'write'): string[] => { doc.approved ??= {}; doc.approved[k] ??= []; return doc.approved[k]; };
  const reasons = (): Record<string, string> => { doc.approved ??= {}; doc.approved.reasons ??= {}; return doc.approved.reasons; };
  // Storage, cache and CSS: approved.write (which also covers reads), else approved.read. New entries go last, sorted.
  for (const k of ['write', 'read'] as const) {
    const list = (k === 'write' ? writes : reads.filter((r) => !writes.includes(r))).filter((r) => !r.startsWith('win::')).sort();
    for (const r of list) {
      if (approvedOf(k).length >= MAX_APPROVED) { skipped.push({ resource: r, access: k, reason: `approved.${k} is full (${MAX_APPROVED} entries)` }); continue; }
      approvedOf(k).push(r); added.push({ resource: r, entry: `approved.${k}`, access: k });
    }
  }
  // Reasons go after read and write, so a new approved block reads in that order. Every entry added here gets an
  // empty reason, even one that had a reason for a read: a new write needs the team's word on the write, and until
  // then the build rejects the key in both lists.
  const cleared: string[] = [];
  for (const r of added.map((a) => a.resource).sort()) {
    const old = reasons()[r];
    if (typeof old === 'string' && old.trim()) cleared.push(r);
    reasons()[r] = '';
  }
  // Window globals: a request in globals.requestedPermissions, never an approval. A global the team archived within
  // the retention window is put back as it was instead (its approval comes back with it); past the window it's a new request.
  const globals = [...new Set([...writes, ...reads].filter((r) => r.startsWith('win::')))].sort();
  const restored: ManifestWriteResult['restored'] = [];
  const now = opts.now ?? new Date();
  const fresh = archivedGlobals(doc).entries.filter((a) => ageDays(a, now) <= (opts.days ?? DEFAULT_RETENTION_DAYS));
  for (const r of globals) {
    const access = writes.includes(r) ? (reads.includes(r) ? 'readwrite' : 'write') : 'read';
    // The newest entry per list, as permissions restore does.
    const back = [...new Map(fresh.filter((a) => a.key === r.slice(5)).sort((a, b) => a.archivedAt.localeCompare(b.archivedAt)).map((a) => [a.from, a])).values()];
    if (back.length) {
      for (const a of back) { putBack(doc, a); restored.push({ resource: r, access: a.access, archivedAt: a.archivedAt }); }
      doc.globals.archived = doc.globals.archived.filter((x: any) => !(x && x.key === r.slice(5)));
      if (!doc.globals.archived.length) delete doc.globals.archived;
      if ((!writes.includes(r) || manifestRequests(doc as CrosshairsManifest, r, 'write')) && (!reads.includes(r) || manifestRequests(doc as CrosshairsManifest, r, 'read'))) continue;
    }
    doc.globals ??= {}; doc.globals.requestedPermissions ??= [];
    if (doc.globals.requestedPermissions.length >= MAX_PERMS) { skipped.push({ resource: r, access: writes.includes(r) ? 'write' : 'read', reason: `globals.requestedPermissions is full (${MAX_PERMS} entries)` }); continue; }
    doc.globals.requestedPermissions.push({ key: r.slice(5), access, reason: '' });
    added.push({ resource: r, entry: 'globals.requestedPermissions', access });
  }

  if (added.length || restored.length) await saveManifest(file, text, doc);
  const { rejected } = rejectUnjustified(doc);
  const truncatedSessions = store.sessions.filter((l) => !!(l.snap as any).trailTruncated).length;
  skipped.sort((a, b) => a.resource.localeCompare(b.resource) || a.access.localeCompare(b.access));
  return { cliSchemaVersion: CLI_SCHEMA_VERSION, kind: 'manifest-write', mfe, file: relative(cwd, file) || file, added, skipped, rejected, restored, cleared, truncatedSessions, ok: !skipped.length };
}

export function fmtManifestWrite(r: ManifestWriteResult): string {
  const L = [`Manifest write · ${r.mfe} · ${r.file}`];
  if (r.restored?.length) L.push('', ...r.restored.map((x) => `~ restored from globals.archived: ${x.resource.slice(5)} (${x.access}, archived ${x.archivedAt})`));
  if (!r.added.length && !r.restored?.length) L.push('No changes: every access that can be written is already in the manifest.');
  else {
    L.push('', ...r.added.map((a) => (a.entry === 'globals.requestedPermissions' ? `+ ${a.entry}: ${a.resource.slice(5)} (${a.access}), reason ""` : `+ ${a.entry}: ${a.resource}, approved.reasons ""`)));
  }
  if (r.cleared.length) L.push('', 'Reason emptied, because the key now covers a new access too (the build rejects the key in both lists until you write a new reason):', ...r.cleared.map((c) => `  ${c}`));
  if (r.skipped.length) L.push('', 'Not written (decide these by hand):', ...r.skipped.map((s) => `  ${s.resource} (${s.access}): ${s.reason}`));
  if (r.truncatedSessions) L.push('', `Partial evidence: the trail dropped older events in ${r.truncatedSessions} session(s), so some accesses may be missing. Run the tests again to see the rest.`);
  if (r.rejected.length) L.push('', `No reason yet for ${r.rejected.length} request(s): ${r.rejected.join(', ')}.`, 'The build rejects each one, with the reason "no justification", until you write why the MFE needs it. Review the diff and commit.');
  return L.join('\n');
}
