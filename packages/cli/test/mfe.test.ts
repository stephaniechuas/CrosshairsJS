// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { boot, getCrosshairs, crosshairsGate, parseIgnore, type FnMeta } from '@crosshairsjs/runtime';
import { crosshairsDevMiddleware, validateArtifact } from '../../dev-middleware/src/index.js';
import { main, loadStore, mfeView, renderMfeDashboard, report } from '../src/index.js';

/** The MFE owner view (idea 5): real sessions recorded by the runtime, persisted by the dev middleware, read by the CLI. */
const manifests = [
  { mfe: 'remote-react', ownerTeam: 'team-cart', repository: { url: 'https://github.com/acme/storefront.git', directory: 'apps/cart' }, approved: { read: ['storage::local::shared:*'], write: ['storage::local::rr:*', 'storage::local::shared:prefs'] } },
  { mfe: 'remote-angular', ownerTeam: 'team-checkout', approved: { read: ['storage::local::shared:*'], write: ['storage::local::shared:prefs', 'storage::local::ra:*'] } },
];
const m = (mfe: string, symbol: string, extra: Partial<FnMeta> = {}): FnMeta => ({ mfe, file: `src/${symbol}.ts`, line: 7, symbol, ownerTeam: mfe === 'remote-react' ? 'team-cart' : 'team-checkout', buildId: `${mfe}-b1`, sv: 1, pv: '0.5.0', ...extra });
let server: Server; let base = ''; let dir = ''; let mdir = ''; let work = '';

