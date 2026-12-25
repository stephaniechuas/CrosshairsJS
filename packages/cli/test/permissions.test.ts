// Idea 6a, the window-global lifecycle. feat-0213: doctor lists globals dropped since the base branch.
// feat-0214: permissions archive, restore and prune. feat-0215: the retention window in CI.
// feat-0216: declared globals nothing touched. feat-0308: --host-policy lists dormant host grants.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateManifest } from '@crosshairsjs/runtime';
import { validateArtifact } from '../../dev-middleware/src/index.js';
import { permissions, archivedGlobals, retention, PermissionsError } from '../src/permissions.js';
import { findManifestFiles } from '../src/explain.js';
import { manifestCheck } from '../src/fleet.js';
import { manifestWrite, fmtManifestWrite } from '../src/manifest-write.js';
import { mfeView } from '../src/mfe.js';
import { fmtManifestCheck } from '../src/format.js';
import { doctor } from '../src/onboarding.js';
import { main } from '../src/index.js';
import type { Store } from '../src/store.js';

const SHA = 'org/cart@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0';
const CART = { mfe: 'cart', ownerTeam: 'team-cart', repository: 'acme/cart', globals: { reads: ['__THEME__'], writes: ['__CART_COUNT__'], requestedPermissions: [{ key: '__CART_TOTAL__', access: 'write', reason: 'badge total', repoRef: SHA }] } };
const day = (s: string) => new Date(`${s}T12:00:00Z`);
const dir = (m: unknown = CART) => { const d = mkdtempSync(join(tmpdir(), 'cx-perm-')); writeFileSync(join(d, 'crosshairs.manifest.json'), JSON.stringify(m, null, 2) + '\n'); return d; };
const read = (d: string) => JSON.parse(readFileSync(join(d, 'crosshairs.manifest.json'), 'utf8'));
const perm = async (d: string, action: 'archive' | 'restore' | 'prune', key?: string, o: { now?: Date; days?: number; base?: string } = {}) =>
  permissions(action, { files: await findManifestFiles(d), mfe: 'cart', key, cwd: d, now: o.now ?? day('2026-12-25'), days: o.days, base: o.base });
const git = (d: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...a], { cwd: d, stdio: 'pipe' }).toString();
/** A git repo whose main branch has CART committed; the working copy then holds `now`. */
const repo = (now: unknown) => { const d = dir(CART); git(d, 'init', '-q'); git(d, 'add', '.'); git(d, 'commit', '-qm', 'base'); writeFileSync(join(d, 'crosshairs.manifest.json'), JSON.stringify(now, null, 2) + '\n'); return d; };
const store = (trail: unknown[]): Store => ({
  dir: '', latest: null, currentSessionOnly: false, problems: [], incidents: [],
  sessions: [{ file: 's.json', migratedFrom: null, snap: { trail, governanceViolationsByResource: {}, envelope: { sessionId: 's1', instance: { instanceId: 'i1' }, journeyId: 'j', seq: 1, startedAt: '2026-12-25T00:00:00Z' }, health: { latest: { degraded: false } } } }],
} as unknown as Store);
const ev = (op: 'read' | 'write', key: string) => ({ kind: 'win', op, mfe: 'cart', resource: `win::${key}` });
const check = (r: Awaited<ReturnType<typeof doctor>>, name: string) => r.checks.find((c) => c.check === name);
const cli = async (args: string[]) => { const out: string[] = []; const err: string[] = []; const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s) }); return { code, out: out.join('\n'), err: err.join('\n') }; };

