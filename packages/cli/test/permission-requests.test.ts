// @vitest-environment jsdom
// Idea 7, permission requests. feat-0309: pending approval on the violation leaderboard. feat-0310: permissions list
// with a state filter. feat-0311: permissions approve and deny write the host policy JSON, with a ticketRef.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { HostPolicyRegistry, type HostPolicy } from '@crosshairsjs/runtime';
import { validateArtifact } from '../../dev-middleware/src/index.js';
import { report, isPendingApproval } from '../src/fleet.js';
import { fmtReport } from '../src/format.js';
import { renderDashboard } from '../src/dashboard.js';
import { permissionRequests, fmtPermissionRequests, decide, permissions } from '../src/permissions.js';
import { findManifestFiles } from '../src/explain.js';
import { main } from '../src/index.js';
import type { Store } from '../src/store.js';

const SHA = 'acme/cart@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0';
const SHA2 = 'acme/cart@0123456789abcdef0123456789abcdef01234567';
const cli = async (args: string[]) => { const out: string[] = []; const err: string[] = []; const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) }); return { code, out: out.join('\n'), err: err.join('\n') }; };
const schemaOk = (j: unknown) => expect(validateArtifact('cli', j)).toEqual({ ok: true, errors: [] });

// ------------------------------------------------------------------ leaderboard (feat-0309)

type V = { fingerprint: string; rule: string; card: string; resource: string; approvalState?: string; hostDecision?: string | null; mfe?: string; ownerTeam?: string };
const snap = (id: string, vs: V[], startedAt = '2026-12-25T00:00:00Z') => ({
  file: `${id}.json`, migratedFrom: null,
  snap: {
    env: 'sit', trail: [], mfes: { cart: { ownerTeam: 'team-cart' } }, compliance: [], incidents: [],
    governanceViolationsByResource: Object.fromEntries(vs.map((v, i) => [`${v.resource}#${i}`, [{ seq: i + 1, t: i, mfe: 'cart', ownerTeam: 'team-cart', policyMode: 'report', attributionConfidence: 'exact', offendingSymbol: null, ...v }]])),
    envelope: { sessionId: id, instance: { instanceId: `i-${id}`, startedAt }, journeyId: 'j', seq: 1 },
    health: { latest: { degraded: false, degradedReasons: [], attributionUnknown: { pct: 0 }, droppedEvents: { total: 0 } } },
  },
});
const store = (...sessions: ReturnType<typeof snap>[]): Store => ({ dir: '', latest: null, currentSessionOnly: false, problems: [], incidents: [], sessions } as unknown as Store);
const PENDING: V = { fingerprint: 'fp-00000000000a', rule: 'undeclared-write', card: 'info', resource: 'win::__CART_TOTAL__', approvalState: 'pending-review' };
const DENIED: V = { fingerprint: 'fp-00000000000b', rule: 'undeclared-write', card: 'yellow', resource: 'win::__PROMO__', approvalState: 'host-default', hostDecision: 'denied' };
const READ: V = { fingerprint: 'fp-00000000000c', rule: 'undeclared-read', card: 'info', resource: 'win::__THEME__', approvalState: 'pending-review' };