async function session(journeyId: string, crash: boolean) {
  sessionStorage.clear(); localStorage.clear();
  const cx = boot({ env: 'sit', activate: true, autoFlush: true, console: false, sinkUrl: base, journeyId })!;
  for (const mf of manifests) cx.registerManifest(mf as any); // as each remote does when it runs
  cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: { code: 'SGD', symbol: 'S$' } })), m('remote-angular', 'initPrefs'))();
  cx.wrapFn(() => localStorage.setItem('shared:prefs', JSON.stringify({ currency: 'USD' })), m('remote-react', 'Cart.savePrefs', { enclosingComponent: 'Cart' }))();
  cx.wrapFn(() => localStorage.setItem('rr:token', 'x'), m('remote-react', 'login'))();
  cx.wrapFn(() => localStorage.getItem('rr:cart'), m('remote-angular', 'peek'))();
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
  const code = await main([...args, '--dir', dir, '--manifests', mdir], { out: (s) => (out += s + '\n'), err: (s) => (err += s + '\n') });
  return { code, out, err, json: () => JSON.parse(out) };
};
const cli = (j: unknown) => expect(validateArtifact('cli', j)).toEqual({ ok: true, errors: [] });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cx-mfe-'));
  mdir = mkdtempSync(join(tmpdir(), 'cx-mfe-manifests-'));
  work = mkdtempSync(join(tmpdir(), 'cx-mfe-work-'));
  for (const mf of manifests) { mkdirSync(join(mdir, mf.mfe)); writeFileSync(join(mdir, mf.mfe, 'crosshairs.manifest.json'), JSON.stringify(mf)); }
  const mw = crosshairsDevMiddleware({ dir });
  server = createServer((req, res) => mw(req, res, () => { res.statusCode = 404; res.end(); }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as any).port}/__crosshairs`;
  await session('checkout', true);
  await session('browse', false);
});
afterAll(() => { getCrosshairs()?.reset(); server.close(); });


let fps: { reactRed: string; reactSecret: string; reactYellow: string; angularInfo: string; headsUp: string };
const ign = (name: string, body: unknown) => { const f = join(work, name); writeFileSync(f, JSON.stringify(body)); return f; };
const page = (html: string) => {
  const errors: string[] = []; const vc = new VirtualConsole(); vc.on('jsdomError', (e) => errors.push(e.message));
  const w = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc }).window;
  return { w, doc: w.document, errors };
};
/** A copy of the artifacts with every session marked degraded. */
const degradedCopy = () => {
  const d = mkdtempSync(join(tmpdir(), 'cx-mfe-degraded-')); cpSync(dir, d, { recursive: true });
  for (const s of readdirSync(join(d, 'sessions'))) for (const f of readdirSync(join(d, 'sessions', s))) if (f.endsWith('.json')) {
    const p = join(d, 'sessions', s, f); const j = JSON.parse(readFileSync(p, 'utf8'));
    if (j.health?.latest) { j.health.latest.degraded = true; j.health.latest.degradedReasons = ['droppedEvents 9 > 0']; writeFileSync(p, JSON.stringify(j)); }
  }
  return d;
};

describe('feat-0025 the MFE owner view splits findings by who has to act', () => {
  beforeAll(async () => {
    const r = (await run('check', '--mfe', 'remote-react', '--json')).json();
    const a = (await run('check', '--mfe', 'remote-angular', '--json')).json();
    fps = { reactRed: r.yours.find((i: any) => i.rule === 'causal-chain').fingerprint, reactSecret: r.yours.find((i: any) => i.rule === 'secret-write').fingerprint, reactYellow: r.yours.find((i: any) => i.rule === 'cross-mfe-clobber').fingerprint, angularInfo: a.yours[0].fingerprint, headsUp: r.crossTeam[0].fingerprint };
  });
  it('feat-0025:happy the writer owns its findings; the victim sees them as cross-team red, and a shared value is an amber heads-up', async () => {
    const r = (await run('check', '--mfe', 'remote-react', '--json')).json();
    expect(r.yours.map((i: any) => [i.rule, i.level])).toEqual([['causal-chain', 'red'], ['secret-write', 'red'], ['cross-mfe-clobber', 'yellow']]);
    expect(r.crossTeam).toEqual([expect.objectContaining({ level: 'amber', crossTeam: 'heads-up', otherMfe: 'remote-angular', otherTeam: 'team-checkout', rule: null, why: 'remote-angular also writes this value' })]);
    const a = (await run('check', '--mfe', 'remote-angular', '--json')).json();
    expect(a.crossTeam.map((i: any) => [i.rule, i.level, i.crossTeam, i.otherMfe])).toEqual([['causal-chain', 'red', 'action-required', 'remote-react'], ['cross-mfe-clobber', 'red', 'action-required', 'remote-react']]);
    expect(a.crossTeam[0].why).toBe("a confirmed causal chain: remote-react's write broke remote-angular");
    expect(a.yours.map((i: any) => i.level)).toEqual(['info']);
  });
  it('feat-0025:fallback with no manifest for the MFE, drift is stated as unknown and the rest still shows', async () => {
    const r = await main(['check', '--mfe', 'remote-react', '--json', '--dir', dir, '--manifests', join(mdir, 'none')], { out: (s) => {
      const j = JSON.parse(s); cli(j);
      expect(j.drift).toEqual({ manifest: 'missing', undeclaredReads: [], undeclaredWrites: [], unusedApprovals: [], unusedGlobals: [] });
      expect(j.yours).toHaveLength(3);
      expect(j.repository).toMatchObject({ url: 'https://github.com/acme/storefront.git' }); // what the runtime registered, as on the fleet dashboard
    }, err: () => undefined });
    expect(r).toBe(4);
    expect((await run('check', '--mfe', 'remote-angular')).out).toContain('DRIFT  undeclared read       storage::local::rr:cart');
  });
  it('feat-0025:input an unknown MFE exits 2 and lists the MFEs these artifacts know', async () => {
    const r = await run('check', '--mfe', 'remote-serach');
    expect(r.code).toBe(2);
    expect(r.err).toContain('No MFE remote-serach in these artifacts or manifests. Known: remote-angular, remote-react.');
  });
  it('feat-0025:order with no sessions yet it exits 1 before reading any ignore file', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'cx-mfe-empty-'));
    let err = '';
    expect(await main(['check', '--mfe', 'remote-react', '--dir', empty, '--ignore', join(work, 'nope.json')], { out: () => undefined, err: (s) => (err += s) })).toBe(1);
    expect(err).toContain('No artifacts in');
  });
  it('feat-0025:integration fingerprints are the ticket dedupe keys from report, and drift is what manifest --check finds', async () => {
    const store = await loadStore(dir);
    const rows = new Map(report(store).rows.map((x) => [x.fingerprint, x]));
    const v = mfeView(store, manifests as any, 'remote-react');
    for (const i of v.yours) expect(rows.get(i.fingerprint)).toMatchObject({ mfe: 'remote-react', rule: i.rule, resource: i.resource });
    const mc = (await run('manifest', '--check', '--mfe', 'remote-angular', '--json')).json();
    const a = (await run('check', '--mfe', 'remote-angular', '--json')).json();
    expect(a.drift.undeclaredReads).toEqual(mc.manifests[0].undeclaredReads);
  });
});

describe('feat-0207 check --mfe for CI', () => {
  it('feat-0207:happy exits 4 for the MFE’s own yellow or red findings, and 0 once nothing of its own is open', async () => {
    const r = await run('check', '--mfe', 'remote-react');
    expect(r.code).toBe(4);
    expect(r.out.split('\n')[0]).toBe('remote-react (team-cart) · 3 of yours to fix · 2 session(s)');
    const f = ign('react-all.json', { ignoreVersion: 1, scope: 'remote-react', entries: [
      { fingerprint: fps.reactRed, level: 'red', reason: 'tracked in CART-12' }, { fingerprint: fps.reactSecret, level: 'red', reason: 'test token only' }, { fingerprint: fps.reactYellow, level: 'yellow' }] });
    const ok = await run('check', '--mfe', 'remote-react', '--ignore', f);
    expect(ok.code).toBe(0); // the amber heads-up is still shown, and never sets the exit code
    expect(ok.out).toContain('AMBER  shared value');
    expect(ok.out).toContain(`3 ignored (${f}); see them with --no-ignore`);
  });
  it('feat-0207:fallback degraded evidence keeps exit 0, or 5 with --strict', async () => {
    const d = degradedCopy();
    const f = ign('react-all2.json', { ignoreVersion: 1, scope: 'remote-react', entries: [
      { fingerprint: fps.reactRed, level: 'red', reason: 'r' }, { fingerprint: fps.reactSecret, level: 'red', reason: 'r' }, { fingerprint: fps.reactYellow, level: 'yellow' }] });
    const io = { out: () => undefined, err: () => undefined };
    expect(await main(['check', '--mfe', 'remote-react', '--dir', d, '--manifests', mdir, '--ignore', f], io)).toBe(0);
    expect(await main(['check', '--mfe', 'remote-react', '--dir', d, '--manifests', mdir, '--ignore', f, '--strict'], io)).toBe(5);
    expect(await main(['check', '--mfe', 'remote-react', '--dir', d, '--manifests', mdir, '--strict'], io)).toBe(4); // a real failure wins over degraded
    // An MFE that only a manifest names, never loaded in any session, has no evidence: exit 1, never a pass.
    const m3 = mkdtempSync(join(tmpdir(), 'cx-mfe-m3-')); mkdirSync(join(m3, 'remote-search'));
    writeFileSync(join(m3, 'remote-search', 'crosshairs.manifest.json'), JSON.stringify({ mfe: 'remote-search', ownerTeam: 'team-search', approved: {} }));
    expect(await main(['check', '--mfe', 'remote-search', '--dir', dir, '--manifests', m3], io)).toBe(1);
  });
  it('feat-0207:input conflicting or missing flags exit 2', async () => {
    expect((await run('check', '--mfe', 'remote-react', '--ignore', 'x.json', '--no-ignore')).code).toBe(2);
    expect((await run('check')).code).toBe(2);
    expect((await run('check', '--mfe')).code).toBe(2);
    expect((await run('check', '--mfe=')).code).toBe(2);
    const e = await run('check', '--mfe', 'remote-react', '--ignore', '--json');
    expect([e.code, e.err]).toEqual([2, '--ignore needs a value\n']);
    expect((await run('dashboard', '--mfe=')).code).toBe(2); // never the fleet page by mistake
  });
  it('feat-0207:order exit 4 comes only from the MFE’s own findings and drift, never from cross-team red', async () => {
    const m2 = mkdtempSync(join(tmpdir(), 'cx-mfe-m2-'));
    for (const mf of manifests) { mkdirSync(join(m2, mf.mfe)); writeFileSync(join(m2, mf.mfe, 'crosshairs.manifest.json'), JSON.stringify(mf.mfe === 'remote-angular' ? { ...mf, approved: { ...mf.approved, read: [...mf.approved.read, 'storage::local::rr:*'] } } : mf)); }
    let out = '';
    const code = await main(['check', '--mfe', 'remote-angular', '--json', '--dir', dir, '--manifests', m2], { out: (s) => (out += s), err: () => undefined });
    const j = JSON.parse(out);
    expect(j.crossTeam.filter((i: any) => i.level === 'red')).toHaveLength(2);
    expect([code, j.ok, j.failing]).toEqual([0, true, []]);
  });
  it('feat-0207:integration --json matches the CLI schema and uses the EXIT codes', async () => {
    const r = await run('check', '--mfe', 'remote-angular', '--json'); cli(r.json());
    expect(r.code).toBe(4);
    expect(r.json()).toMatchObject({ kind: 'mfe-check', mfe: 'remote-angular', ok: false, failing: ['manifest drift: undeclared read storage::local::rr:cart'] });
    expect((await run('--help')).out).toContain('check --mfe M [--ignore file] [--no-ignore]');
  });
});

describe('feat-0208 dashboard --mfe', () => {
  it('feat-0208:happy writes one page per MFE: yours, cross-team, drift, approvals and health, with the MFE linked to its repository', async () => {
    const r = await run('dashboard', '--mfe', 'remote-react', '--json');
    expect(r.json().file).toMatch(/dashboard-remote-react\.html$/);
    const { doc, errors } = page(readFileSync(r.json().file, 'utf8'));
    expect(errors).toEqual([]);
    expect(doc.querySelector('#mfe-name a')!.getAttribute('href')).toBe('https://github.com/acme/storefront/tree/HEAD/apps/cart');
    expect(doc.querySelectorAll('#yours tbody tr')).toHaveLength(3);
    expect(doc.querySelector('#cross')!.textContent).toContain('remote-angular also writes this value');
    expect(doc.querySelector('#drift')!.textContent).toContain('The manifest matches what this MFE did.');
    expect(doc.querySelector('#health')!.textContent).toContain('none');
    expect(doc.querySelector('#banner')!.textContent).toMatch(/^3 of yours to fix · 2 session\(s\) · evidence complete · generated 20\d\d-/);
  });
  it('feat-0208:fallback an MFE with no repository shows its plain name', async () => {
    const { doc } = page(readFileSync((await run('dashboard', '--mfe', 'remote-angular', '--json')).json().file, 'utf8'));
    expect(doc.querySelector('#mfe-name a')).toBeNull();
    expect(doc.querySelector('#mfe-name')!.textContent).toBe('remote-angular (team-checkout)');
  });
  it('feat-0208:input text from artifacts is never parsed as HTML', async () => {
    const v = mfeView(await loadStore(dir), manifests as any, 'remote-react');
    v.yours[0].resource = '<img src=x onerror="window.__pwned=1">'; v.crossTeam[0].why = '</script><b>x</b>';
    const { w, doc, errors } = page(renderMfeDashboard(v));
    expect(errors).toEqual([]);
    expect(doc.querySelector('img, b')).toBeNull();
    expect((w as any).__pwned).toBeUndefined();
    expect(doc.querySelector('#yours')!.textContent).toContain('<img src=x');
  });
  it('feat-0208:order missing evidence is stated at the top, before any finding', async () => {
    const d = degradedCopy();
    let out = '';
    expect(await main(['dashboard', '--mfe', 'remote-react', '--json', '--dir', d, '--manifests', mdir], { out: (s) => (out += s), err: () => undefined })).toBe(0);
    const { doc } = page(readFileSync(JSON.parse(out).file, 'utf8'));
    expect(doc.querySelector('main')!.firstElementChild!.id).toBe('banner');
    expect(doc.querySelector('#banner')!.textContent).toContain('evidence degraded in 2 session(s)');
    expect(doc.querySelector('#banner')!.classList.contains('ok')).toBe(false);
  });
  it('feat-0208:integration the page embeds exactly what check --mfe --json prints, under the fleet dashboard’s CSP', async () => {
    const j = (await run('check', '--mfe', 'remote-react', '--json')).json();
    const html = readFileSync((await run('dashboard', '--mfe', 'remote-react', '--json')).json().file, 'utf8');
    const data = JSON.parse(/<script type="application\/json" id="crosshairs-data">([^]*?)<\/script>/.exec(html)![1]);
    const { generatedAt: _a, repositories: _r, cliArgs, ...rest } = data;
    expect(cliArgs).toBe(` --dir '${dir}' --manifests '${mdir}'`); const { generatedAt: _b, ...want } = j;
    expect(rest).toEqual(want);
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"`);
  });
});

