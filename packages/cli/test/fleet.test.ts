// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { ensureManifest } from '../../build-plugin/src/scaffold.js';
import { boot, getCrosshairs, type FnMeta } from '@crosshairsjs/runtime';
import { crosshairsDevMiddleware, validateArtifact, readIndex } from '../../dev-middleware/src/index.js';
import { main, requestArtifacts, parseHeaders, loadStore } from '../src/index.js';
import { report } from '../src/fleet.js';

/**
 * Fleet journeys end to end: three sessions recorded by the real runtime, persisted by the real dev middleware
 * over HTTP, then queried with the CLI. Every --json output is validated against schemas/cli.schema.json.
 */
const here = dirname(fileURLToPath(import.meta.url));
const manifests = [
  { mfe: 'remote-react', ownerTeam: 'team-cart', repository: { url: 'https://github.com/acme/storefront.git', directory: 'apps/cart' }, approved: { read: ['storage::local::shared:*'], write: ['storage::local::rr:*', 'storage::local::shared:prefs'] } },
  { mfe: 'remote-angular', ownerTeam: 'team-checkout', approved: { read: ['storage::local::shared:*'], write: ['storage::local::shared:prefs', 'storage::local::ra:*'] } },
];
const m = (mfe: string, symbol: string, extra: Partial<FnMeta> = {}): FnMeta => ({ mfe, file: `src/${symbol}.ts`, line: 7, symbol, ownerTeam: mfe === 'remote-react' ? 'team-cart' : 'team-checkout', buildId: `${mfe}-b1`, sv: 1, pv: '0.5.0', ...extra });
let server: Server; let base = ''; let dir = ''; let mdir = '';
const SECRET = 'CANARY-fleet-77c1';

async function session(journeyId: string, crash: boolean, clobber = true) {
  sessionStorage.clear(); localStorage.clear();
  const cx = boot({ env: 'sit', activate: true, autoFlush: true, console: false, sinkUrl: base, manifests, journeyId })!;
  cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: { code: 'SGD', symbol: 'S$' } })), m('remote-angular', 'initPrefs'))();
  if (clobber) cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: 'USD' })), m('remote-react', 'Cart.savePrefs', { enclosingComponent: 'Cart' }))();
  cx.wrapFn(() => localStorage.setItem('rr:token', SECRET), m('remote-react', 'login'))();
  cx.wrapFn(() => localStorage.getItem('rr:cart'), m('remote-angular', 'peek'))();
  const container = { init: () => undefined, get: () => () => ({}) };
  cx.attachRemote({ mfe: 'remote-legacy', entryUrl: 'http://localhost:4199/remoteEntry.js', container });
  container.get('./x');
  if (crash) {
    let err: unknown;
    try { cx.wrapFn(() => JSON.parse(localStorage.getItem('shared:prefs')!).currency.symbol.toUpperCase(), m('remote-angular', 'Checkout.total', { enclosingComponent: 'Checkout' }))(); } catch (e) { err = e; }
    cx.reportError(err, { source: 'angular.ErrorHandler', mfe: 'remote-angular' });
  }
  expect(await cx.flush()).toBe(true);
  cx.reset();
}

