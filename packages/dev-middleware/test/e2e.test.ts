// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, type Crosshairs } from '@crosshairsjs/runtime';
import { crosshairsDevMiddleware, validateArtifact } from '../src/index.js';
import { main as cli } from '../../cli/src/index.js';

const SECRET = 'CANARY-tok-91f2e7a3';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJDQU5BUlkifQ.c2lnbmF0dXJlLWNhbmFyeQ';
let server: Server; let base = ''; let dir = ''; let cx: Crosshairs;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cx-'));
  const mw = crosshairsDevMiddleware({ dir });
  server = createServer((req, res) => mw(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as any).port}/__crosshairs`;
  cx = boot({ env: 'dev', activate: true, autoFlush: false, sinkUrl: base, manifests: [
    { mfe: 'remote-react', ownerTeam: 'team-cart', buildId: 'rr-1', approved: { write: ['storage::local::shared:prefs', 'storage::local::rr:*'] } },
    { mfe: 'remote-angular', ownerTeam: 'team-checkout', buildId: 'ra-1', approved: { read: ['storage::local::shared:*'], write: ['storage::local::shared:prefs'] } },
  ] })!;
  const m = (mfe: string, symbol: string, enclosingComponent: string | null = null) => ({ mfe, file: `src/${symbol}.ts`, line: 3, symbol, enclosingComponent });
  cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: { code: 'SGD', symbol: 'S$' } })), m('remote-angular', 'initPrefs'))();
  cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: 'USD', note: `Bearer ${SECRET}` })), m('remote-react', 'Prefs.save', 'Prefs'))();
  cx.wrapFn(() => localStorage.setItem('authToken', JWT), m('remote-react', 'login'))();
  let err: unknown;
  try { cx.wrapFn(() => JSON.parse(localStorage.getItem('shared:prefs')!).currency.symbol.toUpperCase(), m('remote-angular', 'CheckoutComponent.total', 'CheckoutComponent'))(); } catch (e) { err = e; }
  cx.reportError(err, { source: 'angular.ErrorHandler', mfe: 'remote-angular' });
  expect(await cx.flush()).toBe(true);
});
afterAll(() => { cx.reset(); server.close(); });

describe('dev middleware', () => {
  it('feat-0015:happy writes schema-valid, key-sorted latest.json and incident files', () => {
    const latest = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
    const incident = JSON.parse(readFileSync(join(dir, 'incident-latest.json'), 'utf8'));
    expect(validateArtifact('latest', latest)).toEqual({ ok: true, errors: [] });
    expect(validateArtifact('incident', incident)).toEqual({ ok: true, errors: [] });
    expect(Object.keys(latest)).toEqual([...Object.keys(latest)].sort());
    expect(existsSync(join(dir, 'incidents', `${incident.incidentId}.json`))).toBe(true);
    expect(incident.causalityStatus).toBe('confirmed');
  });
  it('feat-0015:order is deterministic: re-posting the same artifact produces identical bytes', async () => {
    const before = readFileSync(join(dir, 'incident-latest.json'), 'utf8');
    await fetch(`${base}/incident`, { method: 'POST', body: before });
    expect(readFileSync(join(dir, 'incident-latest.json'), 'utf8')).toBe(before);
  });
  it('feat-0015:input rejects unknown properties (additionalProperties: false) and bad JSON', async () => {
    const latest = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
    const r1 = await fetch(`${base}/flush`, { method: 'POST', body: JSON.stringify({ ...latest, transport: 'mf2' }) });
    expect(r1.status).toBe(422);
    const r2 = await fetch(`${base}/flush`, { method: 'POST', body: '{nope' });
    expect(r2.status).toBe(400);
  });
  it('feat-0015:fallback feat-0007:fallback re-redacts on the server even if a client sends a raw secret', async () => {
    const latest = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
    latest.trail[0] = { ...latest.trail[0], kind: 'storage', resource: 'storage::local::api_key', after: SECRET };
    const r = await fetch(`${base}/flush`, { method: 'POST', body: JSON.stringify(latest) });
    expect(r.status).toBe(200);
    expect(readFileSync(join(dir, 'latest.json'), 'utf8')).not.toContain(SECRET);
  });
});

describe('dev middleware CORS for a sink behind an auth gateway', () => {
  it('feat-0015:integration lets the listed headers and credentials through the preflight, and only for an allowed origin', async () => {
    const mw = crosshairsDevMiddleware({ dir: mkdtempSync(join(tmpdir(), 'cx-cors-')), allowOrigins: ['https://app.sit.example'], allowHeaders: ['Authorization', 'X-Tenant', 'bad header'], allowCredentials: true });
    const hdrs: Record<string, string> = {};
    const res: any = { statusCode: 0, setHeader: (k: string, v: string) => { hdrs[k] = v; }, end: () => undefined };
    await mw({ url: '/__crosshairs/flush', method: 'OPTIONS', headers: { origin: 'https://app.sit.example' } } as any, res);
    expect(res.statusCode).toBe(204);
    expect(hdrs['access-control-allow-headers']).toBe('content-type, authorization, x-tenant');
    expect(hdrs['access-control-allow-credentials']).toBe('true');
    const other: Record<string, string> = {};
    const res2: any = { statusCode: 0, setHeader: (k: string, v: string) => { other[k] = v; }, end: () => undefined };
    await mw({ url: '/__crosshairs/flush', method: 'OPTIONS', headers: { origin: 'https://evil.example' } } as any, res2);
    expect(res2.statusCode).toBe(403);
    expect(other['access-control-allow-credentials']).toBeUndefined();
  });
  it('feat-0015:input refuses a post from Origin: null, which a sandboxed frame can send without a preflight', async () => {
    const mw = crosshairsDevMiddleware({ dir: mkdtempSync(join(tmpdir(), 'cx-null-')) });
    const res: any = { statusCode: 0, setHeader: () => undefined, end: () => undefined };
    await mw({ url: '/__crosshairs/flush', method: 'POST', headers: { origin: 'null', host: 'localhost:4100' } } as any, res);
    expect(res.statusCode).toBe(403);
  });
});

describe('agent CLI', () => {
  const run = async (...args: string[]) => { let out = ''; let err = ''; const code = await cli([...args, '--dir', dir], { out: (s) => (out += s + '\n'), err: (s) => (err += s + '\n') }); return { code, out, err }; };
  it('feat-0104:happy impact walks the seam graph with cards and coverage', async () => {
    const r = await run('impact', 'storage::local::shared:prefs', '--depth', '2');
    expect(r.code).toBe(0);
    expect(r.out).toContain('remote-react::src/Prefs.save.ts#Prefs.save');
    expect(r.out).toMatch(/YELLOW\s+cross-mfe-clobber/);
    expect(r.out).toContain('Coverage: storage=active');
    const j = JSON.parse((await run('impact', 'remote-angular', '--json')).out);
    expect(j.cliSchemaVersion).toBe(2);
    expect(j.envelope.sessionId).toMatch(/^s-[0-9a-f]+$/);
  });
  it('feat-0103:happy incident explains the confirmed causal chain', async () => {
    const r = await run('incident', 'latest');
    expect(r.out).toContain('causalityStatus=confirmed card=red enforceable=true');
    expect(r.out).toContain('CONFIRMED: remote-react (team-cart, build rr-1) cross-mfe-clobber on storage::local::shared:prefs');
    expect(r.out).toContain('victim remote-angular journey CheckoutComponent');
  });
  it('feat-0102:happy explain names the writer and victim, and its JSON is schema-valid', async () => {
    const r = await run('explain', 'latest');
    expect(r.code).toBe(0);
    expect(r.out).toContain('causalityStatus: confirmed');
    expect(r.out).toContain('remote-react (team-cart) build rr-1 · src/Prefs.save.ts#Prefs.save, function at line 3');
    expect(r.out).toContain('currency changed from an object with code, symbol to the string "USD"');
    const j = JSON.parse((await run('explain', '--json')).out);
    expect(validateArtifact('explain', j)).toEqual({ ok: true, errors: [] });
    expect(validateArtifact('explain', JSON.parse((await run('explain', '--cards', '--json')).out))).toEqual({ ok: true, errors: [] });
  });
  it('feat-0007:happy never prints raw secrets (ring buffer, ledger, latest.json, incident, CLI)', async () => {
    const all = [readFileSync(join(dir, 'latest.json'), 'utf8'), readFileSync(join(dir, 'incident-latest.json'), 'utf8'),
      (await run('impact', 'storage', '--depth', '3')).out, (await run('incident')).out, (await run('incident', '--json')).out,
      (await run('explain')).out, (await run('explain', '--json')).out, (await run('explain', '--cards')).out, (await run('explain', '--cards', '--json')).out,
      JSON.stringify(cx.snapshot())].join('\n');
    for (const s of [SECRET, JWT, JWT.split('.')[1]]) expect(all).not.toContain(s);
  });
  it('feat-0404:input reset requires --yes and only removes artifacts', async () => {
    expect((await run('reset')).code).toBe(2);
    const r = await run('reset', '--yes');
    expect(r.out).toMatch(/Removed \d+ artifact/);
    expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toEqual([]);
  });
});
