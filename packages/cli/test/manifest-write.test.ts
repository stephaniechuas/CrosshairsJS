// feat-0211: manifest --check --write --mfe M (opt-in). feat-0212: the build rejects a request with no reason (reason: no justification).
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifestRequests, validateManifest } from '@crosshairsjs/runtime';
import { validateArtifact } from '../../dev-middleware/src/index.js';
import { manifestWrite, fmtManifestWrite, ManifestWriteError } from '../src/manifest-write.js';
import { findManifestFiles } from '../src/explain.js';
import { manifestCheck, rejectUnjustified } from '../src/fleet.js';
import { fmtManifestCheck } from '../src/format.js';
import { rejectUnjustified as buildReject, builtManifest, resolveIdentity } from '../../build-plugin/src/identity.js';
import { printIdentity } from '../../build-plugin/src/identity.js';
import { doctor } from '../src/onboarding.js';
import { main } from '../src/index.js';
import type { Store } from '../src/store.js';

const ev = (mfe: string, op: 'read' | 'write', resource: string) => ({ kind: resource.startsWith('win::') ? 'win' : 'storage', op, mfe, resource });
const store = (trail: unknown[], extra: { violations?: Record<string, unknown[]>; truncated?: boolean } = {}): Store => ({
  dir: '', latest: null, currentSessionOnly: false, problems: [], incidents: [],
  sessions: [{ file: 's.json', migratedFrom: null, snap: { trail, trailTruncated: !!extra.truncated, governanceViolationsByResource: extra.violations ?? {}, envelope: { sessionId: 's1', instance: { instanceId: 'i1' }, journeyId: 'j', seq: 1, startedAt: '2026-12-25T00:00:00Z' }, health: { latest: { degraded: false } } } }],
} as unknown as Store);
const CART = { mfe: 'cart', ownerTeam: 'team-cart', repository: 'acme/cart', approved: { read: ['storage::local::shared:*'], write: ['storage::local::cart:items'] } };
/** Writes manifests into a temp folder (one subfolder each) and returns the folder. */
const folder = (...ms: Array<Record<string, unknown> | string>) => {
  const d = mkdtempSync(join(tmpdir(), 'cx-mw-'));
  ms.forEach((m, i) => { mkdirSync(join(d, `m${i}`)); writeFileSync(join(d, `m${i}`, 'crosshairs.manifest.json'), typeof m === 'string' ? m : JSON.stringify(m, null, 2) + '\n'); });
  return d;
};
const write = async (d: string, s: Store, mfe = 'cart') => manifestWrite(s, await findManifestFiles(d), mfe, d);
const file = (d: string, i = 0) => readFileSync(join(d, `m${i}`, 'crosshairs.manifest.json'), 'utf8');
const trail = [ev('cart', 'write', 'storage::local::cart:total'), ev('cart', 'read', 'storage::local::promo'), ev('cart', 'read', 'win::__THEME__'), ev('cart', 'write', 'win::__CART_COUNT__'), ev('cart', 'read', 'win::__CART_COUNT__'), ev('cart', 'write', 'storage::local::cart:items')];

