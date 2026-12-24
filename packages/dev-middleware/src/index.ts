import { mkdir, writeFile, rename, readFile, readdir, stat, rm, appendFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import Ajv2020Mod from 'ajv/dist/2020.js';
import { redactArtifact, serializeArtifact, isSensitiveKey, migrateArtifact, withBoundary, type Incident } from '@crosshairsjs/runtime';
import { explainIncident, formatHeadline, type ExplainResult } from './explain.js';

export interface MiddlewareOptions {
  /** Output directory (default: <cwd>/.crosshairs). */
  dir?: string;
  /** Validate against schemas/latest.schema.json and schemas/incident.schema.json (default true). */
  validate?: boolean;
  /** Reject bodies above this size (default 5 MB). */
  maxBytes?: number;
  /** Path prefix (default /__crosshairs). */
  base?: string;
  onWrite?: (file: string) => void;
  /**
   * Serve persisted artifacts read-only at GET <base>/artifacts (for `crosshairs request` and the dashboard).
   * Off by default: serving artifacts is egress, so a sink that `crosshairs request` reads from opts in explicitly.
   */
  serveArtifacts?: boolean;
  /** Origins allowed to POST cross-origin (CORS). Default: none (same-origin only). */
  allowOrigins?: string[];
  /**
   * Extra request headers that a cross-origin send may carry, such as `authorization` or a gateway header. The runtime
   * sends `content-type` always, so it is allowed without listing it. Default: none.
   */
  allowHeaders?: string[];
  /** Answer cross-origin requests with `access-control-allow-credentials: true`, for a sink that uses `credentials: 'include'`. Default false. */
  allowCredentials?: boolean;
  /** Keep at most this many per-instance session files; the oldest are pruned (default 500). */
  retain?: number;
  /**
   * Print the first lines of `crosshairs explain` when an incident arrives, after the response is sent.
   * Default: on, except when NODE_ENV is "production". Pass false for a platform sink, or a function to send the
   * text to your own logger (for example Rsbuild's). Repeats are collapsed: see `announcer`.
   */
  announce?: boolean | ((text: string, result: ExplainResult) => void);
}

/** Storm limits for the incident headline: same fingerprint within this window prints one short line, at most this many lines a minute. */
export const ANNOUNCE_REPEAT_MS = 30_000;
export const ANNOUNCE_PER_MINUTE = 5;

/**
 * Builds the incident headline printer the middleware uses. Never throws: if explaining fails it prints one fallback
 * line, and if a custom `announce` function throws it falls back to the console. Reads only the scrubbed body.
 */
export function announcer(opt: MiddlewareOptions['announce'], log: (s: string) => void = (s) => console.log(s)) {
  const on = opt === undefined ? process.env.NODE_ENV !== 'production' : opt !== false;
  const seenIds: string[] = [];
  const lastByFp = new Map<string, { t: number; count: number }>();
  let windowStart = 0; let printed = 0; let held = 0;
  // Every line, notices included, goes to the custom function when there is one, and to the console otherwise.
  const emit = (text: string, r: ExplainResult | null) => {
    if (typeof opt === 'function') { try { opt(text, r as ExplainResult); return; } catch { /* fall back to the console */ } }
    log(text);
  };
  return function announce(raw: Incident): void {
    if (!on) return;
    // Page text can carry escape codes, newlines or bidi marks; clean every string before formatting so a crafted
    // error can't rewrite the terminal or print a fake command line.
    const inc = cleanText(raw) as Incident;
    const id = typeof inc?.incidentId === 'string' ? inc.incidentId : 'unknown';
    // The store names an unsafe id incidents/unknown.json, so point the command at latest instead of a file that doesn't exist.
    const cmd = SAFE.test(id) ? id : 'latest';
    if (seenIds.includes(id)) return; // a retried POST of the same incident
    seenIds.push(id); if (seenIds.length > 200) seenIds.shift();
    const now = Date.now();
    if (now - windowStart >= 60_000) {
      if (held) emit(`Crosshairs: ${held} more incident(s) arrived while quiet. List them: npx crosshairs incidents`, null);
      windowStart = now; printed = 0; held = 0;
    }
    if (printed >= ANNOUNCE_PER_MINUTE) {
      if (!held) emit('Crosshairs: incidents are arriving fast, so I am quiet for up to a minute. List them: npx crosshairs incidents', null);
      held++; return;
    }
    printed++;
    const fp = typeof inc?.fingerprint === 'string' && inc.fingerprint ? inc.fingerprint : null;
    const prev = fp ? lastByFp.get(fp) : undefined;
    // The window counts from the last full block, so a crash that keeps coming back gets a full block every 30 seconds.
    if (fp && prev && now - prev.t < ANNOUNCE_REPEAT_MS) {
      prev.count++;
      return emit(`Crosshairs: the same crash again (×${prev.count}): npx crosshairs explain ${cmd}`, null);
    }
    if (fp) { lastByFp.delete(fp); lastByFp.set(fp, { t: now, count: 1 }); if (lastByFp.size > 200) lastByFp.delete(lastByFp.keys().next().value!); }
    let r: ExplainResult | null = null; let text: string;
    try { r = explainIncident(inc); text = `\nCrosshairs caught a crash\n${formatHeadline(r, cmd)}\n`; }
    catch { text = `Crosshairs caught a crash (${cmd}) but could not summarise it. Run: npx crosshairs explain ${cmd}`; }
    emit(text, r);
  };
}

const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
function cleanText(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.replace(UNSAFE_TEXT, '?');
  if (!v || typeof v !== 'object' || depth > 12) return v;
  if (Array.isArray(v)) return v.map((x) => cleanText(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = cleanText(x, depth + 1);
  return out;
}

const here = dirname(fileURLToPath(import.meta.url));
function loadSchema(name: string): object {
  for (const p of [join(here, 'schemas', name), join(here, '..', '..', '..', 'schemas', name)]) {
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch { /* try next */ }
  }
  throw new Error(`schema ${name} not found`);
}

const Ajv2020: any = (Ajv2020Mod as any).default ?? Ajv2020Mod;
export type SchemaKind = 'latest' | 'incident' | 'explain' | 'cli' | 'artifact' | 'manifest';
let validators: Record<SchemaKind, any> | null = null;
function getValidators() {
  if (!validators) {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    validators = {
      latest: ajv.compile(loadSchema('latest.schema.json')), incident: ajv.compile(loadSchema('incident.schema.json')),
      explain: ajv.compile(loadSchema('explain.schema.json')), cli: ajv.compile(loadSchema('cli.schema.json')),
      artifact: ajv.compile(loadSchema('artifact.schema.json')), manifest: ajv.compile(loadSchema('crosshairs.manifest.schema.json')),
    };
  }
  return validators;
}

/** Defense in depth: re-redact, force sensitive resources' previews to [REDACTED]. */
export function scrubArtifact<T>(body: T): T {
  const out = withBoundary('middleware', () => redactArtifact(body)) as any;
  const fix = (e: any) => {
    if (e && typeof e.resource === 'string' && isSensitiveKey(e.resource)) { if ('before' in e) e.before = '[REDACTED]'; if ('after' in e) e.after = '[REDACTED]'; }
  };
  for (const e of out?.trail ?? []) fix(e);
  for (const list of Object.values(out?.governanceViolationsByResource ?? {})) for (const v of list as any[]) fix(v);
  return out;
}

export function validateArtifact(kind: SchemaKind, body: unknown): { ok: boolean; errors: string[] } {
  const v = getValidators()[kind];
  const ok = v(body) as boolean;
  return { ok, errors: ok ? [] : (v.errors ?? []).slice(0, 20).map((e: any) => `${e.instancePath || '/'} ${e.message}`) };
}

async function atomicWrite(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(Object.assign(new Error('payload too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const SAFE = /^[A-Za-z0-9._-]{1,80}$/;
/** Paths the middleware may serve (and `crosshairs request` may write). Nothing else under the directory. */
export const ARTIFACT_PATH = /^(index\.json|latest\.json|incident-latest\.json|incidents\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.json|sessions\/[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(json|events\.jsonl))$/;
const safeName = (s: unknown, fallback: string) => (typeof s === 'string' && SAFE.test(s) ? s : fallback);

export interface IndexEntry {
  sessionId: string; instanceId: string; journeyId: string; env: string; seq: number; startedAt: string; runtimeVersion: string;
  file: string; degraded: boolean; cards: { info: number; yellow: number; red: number }; incident: string | null; migratedFrom: number | null;
  /** Trail events appended to <file>.events.jsonl, and events that never reached this store (gaps between flushes). */
  eventsPersisted: number; eventsLost: number; eventsFile: string;
}
export interface ArtifactIndex { indexVersion: 1; sessions: IndexEntry[]; incidents: Array<{ incidentId: string; sessionId: string; journeyId: string; file: string; causalityStatus: string; fingerprint: string }> }

/** Reads `<dir>/index.json` (or an empty index). */
export async function readIndex(dir: string): Promise<ArtifactIndex> {
  try {
    const j = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'));
    if (j && j.indexVersion === 1 && Array.isArray(j.sessions) && Array.isArray(j.incidents)) return j;
  } catch { /* none yet */ }
  return { indexVersion: 1, sessions: [], incidents: [] };
}

/**
 * Connect/Express-compatible middleware for the dev server, and a reference for the routes a platform sink implements:
 *   POST <base>/flush    -> latest.json, sessions/<sessionId>/<instanceId>.json, index.json
 *   POST <base>/incident -> incident-latest.json, incidents/<incidentId>.json, index.json
 *   GET  <base>/artifacts[/<file>] (only with serveArtifacts) -> read-only index and artifacts
 * Older (schemaVersion 1) artifacts are migrated before validation. Writes are atomic and idempotent:
 * a retried or overlapping flush for the same instance with an older seq is acknowledged and ignored.
 */
export function crosshairsDevMiddleware(opts: MiddlewareOptions = {}) {
  const dir = opts.dir ?? join(process.cwd(), '.crosshairs');
  const base = opts.base ?? '/__crosshairs';
  const max = opts.maxBytes ?? 5 * 1024 * 1024;
  const validate = opts.validate ?? true;
  const retain = Math.max(10, opts.retain ?? 500);
  const allow = new Set(opts.allowOrigins ?? []);
  const allowHeaders = ['content-type', ...(opts.allowHeaders ?? [])
    .map((h) => String(h).trim().toLowerCase())
    .filter((h) => /^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(h) && h !== 'content-type')].join(', ');
  let chain: Promise<unknown> = Promise.resolve(); // serialize index updates
  const locked = <T>(fn: () => Promise<T>): Promise<T> => { const p = chain.then(fn, fn); chain = p.catch(() => undefined); return p; };
  const announce = announcer(opts.announce);

  async function updateIndex(mut: (ix: ArtifactIndex) => void) {
    const ix = await readIndex(dir);
    mut(ix);
    ix.sessions.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.instanceId.localeCompare(b.instanceId));
    ix.incidents.sort((a, b) => a.incidentId.localeCompare(b.incidentId));
    // Retention: prune the oldest instance files past `retain`.
    while (ix.sessions.length > retain) {
      const old = ix.sessions.shift()!;
      try { await rm(join(dir, old.file)); } catch { /* already gone */ }
      try { await rm(join(dir, old.eventsFile)); } catch { /* none */ }
    }
    await atomicWrite(join(dir, 'index.json'), serializeArtifact(ix) + '\n');
  }

  return async function crosshairs(req: IncomingMessage, res: ServerResponse, next?: (err?: unknown) => void) {
    const url = (req.url ?? '').split('?')[0];
    if (!url.startsWith(base + '/')) return next ? next() : undefined;
    const route = url.slice(base.length + 1);
    const origin = String(req.headers.origin ?? '');
    if (origin && allow.has(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'origin');
      res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
      res.setHeader('access-control-allow-headers', allowHeaders);
      if (opts.allowCredentials) res.setHeader('access-control-allow-credentials', 'true');
    }
    const send = (status: number, body: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    if (req.method === 'OPTIONS') { res.statusCode = origin && allow.has(origin) ? 204 : 403; return res.end(); }
    if (req.method === 'GET' && (route === 'artifacts' || route.startsWith('artifacts/'))) {
      if (!opts.serveArtifacts) return send(404, { error: 'artifact serving is disabled' });
      const rel = route === 'artifacts' ? 'index.json' : route.slice('artifacts/'.length);
      if (!ARTIFACT_PATH.test(rel)) return send(400, { error: 'bad path' });
      try { res.statusCode = 200; res.setHeader('content-type', rel.endsWith('.jsonl') ? 'application/x-ndjson' : 'application/json'); return res.end(await readFile(join(dir, rel))); }
      catch { return send(404, { error: 'not found' }); }
    }
    if (req.method !== 'POST' || (route !== 'flush' && route !== 'incident')) return send(404, { error: 'not found' });
    const host = String(req.headers.host ?? '');
    // A sandboxed frame or a file:// page sends Origin: null. It can post without a preflight, so it is refused unless listed.
    if (origin && !allow.has(origin) && origin !== `http://${host}` && origin !== `https://${host}`) return send(403, { error: 'origin not allowed' });
    try {
      const raw = await readBody(req, max);
      let body: any;
      try { body = JSON.parse(raw); } catch { return send(400, { error: 'invalid JSON' }); }
      const kind = route === 'flush' ? 'latest' : 'incident';
      const mig = migrateArtifact(body);
      const clean = scrubArtifact(mig.artifact) as any;
      if (validate) {
        const v = validateArtifact(kind, clean);
        if (!v.ok) return send(422, { error: 'schema validation failed', details: v.errors });
      }
      const text = serializeArtifact(clean) + '\n';
      const files: string[] = [];
      const envl = clean.envelope ?? {};
      const sid = safeName(envl.sessionId, 'unknown-session');
      return await locked(async () => {
        if (kind === 'latest') {
          const iid = safeName(envl.instance?.instanceId, 'unknown-instance');
          const rel = `sessions/${sid}/${iid}.json`;
          const ix = await readIndex(dir);
          const prev = ix.sessions.find((x) => x.sessionId === sid && x.instanceId === iid);
          if (prev && prev.seq > clean.seq) return send(200, { ok: true, deduped: true, files: [] });
          files.push(join(dir, 'latest.json'), join(dir, rel));
          for (const f of files) { await atomicWrite(f, text); opts.onWrite?.(f); }
          // History: append the trail events this store hasn't seen yet, and count any gap honestly.
          const evRel = `sessions/${sid}/${iid}.events.jsonl`;
          const lastSeen = prev?.seq ?? 0;
          const fresh = (clean.trail ?? []).filter((e: any) => e.seq > lastSeen);
          const firstHeld = clean.trail?.[0]?.seq ?? lastSeen + 1;
          const lost = Math.max(0, firstHeld - (lastSeen + 1)) + (prev?.eventsLost ?? 0);
          if (fresh.length) {
            await mkdir(join(dir, 'sessions', sid), { recursive: true });
            await appendFile(join(dir, evRel), fresh.map((e: any) => JSON.stringify(e)).join('\n') + '\n');
            files.push(join(dir, evRel));
          }
          await updateIndex((x) => {
            x.sessions = x.sessions.filter((e) => !(e.sessionId === sid && e.instanceId === iid));
            x.sessions.push({
              sessionId: sid, instanceId: iid, journeyId: String(envl.journeyId ?? ''), env: String(clean.env), seq: clean.seq,
              startedAt: String(envl.instance?.startedAt ?? ''), runtimeVersion: String(envl.instance?.runtimeVersion ?? ''), file: rel,
              degraded: !!clean.health?.latest?.degraded, cards: clean.cards, incident: clean.incident?.incidentId ?? null, migratedFrom: mig.from !== mig.to ? mig.from : null,
              eventsPersisted: (prev?.eventsPersisted ?? 0) + fresh.length, eventsLost: lost, eventsFile: evRel,
            });
          });
        } else {
          const id = safeName(clean.incidentId, 'unknown');
          const rel = `incidents/${id}.json`;
          files.push(join(dir, 'incident-latest.json'), join(dir, rel));
          for (const f of files) { await atomicWrite(f, text); opts.onWrite?.(f); }
          await updateIndex((x) => {
            x.incidents = x.incidents.filter((e) => e.incidentId !== id);
            x.incidents.push({ incidentId: id, sessionId: sid, journeyId: String(envl.journeyId ?? ''), file: rel, causalityStatus: clean.causalityStatus, fingerprint: clean.fingerprint });
          });
          // After the response: the browser never waits on the terminal, and a failure here can't change the answer.
          setImmediate(() => { try { announce(clean); } catch { /* announcer never throws; belt and braces */ } });
        }
        return send(200, { ok: true, files: files.map((f) => f.slice(dir.length + 1).split('\\').join('/')), ...(mig.from !== mig.to ? { migratedFrom: mig.from } : {}) });
      });
    } catch (e: any) {
      return send(e?.status ?? 500, { error: String(e?.message ?? e) });
    }
  };
}

/** Lists persisted per-instance snapshot files (for tools that don't use the index). */
export async function listSessionFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  try {
    for (const s of await readdir(join(dir, 'sessions'))) {
      try { if (!(await stat(join(dir, 'sessions', s))).isDirectory()) continue; } catch { continue; }
      for (const f of await readdir(join(dir, 'sessions', s))) if (f.endsWith('.json')) out.push(`sessions/${s}/${f}`);
    }
  } catch { /* none */ }
  return out.sort();
}

export default crosshairsDevMiddleware;
