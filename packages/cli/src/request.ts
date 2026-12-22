import { mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { ARTIFACT_PATH } from '@crosshairsjs/dev-middleware';

/**
 * `crosshairs request`: copies the artifacts that a sink serves into a local directory, so that every offline command
 * works on them. The sink must serve `GET <base>/artifacts` and `GET <base>/artifacts/<file>`, as the dev middleware
 * does with `serveArtifacts: true`. Headers go to the `--from` origin only and are never printed.
 */
export interface RequestResult { cliSchemaVersion: 2; kind: 'request'; from: string; dir: string; files: string[]; failed: string[] }

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * Parses curl-style `Name: value` headers. `@path` reads one header per line from a file, so a token stays out of
 * shell history and the process list. Throws on a malformed header without echoing any part of it.
 */
export function parseHeaders(raw: string[], token?: string, readFile: (p: string) => string = (p) => readFileSync(p, 'utf8')): Record<string, string> {
  const out: Record<string, string> = {};
  const lines: Array<{ h: string; n: number }> = [];
  raw.forEach((h, n) => {
    if (!h.startsWith('@')) { lines.push({ h, n: n + 1 }); return; }
    let text: string;
    try { text = readFile(h.slice(1)); } catch { throw new Error(`--header ${n + 1}: can't read the header file`); }
    for (const line of text.split(/\r?\n/)) if (line.trim()) lines.push({ h: line, n: n + 1 });
  });
  for (const { h, n } of lines) {
    const i = h.indexOf(':');
    const name = i > 0 ? h.slice(0, i).trim() : '';
    const value = i > 0 ? h.slice(i + 1).trim() : '';
    if (!HEADER_NAME.test(name) || /[\r\n\0]/.test(value)) throw new Error(`--header ${n} must look like "Name: value"`);
    out[name] = value;
  }
  const hasAuth = Object.keys(out).some((k) => k.toLowerCase() === 'authorization');
  if (token && !hasAuth) out.Authorization = `Bearer ${token}`;
  return out;
}

export async function requestArtifacts(o: { from: string; dir: string; headers?: Record<string, string>; fetchImpl?: typeof fetch }): Promise<RequestResult> {
  const f = o.fetchImpl ?? fetch;
  const u = new URL(o.from);
  if (!/^https?:$/.test(u.protocol)) throw new Error('--from must be an http(s) sink URL');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol === 'http:' && !local && Object.keys(o.headers ?? {}).length) throw new Error('headers are sent only over https, or over http to localhost');
  const base = u.href.replace(/\/$/, '');
  const init = { headers: o.headers ?? {}, redirect: 'error' as const };
  const ixRes = await f(`${base}/artifacts`, init);
  if (!ixRes.ok) throw new Error(`the sink answered ${ixRes.status} for ${base}/artifacts (does it serve artifacts, and are the headers right?)`);
  const ix = await ixRes.json() as any;
  const wanted = new Set<string>(['index.json', 'latest.json']);
  for (const s of ix?.sessions ?? []) { if (typeof s?.file === 'string') wanted.add(s.file); if (typeof s?.eventsFile === 'string' && s.eventsPersisted) wanted.add(s.eventsFile); }
  for (const i of ix?.incidents ?? []) if (typeof i?.file === 'string') wanted.add(i.file);
  const files: string[] = []; const failed: string[] = [];
  for (const rel of [...wanted].sort()) {
    if (!ARTIFACT_PATH.test(rel)) { failed.push(rel); continue; }
    try {
      const r = await f(`${base}/artifacts/${rel}`, init);
      if (!r.ok) { failed.push(rel); continue; }
      const text = await r.text();
      // Only JSON (or JSON lines) is written, and only to the allowlisted paths.
      if (rel.endsWith('.jsonl')) { for (const line of text.split('\n')) if (line.trim()) JSON.parse(line); } else JSON.parse(text);
      await mkdir(dirname(join(o.dir, rel)), { recursive: true });
      await writeFile(join(o.dir, rel), text);
      files.push(rel);
    } catch { failed.push(rel); }
  }
  return { cliSchemaVersion: 2, kind: 'request', from: base, dir: o.dir, files, failed };
}
