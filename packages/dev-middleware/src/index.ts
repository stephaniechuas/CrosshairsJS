import { mkdir, writeFile, rename } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import Ajv2020Mod from 'ajv/dist/2020.js';
import { redactArtifact, serializeArtifact, isSensitiveKey } from '@crosshairsjs/runtime';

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
}

const here = dirname(fileURLToPath(import.meta.url));
function loadSchema(name: string): object {
  for (const p of [join(here, 'schemas', name), join(here, '..', '..', '..', 'schemas', name)]) {
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch { /* try next */ }
  }
  throw new Error(`schema ${name} not found`);
}

const Ajv2020: any = (Ajv2020Mod as any).default ?? Ajv2020Mod;
let validators: { latest: any; incident: any; explain: any } | null = null;
function getValidators() {
  if (!validators) {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    validators = { latest: ajv.compile(loadSchema('latest.schema.json')), incident: ajv.compile(loadSchema('incident.schema.json')), explain: ajv.compile(loadSchema('explain.schema.json')) };
  }
  return validators;
}

/** Defense in depth: re-redact, force sensitive resources' previews to [REDACTED]. */
export function scrubArtifact<T>(body: T): T {
  const out = redactArtifact(body) as any;
  const fix = (e: any) => {
    if (e && typeof e.resource === 'string' && isSensitiveKey(e.resource)) { if ('before' in e) e.before = '[REDACTED]'; if ('after' in e) e.after = '[REDACTED]'; }
  };
  for (const e of out?.trail ?? []) fix(e);
  for (const list of Object.values(out?.governanceViolationsByResource ?? {})) for (const v of list as any[]) fix(v);
  return out;
}

export function validateArtifact(kind: 'latest' | 'incident' | 'explain', body: unknown): { ok: boolean; errors: string[] } {
  const v = getValidators()[kind];
  const ok = v(body) as boolean;
  return { ok, errors: ok ? [] : (v.errors ?? []).slice(0, 20).map((e: any) => `${e.instancePath || '/'} ${e.message}`) };
}

async function atomicWrite(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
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

/**
 * Connect/Express-compatible middleware for the dev server:
 *   POST /__crosshairs/flush    -> .crosshairs/latest.json
 *   POST /__crosshairs/incident -> .crosshairs/incident-latest.json and .crosshairs/incidents/<id>.json
 * Keys are sorted deterministically before writing.
 */
export function crosshairsDevMiddleware(opts: MiddlewareOptions = {}) {
  const dir = opts.dir ?? join(process.cwd(), '.crosshairs');
  const base = opts.base ?? '/__crosshairs';
  const max = opts.maxBytes ?? 5 * 1024 * 1024;
  const validate = opts.validate ?? true;
  return async function crosshairs(req: IncomingMessage, res: ServerResponse, next?: (err?: unknown) => void) {
    const url = (req.url ?? '').split('?')[0];
    if (!url.startsWith(base + '/')) return next ? next() : undefined;
    const route = url.slice(base.length + 1);
    const send = (status: number, body: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    if (req.method !== 'POST' || (route !== 'flush' && route !== 'incident')) return send(404, { error: 'not found' });
    try {
      const raw = await readBody(req, max);
      let body: any;
      try { body = JSON.parse(raw); } catch { return send(400, { error: 'invalid JSON' }); }
      const kind = route === 'flush' ? 'latest' : 'incident';
      const clean = scrubArtifact(body);
      if (validate) {
        const v = validateArtifact(kind, clean);
        if (!v.ok) return send(422, { error: 'schema validation failed', details: v.errors });
      }
      const text = serializeArtifact(clean) + '\n';
      const files: string[] = [];
      if (kind === 'latest') files.push(join(dir, 'latest.json'));
      else {
        files.push(join(dir, 'incident-latest.json'));
        const id = String(clean.incidentId ?? 'unknown').replace(/[^A-Za-z0-9._-]/g, '_');
        files.push(join(dir, 'incidents', `${id}.json`));
      }
      for (const f of files) { await atomicWrite(f, text); opts.onWrite?.(f); }
      return send(200, { ok: true, files: files.map((f) => f.slice(dir.length + 1)) });
    } catch (e: any) {
      return send(e?.status ?? 500, { error: String(e?.message ?? e) });
    }
  };
}

export default crosshairsDevMiddleware;
