import { createServer, type Server } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { crosshairsDevMiddleware, ARTIFACT_PATH } from '@crosshairsjs/dev-middleware';
import { loadStore } from './store.js';
import { dashboardData, renderDashboard } from './dashboard.js';

/**
 * Workflow helpers, decoupled from the offline core (impact, explain, report… never need them):
 *  - `crosshairs collector`: a standalone persistence sink for hosted SIT/UAT (the dev middleware plus the
 *    dashboard at GET /). Binds to 127.0.0.1 unless told otherwise; cross-origin senders must be allowlisted.
 *  - `crosshairs request`: copies a collector's persisted artifacts into a local directory, so every offline
 *    query works against them.
 */
export async function startCollector(o: { dir: string; port: number; host?: string; allowOrigins?: string[]; base?: string }): Promise<{ server: Server; url: string }> {
  const base = o.base ?? '/__crosshairs';
  const mw = crosshairsDevMiddleware({ dir: o.dir, base, serveArtifacts: true, allowOrigins: o.allowOrigins ?? [] });
  const server = createServer(async (req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    if (url === '/' || url === '/dashboard') {
      try {
        const html = renderDashboard(dashboardData(await loadStore(o.dir), `${base}/artifacts/`));
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        return res.end(html);
      } catch (e: any) { res.statusCode = 500; return res.end(`dashboard error: ${String(e?.message ?? e).slice(0, 200)}`); }
    }
    if (url === '/healthz') { res.setHeader('content-type', 'application/json'); return res.end('{"ok":true}'); }
    return mw(req, res, () => { res.statusCode = 404; res.end('not found'); });
  });
  await new Promise<void>((r) => server.listen(o.port, o.host ?? '127.0.0.1', r));
  const addr = server.address() as any;
  return { server, url: `http://${o.host ?? '127.0.0.1'}:${addr.port}` };
}


export interface RequestResult { cliSchemaVersion: 2; kind: 'request'; from: string; dir: string; files: string[]; failed: string[] }

export async function requestArtifacts(o: { from: string; dir: string; fetchImpl?: typeof fetch }): Promise<RequestResult> {
  const f = o.fetchImpl ?? fetch;
  const u = new URL(o.from);
  if (!/^https?:$/.test(u.protocol)) throw new Error('--from must be an http(s) collector URL');
  const base = u.href.replace(/\/$/, '');
  const ixRes = await f(`${base}/artifacts`);
  if (!ixRes.ok) throw new Error(`collector answered ${ixRes.status} for ${base}/artifacts (is it started with artifact serving?)`);
  const ix = await ixRes.json() as any;
  const wanted = new Set<string>(['index.json', 'latest.json']);
  for (const s of ix?.sessions ?? []) { if (typeof s?.file === 'string') wanted.add(s.file); if (typeof s?.eventsFile === 'string' && s.eventsPersisted) wanted.add(s.eventsFile); }
  for (const i of ix?.incidents ?? []) if (typeof i?.file === 'string') wanted.add(i.file);
  const files: string[] = []; const failed: string[] = [];
  for (const rel of [...wanted].sort()) {
    if (!ARTIFACT_PATH.test(rel)) { failed.push(rel); continue; }
    try {
      const r = await f(`${base}/artifacts/${rel}`);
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