describe('feat-0309 pending approval on the violation leaderboard', () => {
  it('feat-0309:happy feat-0301:happy a request waiting for the host is counted under pending approval; a rejected one stays a finding', () => {
    const r = report(store(snap('s1', [PENDING, DENIED, READ])));
    expect(r.byTeam).toEqual([{ team: 'team-cart', mfes: ['cart'], findings: 1, red: 0, yellow: 1, info: 0, pendingApproval: 2 }]);
    expect(r.rows.find((x) => x.fingerprint === 'fp-00000000000a')!.pendingApproval).toBe(true);
    expect(r.rows.find((x) => x.fingerprint === 'fp-00000000000b')!.pendingApproval).toBe(false);
    const t = fmtReport(r);
    expect(t).toContain('1 finding(s) by fingerprint, 2 pending approval');
    expect(t).toContain('info 0 · pending approval 2');
    expect(t).toMatch(/PENDING undeclared-write\s+win::__CART_TOTAL__/);
  });
  it('feat-0309:fallback feat-0301:fallback an artifact with no approvalState (older runtime) stays a finding', () => {
    const { approvalState: _, ...old } = PENDING;
    const r = report(store(snap('s1', [old])));
    expect(r.byTeam[0]).toMatchObject({ findings: 1, info: 1, pendingApproval: 0 });
    expect(fmtReport(r)).not.toContain('pending approval');
  });
  it('feat-0309:input only an undeclared read or write of a requested global is pending; other rules on it stay findings', () => {
    expect(isPendingApproval(PENDING)).toBe(true);
    expect(isPendingApproval(READ)).toBe(true);
    // The host approved the read; the requested write still waits.
    expect(isPendingApproval({ ...PENDING, approvalState: 'approved-partial' })).toBe(true);
    expect(isPendingApproval({ ...PENDING, approvalState: 'approved-partial', card: 'yellow' })).toBe(false);
    expect(isPendingApproval({ ...PENDING, rule: 'zombie-write', card: 'yellow' })).toBe(false);
    expect(isPendingApproval({ ...PENDING, rule: 'cross-mfe-clobber', card: 'yellow' })).toBe(false);
    expect(isPendingApproval({ ...PENDING, resource: 'ls::cart' })).toBe(false);
    expect(isPendingApproval({ ...PENDING, approvalState: 'host-default' })).toBe(false);
    expect(isPendingApproval({ ...PENDING, approvalState: 'unmanifested' })).toBe(false);
  });
  it('feat-0309:order feat-0301:order the newest session decides: pending then denied is a finding, denied then pending is pending', () => {
    const later = { ...PENDING, card: 'yellow', approvalState: 'host-default', hostDecision: 'denied' };
    const a = report(store(snap('s1', [PENDING]), snap('s2', [later], '2026-12-26T00:00:00Z')));
    expect(a.byTeam[0]).toMatchObject({ findings: 1, pendingApproval: 0 });
    const b = report(store(snap('s1', [later]), snap('s2', [PENDING], '2026-12-26T00:00:00Z')));
    expect(b.byTeam[0]).toMatchObject({ findings: 0, pendingApproval: 1 });
    expect(b.rows[0]).toMatchObject({ occurrences: 2, sessions: 2, pendingApproval: true });
  });
  it('feat-0309:integration feat-0304:happy the dashboard leaderboard renders a Pending approval column and the findings table marks the row; report JSON matches the schema', () => {
    const s = store(snap('s1', [PENDING, DENIED]));
    schemaOk(JSON.parse(JSON.stringify(report(s))));
    // The page renders the report as built; the other sections get empty data.
    const html = renderDashboard({ cliSchemaVersion: 2, kind: 'dashboard', generatedBy: 't', report: report(s), compliance: { summary: { text: 'ok', reporting: 0, remotes: 0 }, remotes: [] } as any, incidents: [], contested: [], sessions: [], artifactBase: '', repositories: {}, ignore: null });
    const errors: string[] = []; const vc = new VirtualConsole(); vc.on('jsdomError', (e) => errors.push(e.message));
    const doc = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc }).window.document;
    expect(errors).toEqual([]);
    const head = [...doc.querySelectorAll('#leaderboard th')].map((h) => h.textContent);
    expect(head).toEqual(['Team', 'MFEs', 'Findings', 'Red', 'Yellow', 'Info', 'Pending approval', 'In latest session / not', '']);
    const cells = [...doc.querySelectorAll('#leaderboard tbody td')].map((c) => c.textContent);
    expect(cells.slice(2, 8)).toEqual(['1', '0', '1', '0', '1', '1 / 0']);
    expect(doc.querySelector('#leaderboard')!.textContent).toContain('permissions list --state pending');
    expect([...doc.querySelectorAll('#findings td')].map((c) => c.textContent)).toContain('PENDING APPROVAL');
  });
  it('feat-0304:fallback with nothing pending the column reads 0 and the page adds no hint', () => {
    const s = store(snap('s1', [DENIED]));
    const html = renderDashboard({ cliSchemaVersion: 2, kind: 'dashboard', generatedBy: 't', report: report(s), compliance: { summary: { text: 'ok', reporting: 0, remotes: 0 }, remotes: [] } as any, incidents: [], contested: [], sessions: [], artifactBase: '', repositories: {}, ignore: null });
    const doc = new JSDOM(html, { runScripts: 'dangerously' }).window.document;
    expect([...doc.querySelectorAll('#leaderboard tbody td')].map((c) => c.textContent).slice(2, 7)).toEqual(['1', '0', '1', '0', '0']);
    expect(doc.querySelector('#leaderboard')!.textContent).not.toContain('permissions list');
  });
});