describe('feat-0209 crosshairs.ignore.json, ignore add and ignore list', () => {
  it('feat-0209:happy ignore add writes the entry; check hides it and counts it; list shows it active', async () => {
    const f = join(work, 'add.json');
    const a = await run('ignore', 'add', fps.reactYellow, '--mfe', 'remote-react', '--ignore', f, '--expires', '2099-01-31', '--json'); cli(a.json());
    expect(a.code).toBe(0);
    const file = JSON.parse(readFileSync(f, 'utf8'));
    expect(file).toMatchObject({ $schema: 'https://crosshairsjs.dev/schemas/crosshairs.ignore.schema.json', ignoreVersion: 1, scope: 'remote-react', entries: [{ fingerprint: fps.reactYellow, level: 'yellow', expires: '2099-01-31' }] });
    const c = (await run('check', '--mfe', 'remote-react', '--ignore', f, '--json')).json();
    expect(c.yours.map((i: any) => i.fingerprint)).not.toContain(fps.reactYellow);
    expect(c.ignore).toMatchObject({ applied: true, hiddenCount: 1, hidden: [{ fingerprint: fps.reactYellow, level: 'yellow', expires: '2099-01-31' }] });
    expect((await run('check', '--mfe', 'remote-react', '--ignore', f, '--no-ignore')).code).toBe(2);
    expect((await run('check', '--mfe', 'remote-react', '--no-ignore', '--json')).json().yours).toHaveLength(3);
    const l = await run('ignore', 'list', '--mfe', 'remote-react', '--ignore', f, '--json'); cli(l.json());
    expect(l.json().entries[0]).toMatchObject({ state: 'active', seenLevel: 'yellow' });
  });
  it('feat-0209:fallback with no ignore file nothing is hidden', async () => {
    const c = (await run('check', '--mfe', 'remote-react', '--json')).json();
    expect(c.ignore).toEqual({ file: null, applied: false, hiddenCount: 0, hidden: [], staleEntries: [] });
    expect((await run('ignore', 'list', '--mfe', 'remote-react', '--ignore', join(work, 'none.json'))).code).toBe(1);
    // The default file in the working folder that belongs to someone else hides nothing, and check still runs.
    const cwd = process.cwd(); const here = mkdtempSync(join(tmpdir(), 'cx-mfe-cwd2-'));
    writeFileSync(join(here, 'crosshairs.ignore.json'), JSON.stringify({ ignoreVersion: 1, scope: 'fleet', entries: [{ fingerprint: fps.reactYellow, level: 'yellow' }] }));
    process.chdir(here);
    try {
      const r = await run('check', '--mfe', 'remote-react', '--json');
      expect([r.code, r.json().ignore.applied, r.json().yours.length]).toEqual([4, false, 3]);
      expect(r.err).toContain('is for fleet, not remote-react, so nothing is hidden');
    } finally { process.chdir(cwd); }
  });
  it('feat-0209:input a bad file, a red item without a reason, an unknown fingerprint or a past date is refused', async () => {
    const bad = ign('bad.json', { ignoreVersion: 1, scope: 'remote-react', entries: [{ fingerprint: fps.reactYellow, level: 'yellow', note: 'x' }, { fingerprint: 'abc', level: 'red' }] });
    const b = await run('check', '--mfe', 'remote-react', '--ignore', bad);
    expect(b.code).toBe(2);
    expect(b.err).toContain('entries[0]: unknown key "note"');
    expect(b.err).toContain('entries[1]: a red item needs a reason');
    expect((await run('check', '--mfe', 'remote-react', '--ignore', ign('notjson.json', 0) && (writeFileSync(join(work, 'notjson.json'), '{'), join(work, 'notjson.json')))).code).toBe(2);
    const f = join(work, 'refused.json');
    const red = await run('ignore', 'add', fps.reactRed, '--mfe', 'remote-react', '--ignore', f);
    expect([red.code, red.err]).toEqual([2, `A red item needs a reason: ${fps.reactRed}. Add --reason "...".\n`]);
    expect((await run('ignore', 'add', 'fp-000000000000', '--mfe', 'remote-react', '--ignore', f)).code).toBe(1);
    expect((await run('ignore', 'add', fps.reactYellow, '--mfe', 'remote-react', '--ignore', f, '--expires', '2020-01-01')).code).toBe(2);
    expect((await run('ignore', 'add', fps.reactYellow, '--mfe', 'remote-react', '--ignore', f, '--expires', '2027-02-30')).code).toBe(2);
    expect((await run('ignore', 'add', fps.reactSecret, '--mfe', 'remote-angular', '--ignore', join(work, 'add.json'))).code).toBe(1); // not one of angular's items
    const other = ign('angular.json', { ignoreVersion: 1, scope: 'remote-angular', entries: [] });
    expect((await run('check', '--mfe', 'remote-react', '--ignore', other)).err).toContain('is for remote-angular, not remote-react');
  });
  it('feat-0209:order an entry comes back once it expires or its finding escalates, and a renewal replaces it', async () => {
    const f = ign('lifecycle.json', { ignoreVersion: 1, scope: 'remote-react', entries: [
      { fingerprint: fps.reactYellow, level: 'yellow', expires: '2020-01-01' }, { fingerprint: fps.reactSecret, level: 'info' }, { fingerprint: 'fp-0123456789ab', level: 'amber' }] });
    const c = (await run('check', '--mfe', 'remote-react', '--ignore', f, '--json')).json();
    expect(c.yours.find((i: any) => i.fingerprint === fps.reactYellow).ignore).toEqual({ state: 'expired', level: 'yellow', reason: null, expires: '2020-01-01' });
    expect(c.yours.find((i: any) => i.fingerprint === fps.reactSecret).ignore).toMatchObject({ state: 'escalated', level: 'info' });
    expect(c.ignore).toMatchObject({ hiddenCount: 0, staleEntries: ['fp-0123456789ab'] });
    const l = (await run('ignore', 'list', '--mfe', 'remote-react', '--ignore', f, '--json')).json();
    expect(l.entries.map((e: any) => e.state)).toEqual(['expired', 'escalated', 'not-seen']);
    // Renewing an expired entry needs a new date; a renewal keeps the reason and date it had unless new ones are given.
    const stale = await run('ignore', 'add', fps.reactYellow, '--mfe', 'remote-react', '--ignore', f, '--reason', 'renewed');
    expect([stale.code, stale.err]).toEqual([2, expect.stringContaining(`${fps.reactYellow} expired on 2020-01-01; renew it with a new --expires date`)]);
    const r = await run('ignore', 'add', fps.reactYellow, '--mfe', 'remote-react', '--ignore', f, '--reason', 'renewed', '--expires', '2099-06-30', '--json');
    expect(r.json()).toMatchObject({ renewed: [fps.reactYellow], entries: 3 });
    expect((await run('check', '--mfe', 'remote-react', '--ignore', f, '--json')).json().ignore.hiddenCount).toBe(1);
    expect((await run('ignore', 'add', fps.reactYellow, '--mfe', 'remote-react', '--ignore', f)).code).toBe(0);
    expect(JSON.parse(readFileSync(f, 'utf8')).entries.find((e: any) => e.fingerprint === fps.reactYellow)).toMatchObject({ reason: 'renewed', expires: '2099-06-30' });
  });
  it('feat-0209:integration the file the CLI writes passes schemas/crosshairs.ignore.schema.json', async () => {
    const { createRequire } = await import('node:module');
    const Ajv = createRequire(join(__dirname, '../../dev-middleware/src/index.ts'))('ajv/dist/2020.js').default;
    const validate = new Ajv({ strict: false }).compile(JSON.parse(readFileSync(join(__dirname, '../../../schemas/crosshairs.ignore.schema.json'), 'utf8')));
    expect(validate(JSON.parse(readFileSync(join(work, 'lifecycle.json'), 'utf8')))).toBe(true);
    expect(validate({ ignoreVersion: 1, scope: 'remote-react', entries: [{ fingerprint: fps.reactRed, level: 'red' }] })).toBe(false);
  });
});