const run = async (...args: string[]) => {
  let out = ''; let err = '';
  const code = await main([...args, '--dir', dir], { out: (s) => (out += s + '\n'), err: (s) => (err += s + '\n') });
  return { code, out, err, json: () => JSON.parse(out) };
};
const cli = (j: unknown) => expect(validateArtifact('cli', j)).toEqual({ ok: true, errors: [] });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cx-fleet-'));
  mdir = mkdtempSync(join(tmpdir(), 'cx-manifests-'));
  for (const mf of manifests) { mkdirSync(join(mdir, mf.mfe)); writeFileSync(join(mdir, mf.mfe, 'crosshairs.manifest.json'), JSON.stringify(mf.mfe === 'remote-angular' ? { ...mf, repository: 'git@gitlab.com:acme/checkout.git' } : mf)); }
  const mw = crosshairsDevMiddleware({ dir });
  server = createServer((req, res) => mw(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as any).port}/__crosshairs`;
  await session('checkout', true);
  await session('checkout', true);
  await session('browse', false, false);
});
afterAll(() => { getCrosshairs()?.reset(); server.close(); });

describe('dev middleware persistence (§3, §10)', () => {
  it('keeps one snapshot per instance, an append-only event history and an index', async () => {
    const ix = await readIndex(dir);
    expect(ix.sessions).toHaveLength(3);
    expect(ix.incidents).toHaveLength(2);
    for (const s of ix.sessions) {
      expect(existsSync(join(dir, s.file))).toBe(true);
      expect(s.eventsPersisted).toBeGreaterThan(0);
      expect(s.eventsLost).toBe(0);
      const lines = readFileSync(join(dir, s.eventsFile), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines.map((e) => e.seq)).toEqual([...lines.map((e) => e.seq)].sort((a, b) => a - b));
    }
    const all = JSON.stringify(ix) + ix.sessions.map((s) => readFileSync(join(dir, s.file), 'utf8') + readFileSync(join(dir, s.eventsFile), 'utf8')).join('');
    expect(all).not.toContain(SECRET);
  });
  it('dedupes retried or overlapping flushes for the same instance (older seq is ignored)', async () => {
    const ix = await readIndex(dir);
    const snap = JSON.parse(readFileSync(join(dir, ix.sessions[0].file), 'utf8'));
    const older = { ...snap, seq: snap.seq - 1, envelope: { ...snap.envelope, seq: snap.seq - 1 } };
    const r = await (await fetch(`${base}/flush`, { method: 'POST', body: JSON.stringify(older) })).json();
    expect(r).toMatchObject({ ok: true, deduped: true });
  });
  it('migrates a schemaVersion 1 (0.2.0) artifact on receipt', async () => {
    const v1 = JSON.parse(readFileSync(join(here, 'fixtures', 'confirmed-clobber', 'incident-latest.json'), 'utf8'));
    expect(v1.schemaVersion).toBe(1);
    const r = await (await fetch(`${base}/incident`, { method: 'POST', body: JSON.stringify(v1) })).json();
    expect(r).toMatchObject({ ok: true, migratedFrom: 1 });
    const stored = JSON.parse(readFileSync(join(dir, 'incidents', `${v1.incidentId}.json`), 'utf8'));
    expect(stored.schemaVersion).toBe(2);
    expect(stored.envelope.journeyId).toBe('legacy');
  });
});

describe('fleet CLI (§9, §12)', () => {
  it('report: one row per fingerprint, grouped by team, with incidents and fix locations', async () => {
    const r = await run('report', '--json'); cli(r.json());
    const j = r.json();
    const clobber = j.rows.find((x: any) => x.rule === 'cross-mfe-clobber');
    expect(clobber).toMatchObject({ mfe: 'remote-react', ownerTeam: 'team-cart', sessions: 2, occurrences: 2, seenInLatestSession: false, fixLocation: { file: 'src/Cart.savePrefs.ts', line: 7 } });
    // Two from these sessions plus the migrated 0.2.0 incident posted above: same writer, contract and resource.
    expect(clobber.incidents).toHaveLength(3);
    expect(j.rows.find((x: any) => x.rule === 'unstamped-remote')).toMatchObject({ escalationOwner: 'team-platform', sessions: 3, seenInLatestSession: true });
    expect(j.byTeam.map((t: any) => t.team)).toContain('team-cart');
    expect(new Set(j.rows.map((x: any) => x.fingerprint)).size).toBe(j.rows.length);
    expect((await run('report')).out).toMatch(/^Violation report · \d+ finding\(s\) by fingerprint/);
    const t = await run('report', '--ticket', '--writer', 'remote-react');
    expect(t.out).toContain('[Crosshairs] YELLOW cross-mfe-clobber: remote-react on localStorage key "shared:prefs"');
    expect(t.out).toContain('Suggested fix location: src/Cart.savePrefs.ts:7');
    expect(t.out).toMatch(/Dedupe key: fp-[0-9a-f]{12}/);
    cli((await run('report', '--ticket', '--json')).json());
  });
  it('compliance: unstamped remotes and missing manifests are actionable rows', async () => {
    const r = await run('compliance', '--json'); cli(r.json());
    const row = r.json().remotes.find((x: any) => x.mfe === 'remote-legacy');
    expect(row).toMatchObject({ stamp: 'unstamped', manifest: 'missing', coverageTier: 'unobserved', actionable: true });
    expect(r.json().summary.text).toMatch(/^\d+ of \d+ remotes reporting stamped evidence/);
  });
  it('incidents --writer (victim blame-proofing) and journey across sessions', async () => {
    const r = await run('incidents', '--writer', 'remote-react', '--json'); cli(r.json());
    expect(r.json().incidents.filter((i: any) => i.journeyId === 'checkout')).toHaveLength(2);
    const j = await run('journey', 'checkout', '--json'); cli(j.json());
    expect(j.json()).toMatchObject({ journeyId: 'checkout' });
    expect(j.json().sessions).toHaveLength(2);
    expect((await run('journey', 'nope')).code).toBe(1);
  });
  it('report never marks a finding resolved or quiet: it states observed facts and leaves status to the tracker (Jira)', async () => {
    const store = await loadStore(dir);
    const before = report(store).rows.find((x) => x.rule === 'cross-mfe-clobber')!;
    expect(before).not.toHaveProperty('status');
    expect(before.seenInLatestSession).toBe(false);
    const newest = store.sessions[store.sessions.length - 1].snap as any;
    if (newest.mfes?.['remote-react']) newest.mfes['remote-react'].buildId = 'remote-react-b2';
    else newest.mfes = { ...(newest.mfes ?? {}), 'remote-react': { mfe: 'remote-react', ownerTeam: 'team-cart', buildId: 'remote-react-b2' } };
    // A new writer build without the finding is reported as a fact, never as "resolved".
    const after = report(store).rows.find((x) => x.rule === 'cross-mfe-clobber')!;
    expect(after).toMatchObject({ seenInLatestSession: false, latestBuildId: 'remote-react-b2' });
    expect(after).not.toHaveProperty('status');
    expect(after.lastSeenBuildId).not.toBe('remote-react-b2');
    const ticket = (await run('report', '--ticket', '--writer', 'remote-react')).out;
    expect(ticket).not.toMatch(/\b(resolved|quiet)\b/);
  });
  it('coverage explains attribution and status shows the health report', async () => {
    const ix = await readIndex(dir);
    const ours = ix.incidents.find((i: any) => !String(i.incidentId).includes('legacy') && ix.sessions.some((s: any) => s.sessionId === i.sessionId))!;
    const c = await run('coverage', ours.incidentId, '--json'); cli(c.json());
    // The incident's own session is used (not latest.json from another session), and attribution worked, so no ticket.
    expect(c.json()).toMatchObject({ incidentId: ours.incidentId, unstampedRemotes: ['remote-legacy'], ticket: 'none' });
    const s = await run('status', '--json'); cli(s.json());
    expect(s.json().latest.healthSchemaVersion).toBe(1);
    expect((await run('status')).out).toMatch(/^Session s-[0-9a-f]+ · journey browse/);
  });
  it('diff, map and tail', async () => {
    const ix = await readIndex(dir);
    const r = await main(['diff', join(dir, ix.sessions[2].file), join(dir, ix.sessions[0].file), '--json'], { out: (s) => { const j = JSON.parse(s); cli(j); expect(j.newViolations.some((v: any) => v.rule === 'cross-mfe-clobber')).toBe(true); expect(j.changed).toBe(true); }, err: () => undefined });
    expect(r).toBe(0);
    const mp = await run('map', '--json'); cli(mp.json());
    expect(mp.json().registry).toBeUndefined();
    expect(mp.json().mfes.map((x: any) => x.mfe)).not.toContain('remote-legacy');
    // --mfe-registry: every MFE the runtime registered, including a remote that touched nothing shared.
    const reg = await run('map', '--mfe-registry', '--json'); cli(reg.json());
    expect(reg.json().registry).toBe(true);
    const legacy = reg.json().mfes.find((x: any) => x.mfe === 'remote-legacy');
    expect(legacy).toMatchObject({ reads: [], writes: [], dispatches: [] });
    expect(legacy.sources).toContain('remote');
    expect(legacy.sources).not.toContain('trail');
    expect(reg.json().mfes.find((x: any) => x.mfe === 'remote-react').sources).toEqual(expect.arrayContaining(['trail', 'stamp', 'manifest']));
    for (const x of mp.json().mfes) expect(reg.json().mfes.find((y: any) => y.mfe === x.mfe)).toMatchObject({ reads: x.reads, writes: x.writes });
    const txt = (await run('map', '--mfe-registry')).out;
    expect(txt).toMatch(/MFE\(s\) from the registry/);
    expect(txt).toMatch(/remote-legacy \([^)]*\)\n  touches nothing shared\n  seen in:    [a-z, ]*remote/);
    expect(mp.json().mfes.map((x: any) => x.mfe)).toContain('remote-angular');
    const t = await run('tail', '-n', '3', '--json'); cli(t.json());
    expect(t.json().events).toHaveLength(3);
  });
  it('manifest --check flags undeclared reads and writes for the MFE (exit 4)', async () => {
    const r = await run('manifest', '--check', '--manifests', mdir, '--json'); cli(r.json());
    const rr = r.json().manifests.find((x: any) => x.mfe === 'remote-react');
    expect(rr.ok).toBe(true);
    const ra = r.json().manifests.find((x: any) => x.mfe === 'remote-angular');
    expect(ra.undeclaredReads).toEqual(['storage::local::rr:cart']);
    expect(r.code).toBe(4);
  });
  it('dashboard: static, read-only, escapes artifact text and states what is missing', async () => {
    const r = await run('dashboard', '--json');
    const html = readFileSync(r.json().file, 'utf8');
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain('"kind":"dashboard"');
    expect(html).not.toContain(SECRET);
    expect(html).not.toMatch(/<\/script>[^]*<\/script>[^]*<\/script>/); // exactly two script blocks
  });
  it('dashboard: MFE names link to the repository each manifest declares (files on disk win over the runtime)', async () => {
    const r = await run('dashboard', '--json', '--manifests', mdir);
    const html = readFileSync(r.json().file, 'utf8');
    const data = JSON.parse(/<script type="application\/json" id="crosshairs-data">([^]*?)<\/script>/.exec(html)![1]);
    expect(data.repositories).toEqual({
      'remote-angular': { url: 'git@gitlab.com:acme/checkout.git', directory: null, href: 'https://gitlab.com/acme/checkout' },
      'remote-react': { url: 'https://github.com/acme/storefront.git', directory: 'apps/cart', href: 'https://github.com/acme/storefront/tree/HEAD/apps/cart' },
    });
    // The runtime alone (no manifest files) still knows remote-react's repository from the session snapshots.
    const s = await run('dashboard', '--json', '--manifests', join(mdir, 'none'));
    const only = JSON.parse(/<script type="application\/json" id="crosshairs-data">([^]*?)<\/script>/.exec(readFileSync(s.json().file, 'utf8'))![1]);
    expect(Object.keys(only.repositories)).toEqual(['remote-react']);
    // Rendered in jsdom: every place an MFE name appears links to its repository, and unknown ones stay text.
    const scriptErrors: string[] = [];
    const vc = new VirtualConsole(); vc.on('jsdomError', (e) => scriptErrors.push(e.message));
    const doc = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc }).window.document;
    expect(scriptErrors).toEqual([]);
    const links = [...doc.querySelectorAll('a[rel="noopener noreferrer"]')].map((a) => [a.textContent, a.getAttribute('href')]);
    expect(links).toContainEqual(['remote-react', 'https://github.com/acme/storefront/tree/HEAD/apps/cart']);
    expect(links).toContainEqual(['remote-angular', 'https://gitlab.com/acme/checkout']);
    expect(links.some(([t]) => t === 'remote-legacy')).toBe(false);
    expect(doc.querySelector('#compliance')!.textContent).toContain('not declared');
  });
  it('request copies artifacts from a sink behind a token check, and never prints the token', async () => {
    const cdir = mkdtempSync(join(tmpdir(), 'cx-sink-'));
    cpSync(dir, cdir, { recursive: true });
    const mw = crosshairsDevMiddleware({ dir: cdir, serveArtifacts: true });
    const TOKEN = 'tok-ABC123-secret';
    const seen: Record<string, string | undefined>[] = [];
    const s = createServer((req, res) => {
      seen.push({ auth: req.headers.authorization, tenant: req.headers['x-tenant'] as string | undefined });
      if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.statusCode = 401; return res.end('{}'); }
      return mw(req, res, () => { res.statusCode = 404; res.end('not found'); });
    });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(s.address() as any).port}/__crosshairs`;
    try {
      await expect(requestArtifacts({ from: url, dir: mkdtempSync(join(tmpdir(), 'cx-req-')) })).rejects.toThrow(/401/);
      const out = mkdtempSync(join(tmpdir(), 'cx-req-'));
      let o = ''; let e = '';
      const io = { out: (x: string) => (o += x), err: (x: string) => (e += x) };
      process.env.CROSSHAIRS_TOKEN = TOKEN;
      try {
        expect(await main(['request', '--from', url, '--header', 'X-Tenant: sit', '--dir', out], io)).toBe(0);
      } finally { delete process.env.CROSSHAIRS_TOKEN; }
      expect(seen.at(-1)).toEqual({ auth: `Bearer ${TOKEN}`, tenant: 'sit' });
      expect(o + e).not.toContain(TOKEN);
      o = '';
      expect(await main(['report', '--json', '--dir', out], io)).toBe(0);
      expect(JSON.parse(o).rows.length).toBeGreaterThan(0);
    } finally { s.close(); }
  });
  it('parseHeaders takes curl-style headers, rejects malformed ones without echoing the value, and lets --header win over the token', () => {
    expect(parseHeaders(['X-Tenant: sit', 'Authorization: Basic abc'], 'tok')).toEqual({ 'X-Tenant': 'sit', Authorization: 'Basic abc' });
    expect(parseHeaders([], 'tok')).toEqual({ Authorization: 'Bearer tok' });
    expect(() => parseHeaders(['no colon here'])).toThrow(/Name: value/);
    let msg = '';
    try { parseHeaders(['Bad Name: secret-value']); } catch (err: any) { msg = String(err.message); }
    expect(msg).not.toContain('secret-value');
    try { parseHeaders(['Bearer abc123:rest']); } catch (err: any) { msg = String(err.message); }
    expect(msg).not.toContain('abc123');
    const files: Record<string, string> = { '/h.txt': 'Authorization: Bearer from-file\nX-Tenant: uat\n' };
    expect(parseHeaders(['@/h.txt'], undefined, (p) => files[p])).toEqual({ Authorization: 'Bearer from-file', 'X-Tenant': 'uat' });
    expect(() => parseHeaders(['@/missing'], undefined, () => { throw new Error('ENOENT /missing'); })).toThrow(/header file/);
  });
  it('request refuses to send headers over plain http to anything but localhost', async () => {
    const f = vi.fn();
    await expect(requestArtifacts({ from: 'http://sink.example.internal/__crosshairs', dir: tmpdir(), headers: { Authorization: 'Bearer x' }, fetchImpl: f as any })).rejects.toThrow(/https/);
    expect(f).not.toHaveBeenCalled();
  });
});