// ------------------------------------------------------------------ permissions list (feat-0310)

const CART = {
  mfe: 'cart', ownerTeam: 'team-cart',
  globals: {
    reads: ['__THEME__'],
    writes: ['__CART_COUNT__'],
    requestedPermissions: [
      { key: '__CART_TOTAL__', access: 'write', reason: 'badge total', repoRef: SHA },
      { key: '__PROMO__', access: 'readwrite', reason: 'promo banner', repoRef: SHA },
      { key: '__DRAFT__', access: 'read', reason: '' },
      { key: '__USER__', access: 'readwrite', reason: 'greeting', repoRef: SHA },
    ],
  },
};
const WISH = { mfe: 'wishlist', ownerTeam: 'team-wish', globals: { requestedPermissions: [{ key: '__WISH__', access: 'write', reason: 'count', repoRef: SHA2 }, { key: '__LEGACY_X__', access: 'read', reason: 'old api' }] } };
const HOST = { mfe: 'host', ownerTeam: 'platform', role: 'host', globals: { writes: ['__APP__'] } };
const POLICY: HostPolicy = {
  policyVersion: '2026.12', allow: ['win::__LEGACY_*'],
  grants: [
    { mfe: 'cart', resource: 'win::__CART_COUNT__', access: 'write', state: 'approved', repoRef: SHA },
    { mfe: 'cart', resource: 'win::__PROMO__', access: 'readwrite', state: 'approved', repoRef: SHA },
    { mfe: 'cart', resource: 'win::__PROMO__', access: 'write', state: 'denied' },
    { mfe: 'cart', resource: 'win::__USER__', access: 'read', state: 'approved', repoRef: SHA },
    { mfe: 'cart', resource: 'win::__THEME__', access: 'read', state: 'approved', repoRef: 'acme/cart@main' },
    { mfe: 'wishlist', resource: 'win::__WISH__', access: 'write', state: 'revoked' },
  ],
};
const fleet = (extra: Record<string, unknown> = {}) => {
  const d = mkdtempSync(join(tmpdir(), 'cx-req-'));
  for (const [name, m] of Object.entries({ cart: CART, wishlist: WISH, host: HOST, ...extra })) { mkdirSync(join(d, name)); writeFileSync(join(d, name, 'crosshairs.manifest.json'), typeof m === 'string' ? m : JSON.stringify(m, null, 2) + '\n'); }
  writeFileSync(join(d, 'host-policy.json'), JSON.stringify(POLICY, null, 4) + '\n');
  return d;
};
const stateOf = (r: ReturnType<typeof permissionRequests>, mfe: string, key: string) => r.rows.filter((x) => x.mfe === mfe && x.key === key).map((x) => x.state);