describe('feat-0210 "Ignore selected" copies a ready command', () => {
  const open = async () => page(readFileSync((await run('dashboard', '--mfe', 'remote-react', '--no-ignore', '--json')).json().file, 'utf8'));
  const tick = (doc: Document, fp: string) => { const c = doc.querySelector(`input[aria-label="Select ${fp}"]`) as HTMLInputElement; c.checked = true; c.dispatchEvent(new doc.defaultView!.Event('change')); };
  it('feat-0210:happy ticking items and pressing the button copies a command that ignore add accepts as it is', async () => {
    const { w, doc } = await open();
    const copied: string[] = [];
    Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: (s: string) => { copied.push(s); return Promise.resolve(); } } });
    tick(doc, fps.reactYellow); tick(doc, fps.headsUp);
    (doc.querySelector('input[aria-label="Reason"]') as HTMLInputElement).value = "it's tracked";
    (doc.querySelector('#ignore button') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    const cmd = (doc.querySelector('textarea') as HTMLTextAreaElement).value;
    expect(copied).toEqual([cmd]);
    expect(cmd).toBe(`npx crosshairs ignore add ${fps.reactYellow} ${fps.headsUp} --mfe remote-react --dir '${dir}' --manifests '${mdir}' --reason='it'\\''s tracked'`);
    expect(doc.querySelector('#ignore [role="status"]')!.textContent).toBe('Copied. Run it in the repo, then commit crosshairs.ignore.json.');
    // What a shell would pass for that command line.
    const f = join(work, 'from-page.json');
    expect((await run('ignore', 'add', fps.reactYellow, fps.headsUp, '--mfe', 'remote-react', "--reason=it's tracked", '--ignore', f)).code).toBe(0);
    const want = [[fps.reactYellow, 'yellow'], [fps.headsUp, 'amber']].sort(([a], [b]) => a.localeCompare(b)).map(([fp, l]) => [fp, l, "it's tracked"]);
    expect(JSON.parse(readFileSync(f, 'utf8')).entries.map((e: any) => [e.fingerprint, e.level, e.reason])).toEqual(want);
    // A reason that starts with -- still reaches the CLI, because the page writes --reason=.
    expect((await run('ignore', 'add', fps.reactYellow, '--mfe', 'remote-react', "--reason=--see CART-12", '--ignore', f)).code).toBe(0);
  });
  it('feat-0210:fallback with no clipboard the command stays selected in the box to copy by hand', async () => {
    const { doc } = await open();
    tick(doc, fps.reactYellow);
    (doc.querySelector('#ignore button') as HTMLButtonElement).click();
    expect((doc.querySelector('textarea') as HTMLTextAreaElement).value).toBe(`npx crosshairs ignore add ${fps.reactYellow} --mfe remote-react --dir '${dir}' --manifests '${mdir}'`);
    expect(doc.querySelector('#ignore [role="status"]')!.textContent).toBe('Copy the command above (Ctrl or Cmd+C).');
  });
  it('feat-0210:input a red item needs a reason before any command is made', async () => {
    const { doc } = await open();
    (doc.querySelector('#ignore button') as HTMLButtonElement).click();
    expect(doc.querySelector('#ignore [role="status"]')!.textContent).toBe('Select one or more items first.');
    tick(doc, fps.reactRed);
    (doc.querySelector('#ignore button') as HTMLButtonElement).click();
    expect(doc.querySelector('#ignore [role="status"]')!.textContent).toBe('A red item needs a reason.');
    expect((doc.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
  });
  it('feat-0210:order the page shows the state when it was generated, with the hidden count and its list', async () => {
    const f = ign('page.json', { ignoreVersion: 1, scope: 'remote-react', entries: [{ fingerprint: fps.reactYellow, level: 'yellow', reason: 'later', expires: '2099-12-31' }] });
    const { doc } = page(readFileSync((await run('dashboard', '--mfe', 'remote-react', '--ignore', f, '--json')).json().file, 'utf8'));
    expect(doc.querySelector('#banner')!.textContent).toMatch(/generated \d{4}-\d\d-\d\dT/);
    expect(doc.querySelector('#ignore summary')!.textContent).toBe('1 ignored');
    expect(doc.querySelector('#ignore details')!.textContent).toContain('2099-12-31');
    expect(doc.querySelectorAll('#yours tbody tr')).toHaveLength(2);
  });
  it('feat-0210:integration the page stays static: no network calls and no write to the file', async () => {
    const html = readFileSync((await run('dashboard', '--mfe', 'remote-react', '--json')).json().file, 'utf8');
    expect(html).not.toMatch(/fetch\(|XMLHttpRequest|showSaveFilePicker|<form/);
  });
});

describe('feat-0410 the gate reads the same ignore file', () => {
  const snap = async () => (await loadStore(dir)).sessions[1].snap;
  it('feat-0410:happy one ignore file allows a finding in both check --mfe and crosshairsGate', async () => {
    const body = { ignoreVersion: 1, scope: 'remote-react', entries: [{ fingerprint: fps.reactSecret, level: 'red', reason: 'test token only' }] };
    const f = ign('one-list.json', body);
    const s = await snap();
    expect(crosshairsGate(s, { mfe: 'remote-react' }).findings.map((x) => x.fingerprint)).toContain(fps.reactSecret);
    const g = crosshairsGate(s, { mfe: 'remote-react', ignore: JSON.parse(readFileSync(f, 'utf8')) });
    expect(g.findings.map((x) => x.fingerprint)).not.toContain(fps.reactSecret);
    expect(g.ignored).toEqual([{ fingerprint: fps.reactSecret, card: 'red', resource: 'storage::local::rr:token', reason: 'test token only', expires: null }]); // never silently missing
    expect((await run('check', '--mfe', 'remote-react', '--ignore', f, '--json')).json().ignore.hidden.map((h: any) => h.fingerprint)).toEqual([fps.reactSecret]);
  });
  it('feat-0410:fallback without an ignore file the gate behaves as before', async () => {
    const s = await snap();
    expect(crosshairsGate(s, { mfe: 'remote-react', ignore: undefined })).toEqual(crosshairsGate(s, { mfe: 'remote-react' }));
  });
  it('feat-0410:input an invalid file or one for another MFE throws instead of hiding findings', async () => {
    const s = await snap();
    expect(() => crosshairsGate(s, { ignore: { ignoreVersion: 2, scope: 'x', entries: [] } })).toThrow(/invalid ignore file: ignoreVersion must be 1/);
    expect(() => crosshairsGate(s, { mfe: 'remote-react', ignore: { ignoreVersion: 1, scope: 'remote-angular', entries: [] } })).toThrow('the ignore file is for remote-angular, not remote-react');
    expect(() => crosshairsGate(s, { mfe: 'remote-react', ignore: { ignoreVersion: 1, scope: 'fleet', entries: [] } })).toThrow('the ignore file is for fleet, not remote-react');
    // A gate over every MFE reads only the platform's file: an MFE's file could otherwise hide other teams' findings.
    const mfeFile = { ignoreVersion: 1, scope: 'remote-angular', entries: [{ fingerprint: fps.reactSecret, level: 'red', reason: 'r' }] };
    expect(() => crosshairsGate(s, { ignore: mfeFile })).toThrow('the ignore file is for remote-angular, not the whole fleet');
    expect(crosshairsGate(s, { ignore: { ...mfeFile, scope: 'fleet' } }).ignored.map((x) => x.fingerprint)).toEqual([fps.reactSecret]);
  });
  it('feat-0410:order an expired or outgrown entry stops allowing the finding', async () => {
    const s = await snap();
    const fp = fps.reactSecret;
    const has = (e: object) => crosshairsGate(s, { mfe: 'remote-react', ignore: { ignoreVersion: 1, scope: 'remote-react', entries: [{ fingerprint: fp, ...e }] }, now: Date.parse('2027-01-01T12:00:00Z') }).findings.some((x) => x.fingerprint === fp);
    expect(has({ level: 'red', reason: 'r', expires: '2027-01-01' })).toBe(false); // active through the end of its day, UTC
    expect(has({ level: 'red', reason: 'r', expires: '2026-12-31' })).toBe(true);
    expect(has({ level: 'yellow' })).toBe(true); // ignored as yellow, now red
    expect(parseIgnore({ ignoreVersion: 1, scope: 'remote-react', entries: [] }).entries).toEqual([]);
  });
});

describe('feat-0306 the fleet view with the platform owner’s ignore file', () => {
  const fleetData = (file: string) => JSON.parse(/<script type="application\/json" id="crosshairs-data">([^]*?)<\/script>/.exec(readFileSync(file, 'utf8'))![1]);
  it('feat-0306:happy,integration dashboard --ignore hides the platform’s noted findings and shows the count, with check boxes', async () => {
    const f = join(work, 'fleet.json');
    expect((await run('ignore', 'add', fps.reactYellow, '--ignore', f)).code).toBe(0);
    expect(JSON.parse(readFileSync(f, 'utf8')).scope).toBe('fleet');
    const r = await run('dashboard', '--ignore', f, '--json');
    const d = fleetData(r.json().file);
    expect(d.ignore).toMatchObject({ hiddenCount: 1, hidden: [{ fingerprint: fps.reactYellow, level: 'yellow' }] });
    expect(d.report.rows.map((x: any) => x.fingerprint)).not.toContain(fps.reactYellow);
    const { doc, errors } = page(readFileSync(r.json().file, 'utf8'));
    expect(errors).toEqual([]);
    expect(doc.querySelector('#ignore summary')!.textContent).toBe('1 ignored');
    expect(doc.querySelectorAll('#findings input[type="checkbox"]').length).toBe(d.report.rows.length);
  });
  it('feat-0306:fallback the fleet view reads no ignore file it was not given, even one in the working folder', async () => {
    const cwd = process.cwd();
    const here = mkdtempSync(join(tmpdir(), 'cx-mfe-cwd-'));
    writeFileSync(join(here, 'crosshairs.ignore.json'), JSON.stringify({ ignoreVersion: 1, scope: 'fleet', entries: [{ fingerprint: fps.reactYellow, level: 'yellow' }] }));
    process.chdir(here);
    try { expect(fleetData((await run('dashboard', '--json')).json().file).ignore).toBeNull(); } finally { process.chdir(cwd); }
    const { doc } = page(readFileSync((await run('dashboard', '--json')).json().file, 'utf8'));
    expect(doc.querySelector('#ignore')!.textContent).toContain('No fleet ignore file: nothing is hidden.');
    // The platform owner can still tick findings to start the fleet file: the command has no --mfe, so it writes scope fleet.
    const c = doc.querySelector('#findings input[type="checkbox"]') as HTMLInputElement; c.checked = true; c.dispatchEvent(new doc.defaultView!.Event('change'));
    (doc.querySelector('#ignore input[aria-label="Reason"]') as HTMLInputElement).value = 'platform-wide, PLAT-9';
    (doc.querySelector('#ignore button') as HTMLButtonElement).click();
    expect((doc.querySelector('#ignore textarea') as HTMLTextAreaElement).value).toMatch(/^npx crosshairs ignore add fp-[0-9a-f]{12} --dir '[^']+' --manifests '[^']+' --reason='platform-wide, PLAT-9'$/);
  });
  it('feat-0306:input a file scoped to one MFE, or a missing file, is refused', async () => {
    const r = await run('dashboard', '--ignore', ign('mfe-scoped.json', { ignoreVersion: 1, scope: 'remote-react', entries: [] }));
    expect([r.code, r.err]).toEqual([2, expect.stringContaining('only reads an ignore file with scope "fleet"')]);
    expect((await run('dashboard', '--ignore', join(work, 'missing.json'))).code).toBe(1);
  });
  it('feat-0306:order the same rules: an escalated or expired entry no longer hides the finding', async () => {
    const f = ign('fleet-old.json', { ignoreVersion: 1, scope: 'fleet', entries: [{ fingerprint: fps.reactYellow, level: 'info' }, { fingerprint: fps.reactSecret, level: 'red', reason: 'r', expires: '2020-01-01' }] });
    const d = fleetData((await run('dashboard', '--ignore', f, '--json')).json().file);
    expect(d.ignore.hiddenCount).toBe(0);
    expect(d.report.rows.map((x: any) => x.fingerprint)).toEqual(expect.arrayContaining([fps.reactYellow, fps.reactSecret]));
  });
});
