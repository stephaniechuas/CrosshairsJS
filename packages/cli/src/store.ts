import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { migrateArtifact, redactArtifact, isSensitiveKey, withBoundary, type Snapshot, type Incident, type Envelope } from '@crosshairsjs/runtime';
import { validateArtifact } from '@crosshairsjs/dev-middleware';

/**
 * Offline artifact store: everything the CLI and dashboard read. Files are migrated (schemaVersion 1 -> 2),
 * validated strictly against the versioned schemas and re-redacted before use. Invalid or unreadable files
 * are skipped and listed in `problems`, so a report can say what it could not include instead of failing.
 */
export interface LoadedSnapshot { file: string; snap: Snapshot; migratedFrom: number | null }
export interface LoadedIncident { file: string; inc: Incident; migratedFrom: number | null }
export interface Store {
  dir: string;
  latest: LoadedSnapshot | null;
  sessions: LoadedSnapshot[];
  incidents: LoadedIncident[];
  problems: Array<{ file: string; problem: string }>;
  /** True when only latest.json exists (no dev-middleware persistence or sink): fleet views are current-session only. */
  currentSessionOnly: boolean;
}

/** Every value printed by the CLI goes through the same redaction as the browser (last line of defense). */
export function clean<T>(v: T): T {
  const out = withBoundary('cli', () => redactArtifact(v)) as any;
  const fix = (e: any) => { if (e && typeof e.resource === 'string' && isSensitiveKey(e.resource)) { if ('before' in e) e.before = '[REDACTED]'; if ('after' in e) e.after = '[REDACTED]'; } };
  for (const e of out?.trail ?? []) fix(e);
  for (const l of Object.values(out?.governanceViolationsByResource ?? {})) for (const x of l as any[]) fix(x);
  return out;
}

async function readJson(file: string): Promise<unknown> { return JSON.parse(await readFile(file, 'utf8')); }

export async function loadArtifact<T>(file: string, kind: 'latest' | 'incident', problems?: Store['problems']): Promise<{ value: T; migratedFrom: number | null } | null> {
  let raw: unknown;
  try { raw = await readJson(file); } catch (e: any) {
    if (e?.code === 'ENOENT') throw e;
    problems?.push({ file, problem: `unreadable: ${String(e?.message ?? e).slice(0, 80)}` });
    return null;
  }
  const m = migrateArtifact(raw);
  if (m.kind !== kind) { problems?.push({ file, problem: `not a ${kind} artifact` }); return null; }
  const v = validateArtifact(kind, m.artifact);
  if (!v.ok) { problems?.push({ file, problem: `schema: ${v.errors.slice(0, 3).join('; ')}` }); return null; }
  return { value: clean(m.artifact as T), migratedFrom: m.from !== m.to ? m.from : null };
}

async function listJson(dir: string): Promise<string[]> {
  try { return (await readdir(dir)).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
}

export async function loadStore(dir: string): Promise<Store> {
  const problems: Store['problems'] = [];
  const store: Store = { dir, latest: null, sessions: [], incidents: [], problems, currentSessionOnly: true };
  try {
    const l = await loadArtifact<Snapshot>(join(dir, 'latest.json'), 'latest', problems);
    if (l) store.latest = { file: 'latest.json', snap: l.value, migratedFrom: l.migratedFrom };
  } catch { /* no latest.json */ }
  let sessionDirs: string[] = [];
  try { sessionDirs = (await readdir(join(dir, 'sessions'))).sort(); } catch { /* none */ }
  for (const s of sessionDirs) {
    try { if (!(await stat(join(dir, 'sessions', s))).isDirectory()) continue; } catch { continue; }
    for (const f of await listJson(join(dir, 'sessions', s))) {
      const rel = `sessions/${s}/${f}`;
      try {
        const l = await loadArtifact<Snapshot>(join(dir, rel), 'latest', problems);
        if (l) store.sessions.push({ file: rel, snap: l.value, migratedFrom: l.migratedFrom });
      } catch { problems.push({ file: rel, problem: 'unreadable' }); }
    }
  }
  if (store.sessions.length) store.currentSessionOnly = false;
  else if (store.latest) store.sessions.push(store.latest); // latest.json only: one session
  for (const f of await listJson(join(dir, 'incidents'))) {
    try {
      const l = await loadArtifact<Incident>(join(dir, 'incidents', f), 'incident', problems);
      if (l) store.incidents.push({ file: `incidents/${f}`, inc: l.value, migratedFrom: l.migratedFrom });
    } catch { problems.push({ file: `incidents/${f}`, problem: 'unreadable' }); }
  }
  if (!store.incidents.length) {
    try {
      const l = await loadArtifact<Incident>(join(dir, 'incident-latest.json'), 'incident', problems);
      if (l) store.incidents.push({ file: 'incident-latest.json', inc: l.value, migratedFrom: l.migratedFrom });
    } catch { /* none */ }
  }
  // Order sessions by start time, then seq, so "first seen" and "last seen" are deterministic.
  store.sessions.sort((a, b) => a.snap.envelope.instance.startedAt.localeCompare(b.snap.envelope.instance.startedAt) || a.file.localeCompare(b.file));
  store.incidents.sort((a, b) => a.inc.incidentId.localeCompare(b.inc.incidentId));
  return store;
}

export interface Scope { sessions: Array<Pick<Envelope, 'sessionId' | 'journeyId' | 'seq'> & { instanceId: string; degraded: boolean }>; incidents: number; currentSessionOnly: boolean; problems: Store['problems']; degradedSessions: number }

/** The identity scope of an aggregate output: every envelope it covers. */
export function scopeOf(store: Store): Scope {
  const sessions = store.sessions.map((s) => ({ sessionId: s.snap.envelope.sessionId, instanceId: s.snap.envelope.instance.instanceId, journeyId: s.snap.envelope.journeyId, seq: s.snap.envelope.seq, degraded: !!s.snap.health?.latest?.degraded }));
  return { sessions, incidents: store.incidents.length, currentSessionOnly: store.currentSessionOnly, problems: store.problems, degradedSessions: sessions.filter((s) => s.degraded).length };
}