describe('feat-0310 permissions list', () => {
  it('feat-0310:happy every request across the remotes, each with its state under the host policy', async () => {
    const d = fleet();
    const r = permissionRequests(await findManifestFiles(d), { policy: POLICY, policyFile: 'host-policy.json', cwd: d });
    expect(stateOf(r, 'cart', '__CART_COUNT__')).toEqual(['approved']);
    expect(stateOf(r, 'cart', '__CART_TOTAL__')).toEqual(['pending']);
    expect(stateOf(r, 'cart', '__PROMO__')).toEqual(['denied']);
    expect(stateOf(r, 'cart', '__USER__')).toEqual(['partial']);
    expect(stateOf(r, 'cart', '__DRAFT__')).toEqual(['no-justification']);
    expect(stateOf(r, 'wishlist', '__WISH__')).toEqual(['revoked']);
    expect(stateOf(r, 'wishlist', '__LEGACY_X__')).toEqual(['host-allowed']);
    // The host's own globals are its own, not requests.
    expect(r.rows.some((x) => x.mfe === 'host')).toBe(false);
    expect(r.counts).toMatchObject({ pending: 2, partial: 1, approved: 1, denied: 1, revoked: 1, 'no-justification': 1, 'host-allowed': 1 });
    expect(r.rows[0].state).toBe('pending');
    expect(r.rows.find((x) => x.key === '__CART_TOTAL__')).toEqual({ mfe: 'cart', ownerTeam: 'team-cart', key: '__CART_TOTAL__', access: 'write', from: 'requestedPermissions', reason: 'badge total', repoRef: SHA, state: 'pending', ticketRef: null, note: null, file: 'cart/crosshairs.manifest.json' });
  });
  it('feat-0310:happy --state pending lists only what waits for the host, and --mfe narrows it', async () => {
    const d = fleet();
    const r = await cli(['permissions', 'list', '--state', 'pending', '--manifests', d, '--host-policy', join(d, 'host-policy.json'), '--json']);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out); schemaOk(j);
    expect(j.rows.map((x: any) => `${x.mfe}:${x.key}`)).toEqual(['cart:__CART_TOTAL__', 'cart:__THEME__']);
    expect(j.counts.approved).toBe(1); // counts cover every request, the rows only the filter
    const m = await cli(['permissions', 'list', '--state', 'pending', '--mfe', 'wishlist', '--manifests', d, '--host-policy', join(d, 'host-policy.json')]);
    expect(m.out).toContain('Showing 0 pending for wishlist.');
    const t = await cli(['permissions', 'list', '--state', 'pending', '--manifests', d, '--host-policy', join(d, 'host-policy.json')]);
    expect(t.out).toContain('Permission requests · ' + join(d, 'host-policy.json') + ' (policy 2026.12)');
    expect(t.out).toMatch(/pending\s+cart \(team-cart\) · __CART_TOTAL__ · write · requestedPermissions/);
    expect(t.out).toContain('reason: "badge total" · repoRef ' + SHA);
  });
  it('feat-0310:fallback without --host-policy every request is unknown, never pending, and the output says how to decide them', async () => {
    const d = fleet();
    const r = permissionRequests(await findManifestFiles(d), { cwd: d });
    expect(new Set(r.rows.map((x) => x.state))).toEqual(new Set(['unknown', 'no-justification']));
    expect(r.hostPolicy).toBeNull();
    expect(fmtPermissionRequests(r)).toContain('Pass --host-policy <file>');
    const empty = permissionRequests([], { policy: POLICY });
    expect(fmtPermissionRequests(empty)).toContain('No window-global requests in these manifests.');
  });
  it('feat-0310:input a bad --state exits 2; an approval with no commit SHA stays pending with a note; an invalid manifest is listed as skipped', async () => {
    const d = fleet({ broken: { ownerTeam: 'x' } });
    expect((await cli(['permissions', 'list', '--state', 'waiting', '--manifests', d])).code).toBe(2);
    expect((await cli(['permissions', 'list', 'extra', '--manifests', d])).code).toBe(2);
    expect((await cli(['permissions', 'list', '--manifests', d, '--host-policy', join(d, 'nope.json')])).code).toBe(1);
    const r = permissionRequests(await findManifestFiles(d), { policy: POLICY, cwd: d });
    const theme = r.rows.find((x) => x.key === '__THEME__')!;
    expect(theme).toMatchObject({ state: 'pending', from: 'reads', reason: null });
    expect(theme.note).toMatch(/without a 40-character commit SHA/);
    // findManifestFiles drops files with no mfe; one with an mfe and no ownerTeam is skipped here.
    const bad = permissionRequests([{ file: join(d, 'x.json'), raw: { mfe: 'x' } }, { file: join(d, 'y.json'), raw: CART }], { policy: POLICY, cwd: d });
    expect(bad.problems).toEqual(['x.json: not a valid manifest']);
    expect(bad.rows.length).toBe(6);
  });
  it('feat-0310:order a denial beats an approval whatever their order, and the host allow list comes before any grant', async () => {
    const d = fleet();
    const files = await findManifestFiles(d);
    const flipped = { ...POLICY, grants: [...POLICY.grants!].reverse() };
    expect(stateOf(permissionRequests(files, { policy: flipped }), 'cart', '__PROMO__')).toEqual(['denied']);
    const allowAll = { ...POLICY, allow: ['win::__*'] };
    expect(stateOf(permissionRequests(files, { policy: allowAll }), 'cart', '__PROMO__')).toEqual(['host-allowed']);
  });
  it('feat-0310:integration the states match the runtime HostPolicyRegistry, and the list follows archive and the no-justification rule', async () => {
    const d = fleet();
    const files = await findManifestFiles(d);
    const reg = new HostPolicyRegistry(); reg.set(POLICY);
    // The runtime ignores the SHA-less approval of __THEME__ and applies the denial of __PROMO__'s write.
    expect(reg.decision('cart', 'win::__THEME__', 'read')).toBeNull();
    expect(reg.decision('cart', 'win::__PROMO__', 'write')).toBe('denied');
    expect(reg.decision('cart', 'win::__CART_COUNT__', 'write')).toBe('approved');
    await permissions('archive', { files, mfe: 'cart', key: '__CART_TOTAL__', cwd: d, now: new Date('2026-12-25T12:00:00Z') });
    const after = permissionRequests(await findManifestFiles(d), { policy: POLICY, cwd: d });
    expect(after.rows.some((x) => x.key === '__CART_TOTAL__')).toBe(false);
  });
  it('feat-0310:input a win:: entry in approved.read or approved.write is a request too, and an empty approved.reasons rejects it', async () => {
    const d = fleet({ legacy: { mfe: 'legacy', ownerTeam: 'team-legacy', approved: { write: ['win::__LEG_W__', 'ls::legacy'], read: ['win::__LEG_R__'], reasons: { 'win::__LEG_W__': 'old badge', 'win::__LEG_R__': '' } } } });
    const r = permissionRequests(await findManifestFiles(d), { policy: POLICY, mfe: 'legacy', cwd: d });
    expect(r.rows.map((x) => [x.key, x.from, x.access, x.state, x.reason])).toEqual([['__LEG_W__', 'approved.write', 'write', 'pending', 'old badge'], ['__LEG_R__', 'approved.read', 'read', 'no-justification', '']]);
    // Counts follow --mfe.
    expect(r.counts).toMatchObject({ pending: 1, 'no-justification': 1, approved: 0 });
    expect((await run(d, 'approve', '__LEG_W__', '--mfe', 'legacy', '--ref', SHA2)).code).toBe(0);
    expect(stateOf(permissionRequests(await findManifestFiles(d), { policy: policyOf(d) }), 'legacy', '__LEG_W__')).toEqual(['approved']);
  });
  it('feat-0310:input a pattern request names the narrower grants the host decides on their own', async () => {
    const d = fleet({ pat: { mfe: 'pat', ownerTeam: 't', globals: { requestedPermissions: [{ key: 'app.*', access: 'read', reason: 'config' }] } } });
    const p = { ...POLICY, grants: [...POLICY.grants!, { mfe: 'pat', resource: 'win::app.user', access: 'read' as const, state: 'denied' as const }] };
    const row = permissionRequests(await findManifestFiles(d), { policy: p, mfe: 'pat' }).rows[0];
    expect(row.state).toBe('pending');
    expect(row.note).toContain('denied app.user');
  });
});

