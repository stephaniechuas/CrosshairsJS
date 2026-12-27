// @vitest-environment jsdom
// feat-0408: crosshairs report --scenario, one test scenario across runs, from sessions the real runtime recorded.
import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, serializeArtifact, type FnMeta, type Snapshot } from '@crosshairsjs/runtime';
import { validateArtifact } from '../../dev-middleware/src/index.js';
import { main, loadStore } from '../src/index.js';
import { report, scenario } from '../src/fleet.js';

const manifests = [
  { mfe: 'cart', ownerTeam: 'team-cart', approved: { write: ['storage::local::cart:*'] } },
  { mfe: 'checkout', ownerTeam: 'team-checkout', approved: { write: ['storage::local::co:*'] } },
];
const meta = (mfe: string, symbol: string, buildId: string): FnMeta => ({ mfe, file: `src/${symbol}.ts`, line: 3, symbol, ownerTeam: `team-${mfe}`, buildId, sv: 1, pv: '0.5.0' });
const S = 'checkout-pays-3f2a91c0';

/** One recorded session. `clobber` makes checkout write cart's key (finding F); `prefs` makes cart write checkout's key (finding G). */
function snap(o: { correlation?: Record<string, string>; clobber?: boolean; prefs?: boolean; build?: string }): Snapshot {
  localStorage.clear(); sessionStorage.clear();
  const cx: any = boot({ env: 'sit', activate: true, console: false, ...(o.correlation ? { correlation: o.correlation } : {}) })!;
  for (const m of manifests) cx.registerManifest(m); // as each remote does when it runs
  const b = o.build ?? 'b1';
  cx.wrapFn(() => localStorage.setItem('cart:items', '[]'), meta('cart', 'save', `cart-${b}`))();
  cx.wrapFn(() => localStorage.setItem('co:step', '1'), meta('checkout', 'start', `checkout-${b}`))();
  if (o.clobber) cx.wrapFn(() => localStorage.setItem('cart:items', '[1]'), meta('checkout', 'reset', `checkout-${b}`))();
  if (o.prefs) cx.wrapFn(() => localStorage.setItem('co:step', '2'), meta('cart', 'peek', `cart-${b}`))();
  const s = cx.snapshot();
  cx.reset();
  return s;
}
const tag = (runId: string, attempt = 0, scenarioId = S) => ({ runId, scenarioId, attempt: String(attempt) });

let dir = '';
const run = async (...args: string[]) => {
  let out = ''; let err = '';
  const code = await main([...args, '--dir', dir], { out: (s) => (out += s + '\n'), err: (s) => (err += s + '\n') });
  return { code, out, err, json: () => JSON.parse(out) };
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cx-scenario-'));
  const sessions: Snapshot[] = [
    snap({ correlation: tag('r1'), clobber: true, build: 'b1' }), // F on the first attempt, old build
    snap({ correlation: tag('r2'), clobber: true, build: 'b2' }), // F on the first attempt, new build
    snap({ correlation: tag('r3', 0), build: 'b2' }), // clean first attempt...
    snap({ correlation: tag('r3', 1), prefs: true, build: 'b2' }), // ...G only on the retry
    snap({ correlation: tag('r3', 0, 'checkout-pays-with-card-77aa01bc'), clobber: true }), // another scenario
    snap({ clobber: true }), // untagged: not run by the fixture
  ];
  sessions.forEach((s, i) => {
    mkdirSync(join(dir, 'sessions', `s${i}`), { recursive: true });
    writeFileSync(join(dir, 'sessions', `s${i}`, 'latest.json'), serializeArtifact(s));
  });
});