describe('onboarding (§12)', () => {
  it('init scaffolds a valid manifest and doctor verifies it, failing without stamps (exit 4)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cx-init-'));
    let out = '';
    const io = { out: (s: string) => (out += s + '\n'), err: () => undefined };
    expect(await main(['init', '--mfe', 'remote-new', '--team', 'team-new', '--manifests', d, '--json', '--repository', 'acme/new'], io)).toBe(0);
    cli(JSON.parse(out));
    expect(await main(['init', '--mfe', 'remote-new', '--team', 'team-new', '--manifests', d], io)).toBe(2); // won't overwrite
    const dist = join(d, 'dist'); mkdirSync(dist);
    writeFileSync(join(dist, 'main.js'), 'console.log(1)');
    out = '';
    expect(await main(['doctor', '--manifests', d, '--dist', dist, '--json', '--dir', join(d, '.none')], io)).toBe(4);
    const j = JSON.parse(out); cli(j);
    expect(j.checks.find((c: any) => c.check === 'stamps in build output').ok).toBe(false);
    writeFileSync(join(dist, 'main.js'), 'var b={mfe:"remote-new",ownerTeam:"team-new",buildId:"x",sv:1,pv:"0.5.0"};Symbol.for("crosshairs.fnMeta")');
    writeFileSync(join(dist, 'crosshairs.manifest.json'), '{}');
    out = '';
    expect(await main(['doctor', '--manifests', d, '--dist', dist, '--dir', join(d, '.none')], io)).toBe(0);
    expect(out).toContain('ok   stamps in build output: stamp format 1, plugin 0.5.0');
  });
  it('init fills repository from --repository, package.json or the git origin (without credentials), and doctor fails when it is missing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cx-repo-'));
    mkdirSync(join(root, '.git')); mkdirSync(join(root, 'apps', 'cart'), { recursive: true });
    writeFileSync(join(root, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://ci:tok3n@git.acme.internal/scm/CART/web.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n');
    let out = '';
    const io = { out: (s: string) => (out += s + '\n'), err: () => undefined };
    const cart = join(root, 'apps', 'cart');
    expect(await main(['init', '--mfe', 'remote-cart', '--team', 'team-cart', '--manifests', cart, '--json'], io)).toBe(0);
    let j = JSON.parse(out); cli(j);
    expect(j.manifest.repository).toEqual({ url: 'https://git.acme.internal/scm/CART/web.git', directory: 'apps/cart' });
    expect(j.repositorySource).toBe('git');
    expect(readFileSync(join(cart, 'crosshairs.manifest.json'), 'utf8')).not.toContain('tok3n');
    writeFileSync(join(cart, 'package.json'), JSON.stringify({ repository: { type: 'git', url: 'git+https://github.com/acme/web.git', directory: 'apps/cart' } }));
    out = '';
    expect(await main(['init', '--mfe', 'remote-cart', '--team', 'team-cart', '--manifests', cart, '--force'], io)).toBe(0);
    expect(out).toContain('Repository: git+https://github.com/acme/web.git (apps/cart), from package.json');
    out = '';
    expect(await main(['init', '--mfe', 'remote-cart', '--team', 'team-cart', '--manifests', cart, '--force', '--json', '--repository', 'acme/cart'], io)).toBe(0);
    j = JSON.parse(out);
    expect([j.manifest.repository, j.repositorySource]).toEqual([{ url: 'acme/cart', directory: 'apps/cart' }, 'flag']);
    out = '';
    await main(['doctor', '--manifests', cart, '--json', '--dir', join(root, '.none')], io);
    expect(JSON.parse(out).checks.find((c: any) => c.check === 'repository declared')).toMatchObject({ ok: true, required: true, detail: 'acme/cart (apps/cart)' });
    const bare = mkdtempSync(join(tmpdir(), 'cx-norepo-'));
    out = '';
    expect(await main(['init', '--mfe', 'remote-x', '--team', 't', '--manifests', bare], io)).toBe(0);
    expect(out).toContain('Repository: not found in package.json or git');
    out = '';
    expect(await main(['doctor', '--manifests', bare, '--json', '--dir', join(bare, '.none')], io)).toBe(4);
    expect(JSON.parse(out).checks.find((c: any) => c.check === 'repository declared')).toMatchObject({ ok: false, required: true });
    // Only the manifest counts: a package.json repository is suggested, and doctor still fails.
    writeFileSync(join(bare, 'package.json'), JSON.stringify({ name: 'remote-x', repository: 'github:acme/x' }));
    out = '';
    expect(await main(['doctor', '--manifests', bare, '--json', '--dir', join(bare, '.none')], io)).toBe(4);
    expect(JSON.parse(out).checks.find((c: any) => c.check === 'repository declared')).toMatchObject({ ok: false, required: true, detail: expect.stringContaining('"github:acme/x" (from package.json)') });
  });
  it('doctor checks the starter manifest the build plugin writes: fails with no repository, passes with one from package.json', async () => {
    let out = '';
    const io = { out: (s: string) => (out += s + '\n'), err: () => undefined };
    const repoCheck = () => JSON.parse(out).checks.find((c: any) => c.check === 'repository declared');
    const none = mkdtempSync(join(tmpdir(), 'cx-stub-'));
    expect(ensureManifest({ mfe: 'remote-s', ownerTeam: 'team-s', root: none })).not.toBeNull();
    expect(await main(['doctor', '--manifests', none, '--json', '--dir', join(none, '.none')], io)).toBe(4);
    expect(repoCheck()).toMatchObject({ ok: false, required: true });
    expect(JSON.parse(out).checks.find((c: any) => c.check === 'manifest valid').ok).toBe(true);
    const withPkg = mkdtempSync(join(tmpdir(), 'cx-stub-'));
    writeFileSync(join(withPkg, 'package.json'), JSON.stringify({ repository: 'github:acme/s' }));
    ensureManifest({ mfe: 'remote-s', ownerTeam: 'team-s', root: withPkg });
    out = '';
    await main(['doctor', '--manifests', withPkg, '--json', '--dir', join(withPkg, '.none')], io);
    expect(repoCheck()).toMatchObject({ ok: true, detail: 'github:acme/s' });
  });
  it('help lists every command and exit codes; unknown commands exit 2', async () => {
    let out = '';
    expect(await main(['--help'], { out: (s) => (out += s), err: () => undefined })).toBe(0);
    for (const c of ['report', 'compliance', 'diff', 'coverage', 'manifest --check', 'journey', 'init', 'doctor', 'status', 'request', 'tail', 'map', 'dashboard']) expect(out).toContain(c);
    expect(await main(['frobnicate'], { out: () => undefined, err: () => undefined })).toBe(2);
    expect(out).not.toContain('collector [--port');
  });
});