// ------------------------------------------------------------------ approve and deny (feat-0311)

const policyOf = (d: string) => JSON.parse(readFileSync(join(d, 'host-policy.json'), 'utf8')) as HostPolicy;
const run = async (d: string, ...a: string[]) => cli(['permissions', ...a, '--manifests', d, '--host-policy', join(d, 'host-policy.json')]);

describe('feat-0311 permissions approve and deny', () => {
  it('feat-0311:happy approve writes a grant pinned to the request repoRef, and the request then lists as approved', async () => {
    const d = fleet();
    const r = await run(d, 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--json');
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out); schemaOk(j);
    expect(j).toMatchObject({ action: 'approve', state: 'approved', grant: { mfe: 'cart', resource: 'win::__CART_TOTAL__', access: 'write', state: 'approved', repoRef: SHA }, replaced: [], warnings: [] });
    expect(policyOf(d).grants!.at(-1)).toEqual({ mfe: 'cart', resource: 'win::__CART_TOTAL__', access: 'write', state: 'approved', repoRef: SHA });
    const reg = new HostPolicyRegistry(); reg.set(policyOf(d));
    expect(reg.decision('cart', 'win::__CART_TOTAL__', 'write')).toBe('approved');
    const t = await run(d, 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--ticket-ref', 'PLAT-123');
    expect(t.out).toContain('Approved __CART_TOTAL__ (write) for cart, pinned to ' + SHA + ', ticket PLAT-123');
    expect(policyOf(d).grants!.at(-1)).toMatchObject({ ticketRef: 'PLAT-123' });
    const l = permissionRequests(await findManifestFiles(d), { policy: policyOf(d), cwd: d });
    expect(l.rows.find((x) => x.key === '__CART_TOTAL__')).toMatchObject({ state: 'approved', ticketRef: 'PLAT-123' });
    expect(fmtPermissionRequests(l)).toContain('· ticket PLAT-123 ·');
    expect(t.out).toContain('It replaces 1 earlier grant(s)');
    expect(policyOf(d).grants!.filter((g) => g.resource === 'win::__CART_TOTAL__')).toHaveLength(1);
  });
  it('feat-0311:fallback a request with no repoRef needs --ref; deny on an approved grant writes revoked, on a pending one denied', async () => {
    const d = fleet();
    const no = await run(d, 'approve', '__THEME__', '--mfe', 'cart');
    expect(no.code).toBe(2);
    expect(no.err).toContain('Pass --ref <repository>@<40-character commit SHA>');
    const ok = await run(d, 'approve', '__THEME__', '--mfe', 'cart', '--ref', SHA2, '--json');
    expect(JSON.parse(ok.out)).toMatchObject({ state: 'approved', grant: { access: 'read', repoRef: SHA2 }, replaced: [{ state: 'approved', repoRef: 'acme/cart@main' }] });
    const rv = JSON.parse((await run(d, 'deny', '__CART_COUNT__', '--mfe', 'cart', '--json')).out);
    expect(rv).toMatchObject({ grant: { state: 'revoked', access: 'write' }, state: 'revoked' });
    const dn = JSON.parse((await run(d, 'deny', '__CART_TOTAL__', '--mfe', 'cart', '--json')).out);
    expect(dn).toMatchObject({ grant: { state: 'denied', access: 'write' }, state: 'denied' });
    expect(dn.grant).not.toHaveProperty('repoRef');
    expect(dn.grant).not.toHaveProperty('ticketRef');
    const dt = JSON.parse((await run(d, 'deny', '__USER__', '--mfe', 'cart', '--ticket-ref', 'PLAT-9', '--json')).out);
    expect(dt.grant).toMatchObject({ state: 'revoked', ticketRef: 'PLAT-9' });
  });
  it('feat-0311:input unrequested keys, rejected requests, bad refs, wider access and broken policy files are refused without writing', async () => {
    const d = fleet();
    const before = readFileSync(join(d, 'host-policy.json'), 'utf8');
    expect((await run(d, 'approve', '__NOPE__', '--mfe', 'cart')).code).toBe(1);
    const nj = await run(d, 'approve', '__DRAFT__', '--mfe', 'cart', '--ref', SHA);
    expect(nj.code).toBe(2); expect(nj.err).toContain('no justification');
    expect((await run(d, 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--ref', 'acme/cart@main')).code).toBe(2);
    expect((await run(d, 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--access', 'readwrite')).code).toBe(2);
    expect((await run(d, 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--access', 'all')).code).toBe(2);
    expect((await run(d, 'deny', '__NOPE__', '--mfe', 'cart')).code).toBe(1);
    expect((await run(d, 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--ticket-ref', 'PLAT-1\nrm')).code).toBe(2);
    expect((await run(d, 'deny', '__CART_TOTAL__', '--mfe', 'cart', '--ticket-ref', 'x'.repeat(101))).code).toBe(2);
    expect((await cli(['permissions', 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--manifests', d])).code).toBe(2);
    expect((await cli(['permissions', 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--manifests', d, '--host-policy', join(d, 'missing.json')])).code).toBe(1);
    expect(readFileSync(join(d, 'host-policy.json'), 'utf8')).toBe(before);
    writeFileSync(join(d, 'bad.json'), '{ nope');
    expect((await cli(['permissions', 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--manifests', d, '--host-policy', join(d, 'bad.json')])).code).toBe(2);
    writeFileSync(join(d, 'arr.json'), '{"grants": {}}');
    expect((await cli(['permissions', 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--manifests', d, '--host-policy', join(d, 'arr.json')])).code).toBe(2);
  });
  it('feat-0311:order approve replaces an earlier denial for the key, but a pattern denial still wins and is named', async () => {
    const d = fleet();
    const r = JSON.parse((await run(d, 'approve', '__PROMO__', '--mfe', 'cart', '--json')).out);
    expect(r.replaced.map((g: any) => g.state)).toEqual(['approved', 'denied']);
    expect(r.state).toBe('approved');
    const p = policyOf(d); p.grants!.push({ mfe: 'cart', resource: 'win::__PRO*', access: 'write', state: 'denied' });
    writeFileSync(join(d, 'host-policy.json'), JSON.stringify(p, null, 4));
    const again = JSON.parse((await run(d, 'approve', '__PROMO__', '--mfe', 'cart', '--json')).out);
    expect(again.state).toBe('denied');
    expect(again.warnings[0]).toMatch(/still denies the write/);
    const part = JSON.parse((await run(d, 'approve', '__USER__', '--mfe', 'cart', '--access', 'read', '--json')).out);
    expect(part.warnings).toEqual(['the request asks for readwrite; this approves only read, so the request stays partly approved']);
  });
  it('feat-0311:order a decision on one access keeps the grant for the other access', async () => {
    const d = fleet();
    // __USER__ has a read approval. Denying the write keeps it, and the write was never approved, so it is denied.
    const r = JSON.parse((await run(d, 'deny', '__USER__', '--mfe', 'cart', '--access', 'write', '--json')).out);
    expect(r.grant).toMatchObject({ state: 'denied', access: 'write' });
    expect(r.replaced).toEqual([]);
    const reg = () => { const x = new HostPolicyRegistry(); x.set(policyOf(d)); return x; };
    expect(reg().decision('cart', 'win::__USER__', 'read')).toBe('approved');
    expect(reg().decision('cart', 'win::__USER__', 'write')).toBe('denied');
    // __PROMO__ has a readwrite approval and a write denial. Approving the read narrows the approval's other access away from nothing.
    const a = JSON.parse((await run(d, 'approve', '__PROMO__', '--mfe', 'cart', '--access', 'read', '--json')).out);
    expect(a.replaced.map((g: any) => `${g.state} ${g.access}`)).toEqual(['approved readwrite']);
    expect(policyOf(d).grants!.filter((g) => g.resource === 'win::__PROMO__').map((g) => `${g.state} ${g.access}`)).toEqual(['approved write', 'denied write', 'approved read']);
    expect(reg().decision('cart', 'win::__PROMO__', 'write')).toBe('denied');
    const v = JSON.parse((await run(d, 'deny', '__CART_COUNT__', '--mfe', 'cart', '--access', 'write', '--json')).out);
    expect(v.grant.state).toBe('revoked');
  });
  it('feat-0311:order an approved write covers the read, as in the runtime: a read-only deny is refused, a write approval drops a read denial, a narrowed grant is named', async () => {
    const d = fleet({ rw: { mfe: 'rw', ownerTeam: 't', globals: { reads: ['__K__'], writes: ['__K__'], requestedPermissions: [{ key: '__J__', access: 'readwrite', reason: 'j', repoRef: SHA }] } } });
    const p = policyOf(d);
    p.grants!.push({ mfe: 'rw', resource: 'win::__K__', access: 'readwrite', state: 'approved', repoRef: SHA }, { mfe: 'rw', resource: 'win::__J__', access: 'readwrite', state: 'denied' });
    writeFileSync(join(d, 'host-policy.json'), JSON.stringify(p, null, 2));
    const no = await run(d, 'deny', '__K__', '--mfe', 'rw', '--access', 'read');
    expect(no.code).toBe(2); expect(no.err).toContain('Deny the write too (--access readwrite)');
    // Denying only the write: the state names the touched row, and the text says what was kept.
    const w = await run(d, 'deny', '__K__', '--mfe', 'rw', '--access', 'write', '--json');
    expect(JSON.parse(w.out)).toMatchObject({ state: 'revoked', replaced: [{ state: 'approved', access: 'readwrite', keptAs: 'read' }] });
    expect((await run(d, 'deny', '__K__', '--mfe', 'rw', '--access', 'write')).out).not.toContain('kept as');
    // A write approval over a readwrite denial: the read denial goes too, so the CLI and the runtime agree.
    const a = JSON.parse((await run(d, 'approve', '__J__', '--mfe', 'rw', '--access', 'write', '--json')).out);
    expect(a.replaced).toEqual([{ mfe: 'rw', resource: 'win::__J__', access: 'readwrite', state: 'denied' }]);
    expect(a.state).toBe('approved');
    const reg = new HostPolicyRegistry(); reg.set(policyOf(d));
    expect(reg.decision('rw', 'win::__J__', 'read')).toBeNull();
    expect(stateOf(permissionRequests(await findManifestFiles(d), { policy: policyOf(d) }), 'rw', '__J__')).toEqual(['approved']);
    // A read denial beside a write approval still lists as approved, because the runtime allows the read.
    const q = policyOf(d); q.grants!.push({ mfe: 'rw', resource: 'win::__J__', access: 'read', state: 'denied' });
    expect(stateOf(permissionRequests(await findManifestFiles(d), { policy: q }), 'rw', '__J__')).toEqual(['approved']);
    const t = await run(d, 'approve', '__J__', '--mfe', 'rw', '--access', 'read');
    expect(t.code).toBe(0);
    // Approving only the write of a readwrite request approves it all: no partial warning.
    const full = JSON.parse((await run(d, 'approve', '__J__', '--mfe', 'rw', '--access', 'write', '--json')).out);
    expect(full).toMatchObject({ state: 'approved', warnings: [] });
  });
  it('feat-0311:input a deny that another grant would undo is refused without writing; a SHA-less write approval doesn\'t block it', async () => {
    const d = fleet({ rw: { mfe: 'rw', ownerTeam: 't', globals: { reads: ['__K__', '__R__'] } } });
    const p = policyOf(d);
    p.grants!.push({ mfe: 'rw', resource: 'win::__K*', access: 'write', state: 'approved', repoRef: SHA }, { mfe: 'rw', resource: 'win::__R__', access: 'write', state: 'approved', repoRef: 'acme/rw@main' });
    writeFileSync(join(d, 'host-policy.json'), JSON.stringify(p, null, 2));
    const before = readFileSync(join(d, 'host-policy.json'), 'utf8');
    const r = await run(d, 'deny', '__K__', '--mfe', 'rw');
    expect(r.code).toBe(2);
    expect(r.err).toContain('Another grant would still approve the read of __K__');
    expect(readFileSync(join(d, 'host-policy.json'), 'utf8')).toBe(before);
    // The runtime ignores the approval without a commit SHA, so denying the read works.
    const ok = await run(d, 'deny', '__R__', '--mfe', 'rw');
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('The request is now denied.');
    // A pattern read denial beside an exact write approval: no false "denial wins" warning.
    const q = policyOf(d); q.grants!.push({ mfe: 'cart', resource: 'win::__CART_T*', access: 'read', state: 'denied' });
    writeFileSync(join(d, 'host-policy.json'), JSON.stringify(q, null, 2));
    expect(JSON.parse((await run(d, 'approve', '__CART_TOTAL__', '--mfe', 'cart', '--json')).out).warnings).toEqual([]);
  });
  it('feat-0311:input a policy file with a byte order mark is read and written back with it', async () => {
    const d = fleet();
    writeFileSync(join(d, 'host-policy.json'), '\uFEFF' + JSON.stringify(POLICY, null, 2) + '\n');
    expect((await run(d, 'approve', '__CART_TOTAL__', '--mfe', 'cart')).code).toBe(0);
    const text = readFileSync(join(d, 'host-policy.json'), 'utf8');
    expect(text.startsWith('\uFEFF{\n  "policyVersion"')).toBe(true);
    expect((await run(d, 'list', '--state', 'approved', '--json')).code).toBe(0);
  });
  it('feat-0311:integration the file keeps its indent, other grants and fields, and the runtime reads the result', async () => {
    const d = fleet();
    await run(d, 'approve', '__USER__', '--mfe', 'cart');
    const text = readFileSync(join(d, 'host-policy.json'), 'utf8');
    expect(text).toMatch(/^\{\n {4}"policyVersion": "2026.12",/);
    const p = policyOf(d);
    expect(p.allow).toEqual(['win::__LEGACY_*']);
    expect(p.grants!.length).toBe(POLICY.grants!.length);
    const reg = new HostPolicyRegistry(); reg.set(p);
    expect(reg.decision('cart', 'win::__USER__', 'write')).toBe('approved');
    expect(reg.decision('wishlist', 'win::__WISH__', 'write')).toBe('revoked');
    const list = permissionRequests(await findManifestFiles(d), { policy: p, cwd: d });
    expect(stateOf(list, 'cart', '__USER__')).toEqual(['approved']);
  });
});