describe('feat-0408 crosshairs report --scenario', () => {
  it('feat-0408:happy each finding shows in how many runs it appeared, and whether on the first attempt or only on a retry', async () => {
    const r = scenario(await loadStore(dir), S);
    expect(r.runs.map((x) => [x.runId, x.attempts])).toEqual([['r1', [0]], ['r2', [0]], ['r3', [0, 1]]]);
    expect(r.rows.map((x) => [x.mfe, x.resource, x.runs, x.firstAttemptRuns, x.retryOnlyRuns])).toEqual([
      ['checkout', 'storage::local::cart:items', 2, 2, 0],
      ['cart', 'storage::local::co:step', 1, 0, 1],
    ]);
    const h = await run('report', '--scenario', S);
    expect(h.code).toBe(0);
    expect(h.out).toMatch(/Scenario checkout-pays-3f2a91c0 · 3 run\(s\) · 4 session\(s\) · 1 untagged session\(s\) left out/);
    expect(h.out).toMatch(/2 of 3 +YELLOW .*cart:items · checkout .*\(first attempt in 2\)/);
    expect(h.out).toMatch(/1 of 3 +YELLOW .*co:step · cart .*\(first attempt in 0, 1 only on retry\)/);
  });

  it('feat-0408:fallback untagged sessions are counted and left out; sessions with a scenario but no run id count as one run each', async () => {
    const store = await loadStore(dir);
    expect(scenario(store, S).untaggedSessions).toBe(1);
    const noRun = { ...store, sessions: store.sessions.map((l) => ({ ...l, snap: { ...l.snap, envelope: { ...l.snap.envelope, correlation: { scenarioId: S } } } })) };
    expect(scenario(noRun, S).runs).toHaveLength(store.sessions.length);
    // A reload stores a second file for the same session: still one session.
    const reload = { ...store, sessions: [...store.sessions, { ...store.sessions[0], file: 'sessions/s0/reload.json' }] };
    expect(scenario(reload, S).sessions).toBe(4);
    expect(scenario(reload, S).runs[0].sessions).toBe(1);
  });

  it('feat-0408:input an unknown id exits 1 and names the nearest ids; --run without --scenario is a usage error; --run narrows to one run', async () => {
    const miss = await run('report', '--scenario', 'checkout-pays', '--json');
    expect(miss.code).toBe(1);
    expect(miss.json().nearest).toEqual(['checkout-pays-3f2a91c0', 'checkout-pays-with-card-77aa01bc']);
    expect((await run('report', '--scenario', 'zzz')).out).toMatch(/No session with scenario zzz\. 1 session\(s\) have no scenario id\./);
    expect((await run('report', '--run', 'r3')).code).toBe(2);
    const one = (await run('report', '--scenario', S, '--run', 'r3', '--json')).json();
    expect(one.runs).toEqual([{ runId: 'r3', sessions: 2, attempts: [0, 1] }]);
    expect(one.rows.map((x: any) => x.resource)).toEqual(['storage::local::co:step']);
  });

  it('feat-0408:order a finding seen only on an older build of its writer is marked with the build it was seen on', async () => {
    const store = await loadStore(dir);
    const old = { ...store, sessions: store.sessions.filter((l) => l.snap.envelope.correlation?.runId !== 'r2') };
    const f = scenario(old, S).rows.find((x) => x.mfe === 'checkout')!;
    expect(f).toMatchObject({ builds: ['checkout-b1'], seenOnLatestBuild: false });
    expect(scenario(store, S).rows.find((x) => x.mfe === 'checkout')).toMatchObject({ builds: ['checkout-b1', 'checkout-b2'], seenOnLatestBuild: true });
    // A later file with no build id doesn't hide the newest known build (b2), so the b1-only finding stays marked.
    const blank = { ...old, sessions: [...old.sessions, { ...old.sessions[0], snap: { ...old.sessions[0].snap, mfes: { checkout: { ...(old.sessions[0].snap.mfes as any).checkout, buildId: null } } } }] };
    expect(scenario(blank, S).rows.find((x) => x.mfe === 'checkout')).toMatchObject({ builds: ['checkout-b1'], seenOnLatestBuild: false });
  });

  it('feat-0408:integration the JSON matches cli.schema.json and the fingerprints are the ones report gives for the same sessions', async () => {
    const j = (await run('report', '--scenario', S, '--json')).json();
    expect(validateArtifact('cli', j)).toEqual({ ok: true, errors: [] });
    const store = await loadStore(dir);
    const same = { ...store, sessions: store.sessions.filter((l) => l.snap.envelope.correlation?.scenarioId === S) };
    expect(j.rows.map((x: any) => x.fingerprint).sort()).toEqual(report(same).rows.map((x) => x.fingerprint).sort());
  });
});