describe('feat-0214 permissions archive, restore and prune', () => {
  it('feat-0214:happy archive moves a global into globals.archived with the date and its grant; restore puts it back exactly', async () => {
    const d = dir();
    const a = await perm(d, 'archive', '__CART_TOTAL__');
    expect(a.changed).toEqual([{ key: '__CART_TOTAL__', access: 'write', from: 'requestedPermissions', archivedAt: '2026-12-25', grantRef: SHA, reason: 'badge total' }]);
    expect(read(d).globals.requestedPermissions).toEqual([]);
    expect(read(d).globals.archived).toHaveLength(1);
    // The runtime reads the archived manifest as not declaring the global.
    expect(validateManifest(read(d), () => undefined)!.globals).not.toHaveProperty('archived');
    await perm(d, 'restore', '__CART_TOTAL__', { now: day('2027-02-01') });
    expect(read(d)).toEqual(CART);
  });
  it('feat-0214:fallback a global with no grant reference archives with grantRef null and restores to the list it came from', async () => {
    const d = dir();
    const a = await perm(d, 'archive', '__THEME__');
    expect(a.changed).toEqual([{ key: '__THEME__', access: 'read', from: 'reads', archivedAt: '2026-12-25', grantRef: null }]);
    await perm(d, 'restore', '__THEME__');
    expect(read(d).globals.reads).toEqual(['__THEME__']);
    expect(read(d).globals).not.toHaveProperty('archived');
  });
  it('feat-0214:input an unknown key, a second archive, a restore of a key not archived, and the host manifest are usage errors (exit 2)', async () => {
    const d = dir();
    await expect(perm(d, 'archive', '__NOPE__')).rejects.toThrow(/doesn't declare the global __NOPE__/);
    await perm(d, 'archive', '__THEME__');
    await expect(perm(d, 'archive', '__THEME__')).rejects.toThrow(/already archived \(on 2026-12-25\)/);
    await expect(perm(d, 'restore', '__CART_COUNT__')).rejects.toThrow(/not in cart's globals.archived/);
    expect((await cli(['permissions', 'archive', '__NOPE__', '--mfe', 'cart', '--manifests', d])).code).toBe(2);
    expect((await cli(['permissions', 'archive', '--mfe', 'cart', '--manifests', d])).code).toBe(2);
    expect((await cli(['permissions', 'archive', 'x', '--mfe', 'nobody', '--manifests', d])).code).toBe(1);
    const h = dir({ mfe: 'host', ownerTeam: 'platform', role: 'host', globals: { writes: ['__X__'] } });
    await expect(permissions('archive', { files: await findManifestFiles(h), mfe: 'host', key: '__X__', cwd: h })).rejects.toBeInstanceOf(PermissionsError);
  });
  it('feat-0214:order a global the team already deleted by hand is archived from the base branch, exactly as it was there', async () => {
    const { requestedPermissions, ...rest } = CART.globals;
    const d = repo({ ...CART, globals: rest });
    const a = await perm(d, 'archive', '__CART_TOTAL__', { base: 'main' });
    expect(a.changed[0]).toMatchObject({ key: '__CART_TOTAL__', from: 'requestedPermissions', grantRef: SHA, reason: 'badge total' });
    await perm(d, 'restore', '__CART_TOTAL__');
    expect(read(d).globals.requestedPermissions).toEqual(CART.globals.requestedPermissions);
  });
  it('feat-0214:integration through the CLI: exit 0, text and --json that fits the CLI schema; prune deletes only entries past the window', async () => {
    const d = dir();
    const r = await cli(['permissions', 'archive', '__CART_COUNT__', '--mfe', 'cart', '--manifests', d, '--json']);
    expect(r.code).toBe(0);
    expect(validateArtifact('cli', JSON.parse(r.out)).ok).toBe(true);
    const t = await cli(['permissions', 'restore', '__CART_COUNT__', '--mfe', 'cart', '--manifests', d]);
    expect(t.out).toContain('Restored __CART_COUNT__ (write, writes)');
    const m = read(d); m.globals.archived = [{ key: '__OLD__', access: 'read', from: 'reads', archivedAt: '2026-01-01', grantRef: null }, { key: '__NEW__', access: 'read', from: 'reads', archivedAt: '2026-12-20', grantRef: null }];
    writeFileSync(join(d, 'crosshairs.manifest.json'), JSON.stringify(m, null, 2));
    const p = await perm(d, 'prune');
    expect(p.changed.map((a) => a.key)).toEqual(['__OLD__']);
    expect(read(d).globals.archived.map((a: any) => a.key)).toEqual(['__NEW__']);
    expect((await perm(d, 'prune')).changed).toEqual([]);
  });
});

describe('feat-0215 the retention window in CI', () => {
  const archivedOn = (at: string) => ({ ...CART, globals: { ...CART.globals, archived: [{ key: '__OLD__', access: 'write', from: 'writes', archivedAt: at, grantRef: null }] } });
  it('feat-0215:happy doctor passes on day 74, warns from day 75 to 90, and fails after day 90', async () => {
    const d = dir(archivedOn('2026-01-01'));
    const at = async (n: number) => doctor({ manifestsDir: d, runtimeVersion: '0.5.0', now: new Date(Date.UTC(2026, 0, 1 + n, 9)) });
    const d74 = await at(74);
    expect(check(d74, 'archived globals within retention')).toBeUndefined();
    const d76 = await at(76);
    expect(check(d76, 'archived globals within retention')).toMatchObject({ ok: false, required: false });
    expect(check(d76, 'archived globals within retention')!.detail).toContain('__OLD__ (until 2026-04-01)');
    expect(d76.ok).toBe(true);
    const d91 = await at(91);
    expect(check(d91, 'archived globals within retention')).toMatchObject({ ok: false, required: true });
    expect(check(d91, 'archived globals within retention')!.detail).toContain('npx crosshairs permissions prune --mfe cart');
    expect(d91.ok).toBe(false);
  });
  it('feat-0215:fallback with no host default the window is 90 days; --host-policy archiveRetentionDays changes it', async () => {
    const d = dir(archivedOn('2026-12-01'));
    expect((await doctor({ manifestsDir: d, runtimeVersion: '0.5.0', now: day('2026-12-25') })).ok).toBe(true);
    expect((await doctor({ manifestsDir: d, runtimeVersion: '0.5.0', now: day('2026-12-25'), hostPolicy: { archiveRetentionDays: 14 } })).ok).toBe(false);
    expect(retention(archivedOn('2026-12-01'), day('2026-12-25'), 90).expired).toEqual([]);
  });
  it('feat-0215:input an archivedAt that isn’t a real YYYY-MM-DD date fails doctor and blocks archive and restore', async () => {
    for (const at of ['2026-02-30', '25/12/2026', 20261225, null]) {
      const d = dir(archivedOn(at as any));
      const r = await doctor({ manifestsDir: d, runtimeVersion: '0.5.0' });
      expect(check(r, 'archived globals valid')).toMatchObject({ ok: false, required: true });
      await expect(perm(d, 'archive', '__THEME__')).rejects.toThrow(/not a YYYY-MM-DD date/);
    }
    expect(archivedGlobals({ globals: { archived: 'x' } }).errors).toEqual(['globals.archived must be a list']);
  });
  it('feat-0215:order a revert on day 91 can’t restore the approval: restore is refused and manifest --write asks again; within the window --write restores it', async () => {
    const d = dir(archivedOn('2026-01-01'));
    await expect(perm(d, 'restore', '__OLD__', { now: day('2026-04-02') })).rejects.toThrow(/more than 90 days ago.*request it again/);
    const s = store([ev('write', '__OLD__')]);
    const late = await manifestWrite(s, await findManifestFiles(d), 'cart', d, { now: day('2026-04-02') });
    expect(late.restored).toEqual([]);
    expect(late.added).toEqual([{ resource: 'win::__OLD__', entry: 'globals.requestedPermissions', access: 'write' }]);
    const d2 = dir(archivedOn('2026-03-01'));
    const soon = await manifestWrite(s, await findManifestFiles(d2), 'cart', d2, { now: day('2026-04-02') });
    expect(soon.restored).toEqual([{ resource: 'win::__OLD__', access: 'write', archivedAt: '2026-03-01' }]);
    expect(soon.added).toEqual([]);
    expect(read(d2).globals.writes).toEqual(['__CART_COUNT__', '__OLD__']);
    expect(read(d2).globals).not.toHaveProperty('archived');
    expect(fmtManifestWrite(soon)).toContain('~ restored from globals.archived: __OLD__ (write, archived 2026-03-01)');
  });
  it('feat-0215:integration the manifest schema describes globals.archived; the runtime ignores it', async () => {
    const schema = JSON.parse(readFileSync(new URL('../../../schemas/crosshairs.manifest.schema.json', import.meta.url), 'utf8'));
    expect(schema.properties.globals.properties.archived.items.required).toEqual(['key', 'access', 'from', 'archivedAt']);
    const m = validateManifest(archivedOn('2026-01-01'), () => { throw new Error('no errors expected'); })!;
    expect(m.globals).toEqual({ reads: ['__THEME__'], writes: ['__CART_COUNT__'], requestedPermissions: CART.globals.requestedPermissions });
  });
});

describe('feat-0213 doctor lists globals dropped since the base branch', () => {
  it('feat-0213:happy a global on main that the working copy dropped is listed with a ready archive command', async () => {
    const d = repo({ ...CART, globals: { ...CART.globals, writes: [] } });
    const r = await doctor({ manifestsDir: d, runtimeVersion: '0.5.0', base: 'main' });
    expect(check(r, 'globals dropped since base')).toMatchObject({ ok: false, required: false });
    expect(check(r, 'globals dropped since base')!.detail).toContain('__CART_COUNT__ (write) is declared on main but not here');
    expect(check(r, 'globals dropped since base')!.detail).toContain('npx crosshairs permissions archive __CART_COUNT__ --mfe cart');
    expect(r.ok).toBe(true);
  });
  it('feat-0213:fallback outside a git work tree there is no line; a base that can’t be read gives an info note', async () => {
    const plain = await doctor({ manifestsDir: dir(), runtimeVersion: '0.5.0', base: 'main' });
    expect(check(plain, 'globals dropped since base')).toBeUndefined();
    const r = await doctor({ manifestsDir: repo(CART), runtimeVersion: '0.5.0', base: 'origin/release' });
    expect(check(r, 'globals dropped since base')).toMatchObject({ ok: true, info: true });
    expect(check(r, 'globals dropped since base')!.detail).toMatch(/couldn't read origin\/release/);
  });
  it('feat-0213:input a base that isn’t a ref name is a note, never passed to git as an option; a base manifest that isn’t JSON is a note', async () => {
    const d = repo(CART);
    for (const b of ['--output=/tmp/x', 'main:crosshairs.manifest.json']) expect(check(await doctor({ manifestsDir: d, runtimeVersion: '0.5.0', base: b }), 'globals dropped since base')!.detail).toContain('is not a branch or commit name');
    writeFileSync(join(d, 'crosshairs.manifest.json'), '{nope'); git(d, 'commit', '-qam', 'broken');
    writeFileSync(join(d, 'crosshairs.manifest.json'), JSON.stringify(CART));
    expect(check(await doctor({ manifestsDir: d, runtimeVersion: '0.5.0', base: 'main' }), 'globals dropped since base')!.detail).toContain('is not valid JSON');
  });
  it('feat-0213:order once archived the global isn’t listed again; a manifest new on this branch has nothing dropped; an invalid manifest skips the check', async () => {
    const d = repo({ ...CART, globals: { ...CART.globals, writes: [] } });
    await perm(d, 'archive', '__CART_COUNT__', { base: 'main' });
    expect(check(await doctor({ manifestsDir: d, runtimeVersion: '0.5.0', base: 'main' }), 'globals dropped since base')).toBeUndefined();
    const n = repo(CART); git(n, 'mv', 'crosshairs.manifest.json', 'old.json'); git(n, 'commit', '-qm', 'move'); writeFileSync(join(n, 'crosshairs.manifest.json'), JSON.stringify(CART));
    expect(check(await doctor({ manifestsDir: n, runtimeVersion: '0.5.0', base: 'main' }), 'globals dropped since base')).toBeUndefined();
    const bad = repo({ mfe: 'cart' });
    expect(check(await doctor({ manifestsDir: bad, runtimeVersion: '0.5.0', base: 'main' }), 'globals dropped since base')).toBeUndefined();
  });
  it('feat-0213:integration through the CLI with --base: doctor still exits 0 on a dropped global (a warning), with JSON that fits the CLI schema', async () => {
    const d = repo({ ...CART, globals: { ...CART.globals, reads: [] } });
    const r = await cli(['doctor', '--manifests', d, '--base', 'main', '--json', '--dir', join(d, '.none')]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(validateArtifact('cli', j).ok).toBe(true);
    expect(j.checks.find((c: any) => c.check === 'globals dropped since base').detail).toContain('__THEME__ (read)');
  });
});

describe('feat-0216 declared globals nothing touched', () => {
  it('feat-0216:happy manifest --check lists each declared global no session touched, with an archive command, and still passes', async () => {
    const r = manifestCheck(store([ev('read', '__THEME__')]), [CART as any], 'cart');
    expect(r.manifests[0].unusedGlobals).toEqual(['__CART_COUNT__', '__CART_TOTAL__']);
    expect(r.ok).toBe(true);
  });
  it('feat-0216:fallback a manifest with no globals, or sessions that touched every global, lists nothing', () => {
    expect(manifestCheck(store([]), [{ mfe: 'cart', ownerTeam: 't' } as any]).manifests[0].unusedGlobals).toEqual([]);
    expect(manifestCheck(store([ev('read', '__THEME__'), ev('write', '__CART_COUNT__'), ev('write', '__CART_TOTAL__')]), [CART as any]).manifests[0].unusedGlobals).toEqual([]);
  });
  it('feat-0216:input a declared pattern counts as used when any key it covers was touched; malformed entries are ignored', () => {
    const m = { mfe: 'cart', ownerTeam: 't', globals: { reads: ['__app_*', 7], requestedPermissions: [{ key: '__X__', access: 'bogus' }, null] } };
    expect(manifestCheck(store([ev('read', '__app_theme')]), [m as any]).manifests[0].unusedGlobals).toEqual([]);
  });
  it('feat-0216:order an archived global is no longer declared, so it leaves the list', async () => {
    const d = dir();
    await perm(d, 'archive', '__CART_TOTAL__');
    expect(manifestCheck(store([]), [read(d)]).manifests[0].unusedGlobals).toEqual(['__CART_COUNT__', '__THEME__']);
  });
  it('feat-0216:integration the MFE view drift and the manifest --check text carry the list', async () => {
    const s = store([ev('read', '__THEME__')]);
    expect(mfeView(s, [CART as any], 'cart').drift.unusedGlobals).toEqual(['__CART_COUNT__', '__CART_TOTAL__']);
    expect(fmtManifestCheck(manifestCheck(s, [CART as any], 'cart'))).toContain('not observed:     win::__CART_COUNT__ (declared global unused in these artifacts; if cart no longer needs it: npx crosshairs permissions archive __CART_COUNT__ --mfe cart)');
    expect(validateArtifact('cli', JSON.parse(JSON.stringify(manifestCheck(s, [CART as any], 'cart')))).ok).toBe(true);
  });
});

describe('feat-0308 --host-policy lists dormant host grants', () => {
  const policy = { grants: [
    { mfe: 'cart', resource: 'win::__CART_TOTAL__', access: 'write', state: 'approved', repoRef: SHA },
    { mfe: 'cart', resource: 'win::__GONE__', access: 'read', state: 'approved', repoRef: SHA },
    { mfe: 'cart', resource: 'win::__DENIED__', access: 'read', state: 'denied' },
    { mfe: 'other', resource: 'win::__GONE2__', access: 'read', state: 'approved', repoRef: SHA },
    { mfe: 'cart', resource: 'storage::local::x', access: 'read', state: 'approved', repoRef: SHA },
  ] };
  it('feat-0308:happy doctor --host-policy lists this MFE’s approved grants for globals its manifest doesn’t declare, as info', async () => {
    const r = await doctor({ manifestsDir: dir(), runtimeVersion: '0.5.0', hostPolicy: policy as any });
    expect(check(r, 'dormant host grants')).toMatchObject({ ok: true, info: true });
    expect(check(r, 'dormant host grants')!.detail).toContain(`__GONE__ (read, ${SHA})`);
    expect(check(r, 'dormant host grants')!.detail).not.toMatch(/__CART_TOTAL__|__DENIED__|__GONE2__|storage/);
  });
  it('feat-0308:fallback without --host-policy doctor checks the repo only', async () => {
    expect(check(await doctor({ manifestsDir: dir(), runtimeVersion: '0.5.0' }), 'dormant host grants')).toBeUndefined();
  });
  it('feat-0308:input a host policy file that isn’t JSON or isn’t an object exits 2; a missing file exits 1', async () => {
    const d = dir();
    writeFileSync(join(d, 'bad.json'), '{'); writeFileSync(join(d, 'arr.json'), '[]');
    expect((await cli(['doctor', '--manifests', d, '--host-policy', join(d, 'bad.json')])).code).toBe(2);
    expect((await cli(['doctor', '--manifests', d, '--host-policy', join(d, 'arr.json')])).code).toBe(2);
    expect((await cli(['doctor', '--manifests', d, '--host-policy', join(d, 'none.json')])).code).toBe(1);
    expect((await cli(['permissions', 'prune', '--mfe', 'cart', '--manifests', d, '--host-policy', join(d, 'bad.json')])).code).toBe(2);
  });
  it('feat-0308:order,integration the same file the host passes to boot({ hostPolicy }): an archived global shows as dormant and keeps its grant reference', async () => {
    const d = dir();
    await perm(d, 'archive', '__CART_TOTAL__');
    writeFileSync(join(d, 'host-policy.json'), JSON.stringify(policy));
    const r = await cli(['doctor', '--manifests', d, '--host-policy', join(d, 'host-policy.json'), '--json']);
    const j = JSON.parse(r.out);
    expect(validateArtifact('cli', j).ok).toBe(true);
    expect(j.checks.find((c: any) => c.check === 'dormant host grants').detail).toContain(`__CART_TOTAL__ (write, ${SHA})`);
    expect(read(d).globals.archived[0].grantRef).toBe(SHA);
  });
});

describe('6a audit fixes', () => {
  it('feat-0308:input a grant counts per access: a readwrite grant for a global the manifest only reads is dormant; a request with no reason is not declared', async () => {
    const m = { mfe: 'cart', ownerTeam: 't', globals: { reads: ['__X__'], requestedPermissions: [{ key: '__Y__', access: 'write', reason: '' }] } };
    const policy = { grants: [{ mfe: 'cart', resource: 'win::__X__', access: 'readwrite', state: 'approved', repoRef: SHA }, { mfe: 'cart', resource: 'win::__X__', access: 'read', state: 'approved', repoRef: SHA }, { mfe: 'cart', resource: 'win::__Y__', access: 'write', state: 'approved', repoRef: SHA }] };
    const r = await doctor({ manifestsDir: dir(m), runtimeVersion: '0.5.0', hostPolicy: policy as any });
    expect(check(r, 'dormant host grants')!.detail).toMatch(/^the host policy grants __X__ \(readwrite, [^)]+\), __Y__ \(write/);
  });
  it('feat-0216:input a global whose name the shell would read ($nuxt, a pattern) is quoted in the printed command; the host\u2019s own globals are never listed', () => {
    const s = store([]);
    const text = fmtManifestCheck(manifestCheck(s, [{ mfe: 'cart', ownerTeam: 't', globals: { reads: ['$nuxt', '__app_*'] } } as any], 'cart'));
    expect(text).toContain("permissions archive '$nuxt' --mfe cart");
    expect(text).toContain("permissions archive '__app_*' --mfe cart");
    expect(manifestCheck(s, [{ mfe: 'host', ownerTeam: 'p', role: 'host', globals: { writes: ['__CFG__'] } } as any]).manifests[0].unusedGlobals).toEqual([]);
  });
  it('feat-0215:input an archivedAt in the future fails doctor; a host retention that isn\u2019t a whole number of days gets an info line and the default', async () => {
    const r = await doctor({ manifestsDir: dir({ ...CART, globals: { ...CART.globals, archived: [{ key: 'F', access: 'read', from: 'reads', archivedAt: '2027-06-01', grantRef: null }] } }), runtimeVersion: '0.5.0', now: day('2026-12-25') });
    expect(check(r, 'archived globals valid')!.detail).toContain('2027-06-01, which is in the future');
    const h = await doctor({ manifestsDir: dir(), runtimeVersion: '0.5.0', hostPolicy: { archiveRetentionDays: '30' } as any });
    expect(check(h, 'host retention window')).toMatchObject({ ok: true, info: true });
  });
  it('feat-0214:order archived, restored and archived again: restore goes by the newest entry; archive stops at 100 entries', async () => {
    const d = dir({ ...CART, globals: { ...CART.globals, archived: [{ key: '__THEME__', access: 'read', from: 'reads', archivedAt: '2026-01-01', grantRef: null }] } });
    await perm(d, 'archive', '__THEME__');
    expect(read(d).globals.archived).toHaveLength(2);
    await perm(d, 'restore', '__THEME__');
    expect(read(d).globals.reads).toEqual(['__THEME__']);
    expect(read(d).globals).not.toHaveProperty('archived');
    const full = dir({ ...CART, globals: { ...CART.globals, archived: Array.from({ length: 100 }, (_, i) => ({ key: `k${i}`, access: 'read', from: 'reads', archivedAt: '2026-12-01', grantRef: null })) } });
    await expect(perm(full, 'archive', '__THEME__')).rejects.toThrow(/globals.archived is full \(100 entries\)/);
  });
  it('feat-0215:fallback manifest --write takes the host\u2019s retention window from --host-policy', async () => {
    const m = { ...CART, globals: { ...CART.globals, archived: [{ key: '__OLD__', access: 'write', from: 'writes', archivedAt: '2026-11-01', grantRef: null }] } };
    const d = dir(m);
    const late = await manifestWrite(store([ev('write', '__OLD__')]), await findManifestFiles(d), 'cart', d, { now: day('2026-12-25'), days: 30 });
    expect(late.restored).toEqual([]);
    expect(late.added.map((a) => a.resource)).toEqual(['win::__OLD__']);
  });
});

describe('6a re-audit fixes', () => {
  it('feat-0308:input a pattern grant still counts while the manifest declares a key it covers', async () => {
    const m = { mfe: 'cart', ownerTeam: 't', globals: { reads: ['analytics_page'] } };
    const policy = { grants: [{ mfe: 'cart', resource: 'win::analytics_*', access: 'read', state: 'approved', repoRef: SHA }, { mfe: 'cart', resource: 'win::analytics_*', access: 'write', state: 'approved', repoRef: SHA }] };
    const r = await doctor({ manifestsDir: dir(m), runtimeVersion: '0.5.0', hostPolicy: policy as any });
    expect(check(r, 'dormant host grants')!.detail).toMatch(/^the host policy grants analytics_\* \(write, [^)]+\), which/);
  });
  it('feat-0215:order manifest --write restores only the newest archived entry per list; an old host manifest with no role gets no archive hint', async () => {
    const d = dir({ ...CART, globals: { ...CART.globals, archived: [{ key: 'X', access: 'read', from: 'reads', archivedAt: '2026-12-01', grantRef: null }, { key: 'X', access: 'read', from: 'reads', archivedAt: '2026-12-20', grantRef: null }] } });
    const w = await manifestWrite(store([ev('read', 'X')]), await findManifestFiles(d), 'cart', d, { now: day('2026-12-25') });
    expect(w.restored).toEqual([{ resource: 'win::X', access: 'read', archivedAt: '2026-12-20' }]);
    expect(read(d).globals.reads).toEqual(['__THEME__', 'X']);
    expect(manifestCheck(store([]), [{ mfe: 'host', ownerTeam: 'p', globals: { writes: ['__CFG__'] } } as any]).manifests[0].unusedGlobals).toEqual([]);
  });
});