describe('feat-0211 manifest --check --write', () => {
  it('feat-0211:happy adds undeclared reads and writes, globals as requests, each with an empty reason, and prints the diff', async () => {
    const d = folder(CART);
    const r = await write(d, store(trail));
    expect(r.added).toEqual([
      { resource: 'storage::local::cart:total', entry: 'approved.write', access: 'write' },
      { resource: 'storage::local::promo', entry: 'approved.read', access: 'read' },
      { resource: 'win::__CART_COUNT__', entry: 'globals.requestedPermissions', access: 'readwrite' },
      { resource: 'win::__THEME__', entry: 'globals.requestedPermissions', access: 'read' },
    ]);
    const m = JSON.parse(file(d));
    expect(m.approved).toEqual({ read: ['storage::local::shared:*', 'storage::local::promo'], write: ['storage::local::cart:items', 'storage::local::cart:total'], reasons: { 'storage::local::cart:total': '', 'storage::local::promo': '' } });
    expect(m.globals.requestedPermissions).toEqual([{ key: '__CART_COUNT__', access: 'readwrite', reason: '' }, { key: '__THEME__', access: 'read', reason: '' }]);
    // A window global is a request for the host, never an approval.
    expect(m.approved.read.concat(m.approved.write).some((x: string) => x.startsWith('win::'))).toBe(false);
    expect(fmtManifestWrite(r)).toContain('+ approved.write: storage::local::cart:total, approved.reasons ""');
    expect(fmtManifestWrite(r)).toContain('+ globals.requestedPermissions: __CART_COUNT__ (readwrite), reason ""');
    expect(r).toMatchObject({ rejected: ['storage::local::cart:total', 'storage::local::promo', 'win::__CART_COUNT__', 'win::__THEME__'], ok: true });
    expect(fmtManifestWrite(r)).toContain('The build rejects each one, with the reason "no justification"');
  });

  it('feat-0211:fallback a truncated trail warns the evidence is partial; nothing undeclared leaves the file byte-identical', async () => {
    const d = folder(CART);
    const r = await write(d, store([ev('cart', 'read', 'storage::local::promo')], { truncated: true }));
    expect(r.truncatedSessions).toBe(1);
    expect(fmtManifestWrite(r)).toContain('Partial evidence: the trail dropped older events in 1 session(s)');
    const d2 = folder(CART); const before = file(d2);
    const r2 = await write(d2, store([ev('cart', 'write', 'storage::local::cart:items')]));
    expect(r2).toMatchObject({ added: [], skipped: [], rejected: [], ok: true });
    expect(fmtManifestWrite(r2)).toContain('No changes');
    expect(file(d2)).toBe(before);
  });

  it('feat-0211:input refuses without --mfe, with no manifest, two manifests, a host manifest or an invalid one; skips keys with a *', async () => {
    const io = { out: () => undefined, err: () => undefined };
    expect(await main(['manifest', '--check', '--write', '--dir', tmpdir()], io)).toBe(2);
    await expect(write(folder(CART), store(trail), 'nope')).rejects.toMatchObject({ code: 'notFound' });
    await expect(write(folder(CART, CART), store(trail))).rejects.toThrow(/2 manifests for cart/);
    await expect(write(folder({ ...CART, role: 'host' }), store(trail))).rejects.toThrow(ManifestWriteError);
    await expect(write(folder({ mfe: 'cart' }), store(trail))).rejects.toThrow(/not a valid manifest/);
    const d = folder(CART);
    const r = await write(d, store([ev('cart', 'write', 'storage::local::a*b')]));
    expect(r.skipped).toEqual([{ resource: 'storage::local::a*b', access: 'write', reason: expect.stringContaining('wildcard') }]);
    expect(JSON.parse(file(d)).approved.write).toEqual(['storage::local::cart:items']);
  });

  it('feat-0211:input feat-0204:happy a host manifest from init --host, or an older one with an empty watchGlobals and no role, is refused; so is one the runtime reads with errors', async () => {
    const hd = mkdtempSync(join(tmpdir(), 'cx-mw-host-'));
    expect(await main(['init', '--mfe', 'shell', '--team', 'team-shell', '--host', '--manifests', hd], { out: () => undefined, err: () => undefined })).toBe(0);
    expect(JSON.parse(readFileSync(join(hd, 'crosshairs.manifest.json'), 'utf8')).role).toBe('host');
    await expect(manifestWrite(store([ev('shell', 'write', 'storage::local::x')]), await findManifestFiles(hd), 'shell', hd)).rejects.toThrow(/host's manifest/);
    await expect(write(folder({ ...CART, watchGlobals: [] }), store(trail))).rejects.toThrow(/host's manifest/);
    expect((await write(folder({ ...CART, role: 'remote', watchGlobals: [] }), store(trail))).added.length).toBe(4);
    expect((await write(folder({ ...CART, watchGlobals: ['__CART_COUNT__'] }), store(trail))).added.length).toBe(4);
    await expect(write(folder({ ...CART, approved: { read: 'storage::local::x' } }), store(trail))).rejects.toThrow(/not a valid manifest \(cart: approved.read is not an array\)/);
  });

  it('feat-0211:order a second run gives no diff, keeps reasons the team wrote, and key order, indent and existing entries stay as they were', async () => {
    const tabbed = JSON.stringify({ ...CART, globals: { requestedPermissions: [{ key: '__OLD__', access: 'read', reason: 'legacy' }] } }, null, '\t');
    const d = folder(tabbed);
    await write(d, store(trail));
    const once = file(d);
    // A second run before the reasons are written adds nothing: the rejected entries are already there.
    expect((await write(d, store(trail))).added).toEqual([]);
    expect(file(d)).toBe(once);
    expect(Object.keys(JSON.parse(once))).toEqual(['mfe', 'ownerTeam', 'repository', 'approved', 'globals']);
    expect(once.startsWith('{\n\t"mfe"')).toBe(true);
    expect(JSON.parse(once).globals.requestedPermissions[0]).toEqual({ key: '__OLD__', access: 'read', reason: 'legacy' });
    const filled = once.replaceAll('""', '"shows the running total"');
    writeFileSync(join(d, 'm0', 'crosshairs.manifest.json'), filled);
    const r = await write(d, store(trail));
    expect(r).toMatchObject({ added: [], rejected: [], ok: true });
    expect(file(d)).toBe(filled);
  });

  it('feat-0211:order a read that becomes a write gets an empty reason again, and CRLF line endings are kept', async () => {
    const d = folder(JSON.stringify({ ...CART, approved: { ...CART.approved, read: ['storage::local::theme'], reasons: { 'storage::local::theme': 'shows the theme' } } }, null, 2).replace(/\n/g, '\r\n') + '\r\n');
    const r = await write(d, store([ev('cart', 'write', 'storage::local::theme')]));
    expect(r).toMatchObject({ added: [{ resource: 'storage::local::theme', entry: 'approved.write' }], rejected: ['storage::local::theme'], cleared: ['storage::local::theme'] });
    expect(fmtManifestWrite(r)).toContain('Reason emptied, because the key now covers a new access too');
    expect(validateArtifact('cli', r)).toEqual({ ok: true, errors: [] });
    expect(JSON.parse(file(d)).approved.reasons).toEqual({ 'storage::local::theme': '' });
    expect(file(d).split('\n').every((l, i, a) => i === a.length - 1 || l.endsWith('\r'))).toBe(true);
  });

  it('feat-0211:integration skips a write another MFE declares or that has a red or clobber finding (P3c), unless multiWriter allows it; output fits the CLI schema', async () => {
    const other = { mfe: 'shell', ownerTeam: 'team-shell', approved: { write: ['storage::local::shared:prefs'] } };
    const clobber = { 'storage::local::cart:items2': [{ fingerprint: 'fp-1', rule: 'cross-mfe-clobber', card: 'yellow', resource: 'storage::local::cart:items2', mfe: 'cart', seq: 1 }] };
    const s = store([ev('cart', 'write', 'storage::local::shared:prefs'), ev('cart', 'write', 'storage::local::cart:items2'), ev('cart', 'read', 'storage::local::cart:items2')], { violations: clobber });
    const d = folder(CART, other);
    const r = await write(d, s);
    expect(r.skipped.map((x) => [x.resource, x.access])).toEqual([['storage::local::cart:items2', 'read'], ['storage::local::cart:items2', 'write'], ['storage::local::shared:prefs', 'write']]);
    expect(r.skipped.find((x) => x.resource.endsWith('shared:prefs'))!.reason).toContain('shell declares this write');
    expect(r.skipped[1].reason).toContain('YELLOW cross-mfe-clobber');
    expect(r.added).toEqual([]);
    expect(validateArtifact('cli', r)).toEqual({ ok: true, errors: [] });
    const d2 = folder(CART, { ...other, multiWriter: ['storage::local::shared:*'] });
    expect((await write(d2, store([ev('cart', 'write', 'storage::local::shared:prefs')]))).added.map((a) => a.resource)).toEqual(['storage::local::shared:prefs']);
    // What --write adds is exactly what --check asked for: the check passes once the reasons are in.
    const m = JSON.parse(file(d2)); m.approved.reasons['storage::local::shared:prefs'] = 'currency picker';
    expect(manifestCheck(store([ev('cart', 'write', 'storage::local::shared:prefs')]), [m]).manifests[0]).toMatchObject({ undeclaredWrites: [], rejected: [], ok: true });
  });
});

describe('feat-0212 the build rejects a request with no reason', () => {
  const withEmpty = { ...CART, approved: { ...CART.approved, write: [...CART.approved.write, 'storage::local::cart:total'], reasons: { 'storage::local::cart:total': '' } }, globals: { requestedPermissions: [{ key: '__THEME__', access: 'read', reason: '' }, { key: '__OK__', access: 'read', reason: 'dark mode' }] } };
  const id = (m: Record<string, unknown>) => { const d = folder(m); return resolveIdentity({ root: join(d, 'm0') }); };

  it('feat-0212:happy the shipped manifest leaves out each request with no reason and the build says so; --check lists them as rejected; doctor never fails', async () => {
    const i = id(withEmpty);
    const shipped = builtManifest(i)!;
    expect(shipped.approved).toEqual({ read: ['storage::local::shared:*'], write: ['storage::local::cart:items'], reasons: {} });
    expect((shipped.globals as any).requestedPermissions).toEqual([{ key: '__OK__', access: 'read', reason: 'dark mode' }]);
    const lines: string[] = []; printIdentity(i, 'root-happy', (l) => lines.push(l));
    expect(lines).toContain('[crosshairs] rejected 2 request(s), reason: no justification: storage::local::cart:total, win::__THEME__. Write why in crosshairs.manifest.json to request them.');
    const s = store([ev('cart', 'write', 'storage::local::cart:total'), ev('cart', 'read', 'win::__THEME__')]);
    const c = manifestCheck(s, [withEmpty as any]).manifests[0];
    expect(c).toMatchObject({ undeclaredWrites: ['storage::local::cart:total'], undeclaredReads: ['win::__THEME__'], rejected: ['storage::local::cart:total', 'win::__THEME__'], ok: false });
    // The text shows a rejected entry once, as rejected, not as an entry to add.
    expect(fmtManifestCheck(manifestCheck(s, [withEmpty as any]))).not.toContain('undeclared write: storage::local::cart:total');
    const dr = await doctor({ manifestsDir: join(folder(withEmpty), 'm0'), runtimeVersion: '0.5.0' });
    expect(dr.ok).toBe(true);
    expect(dr.checks.find((x) => x.check === 'requests rejected')).toMatchObject({ ok: true, info: true, detail: expect.stringContaining('storage::local::cart:total, win::__THEME__, reason: no justification') });
  });

  it('feat-0212:fallback a hand-written manifest with no reason fields ships as before, with no rejected line', async () => {
    const i = id(CART);
    expect(builtManifest(i)).toEqual({ ...CART, buildId: i.buildId });
    const lines: string[] = []; printIdentity(i, 'root-fallback', (l) => lines.push(l));
    expect(lines.some((l) => l.includes('rejected'))).toBe(false);
    expect(rejectUnjustified(CART).rejected).toEqual([]);
    expect((await doctor({ manifestsDir: join(folder(CART), 'm0'), runtimeVersion: '0.5.0' })).checks.some((x) => x.check === 'requests rejected')).toBe(false);
  });

  it('feat-0212:input whitespace or a non-string counts as no reason; a reason for an entry no longer listed and malformed fields are ignored', () => {
    for (const f of [rejectUnjustified, buildReject]) {
      expect(f({ approved: { write: ['a', 'b'], reasons: { a: '   ', b: 3, gone: '' } } }).rejected).toEqual(['a', 'b']);
      expect(f({ globals: { requestedPermissions: [null, 'x', { key: '__A__', access: 'read', reason: null }, { access: 'read', reason: '' }] } }).rejected).toEqual(['win::__A__']);
      for (const junk of [null, 'x', [], { approved: { reasons: ['a'] } }, { approved: 'x', globals: { requestedPermissions: 'x' } }]) expect(() => f(junk as any)).not.toThrow();
    }
  });

  it('feat-0212:order --write, the build rejects the new requests, the team writes the reasons, then the build keeps them and --check passes', async () => {
    const d = folder(CART);
    const s = store(trail);
    expect((await write(d, s)).ok).toBe(true);
    expect(manifestCheck(s, [JSON.parse(file(d))]).manifests[0]).toMatchObject({ ok: false, rejected: expect.arrayContaining(['storage::local::cart:total']) });
    expect((builtManifest(resolveIdentity({ root: join(d, 'm0') }))!.approved as any).write).toEqual(['storage::local::cart:items']);
    writeFileSync(join(d, 'm0', 'crosshairs.manifest.json'), file(d).replaceAll('""', '"needed by the cart badge"'));
    expect(manifestCheck(s, [JSON.parse(file(d))]).manifests[0]).toMatchObject({ rejected: [], ok: true });
    expect((builtManifest(resolveIdentity({ root: join(d, 'm0') }))!.approved as any).write).toEqual(['storage::local::cart:items', 'storage::local::cart:total']);
  });

  it('feat-0212:integration the build plugin and the CLI reject the same requests; the runtime reads the shipped manifest as not requesting them; the schema accepts reasons', () => {
    const cases = [withEmpty, CART, { ...CART, approved: { read: ['x'], write: ['x'], reasons: { x: ' ' } } }, { ...CART, globals: { requestedPermissions: [{ key: '__A__', access: 'write', reason: '' }, { key: '__A__', access: 'read' }] } }];
    for (const m of cases) expect(buildReject(m)).toEqual(rejectUnjustified(m));
    const errs: string[] = [];
    const v = validateManifest(builtManifest(id(withEmpty))!, (e) => errs.push(e))!;
    expect(errs).toEqual([]);
    expect(manifestRequests(v, 'storage::local::cart:total', 'write')).toBe(false);
    expect(manifestRequests(v, 'win::__THEME__', 'read')).toBe(false);
    expect(manifestRequests(v, 'win::__OK__', 'read')).toBe(true);
    expect(validateArtifact('manifest', withEmpty)).toEqual({ ok: true, errors: [] });
    expect(validateArtifact('manifest', { ...CART, approved: { reasons: { a: 5 } } }).ok).toBe(false);
  });
});
