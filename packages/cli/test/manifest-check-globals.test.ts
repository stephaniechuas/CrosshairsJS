// fix-0201: manifest --check counts globals.* and requestedPermissions as requested, the way the runtime does.
import { describe, it, expect } from 'vitest';
import { manifestRequests, validateManifest, type CrosshairsManifest } from '@crosshairsjs/runtime';
import { validateArtifact } from '../../dev-middleware/src/index.js';
import { manifestCheck } from '../src/fleet.js';
import type { Store } from '../src/store.js';

const ev = (mfe: string, op: 'read' | 'write' | 'define', resource: string, kind = 'win') => ({ kind, op, mfe, resource });
const store = (trail: unknown[]): Store => ({
  sessions: [{ file: 's.json', migratedFrom: null, snap: { trail, envelope: { sessionId: 's1', instance: { instanceId: 'i1' }, journeyId: 'j', seq: 1 }, health: { latest: { degraded: false } } } }],
  incidents: [], currentSessionOnly: false, problems: [],
} as unknown as Store);
const cart = (extra: Partial<CrosshairsManifest> = {}): CrosshairsManifest => ({ mfe: 'cart', ownerTeam: 'team-cart', ...extra });
const one = (s: Store, m: CrosshairsManifest) => manifestCheck(s, [m]).manifests[0];

describe('fix-0201 manifest --check and window globals', () => {
  it('fix-0201:happy feat-0204:happy globals.reads, globals.writes and requestedPermissions count as requested', () => {
    const s = store([ev('cart', 'read', 'win::__A__'), ev('cart', 'write', 'win::__B__'), ev('cart', 'read', 'win::__B__'), ev('cart', 'write', 'win::__TOTAL__')]);
    const r = one(s, cart({ globals: { reads: ['__A__'], writes: ['__B__'], requestedPermissions: [{ key: '__TOTAL__', access: 'write' }] } }));
    expect(r).toMatchObject({ undeclaredReads: [], undeclaredWrites: [], ok: true });
  });

  it('fix-0201:fallback with no globals block a window global is still undeclared, and approved.* still covers it', () => {
    const s = store([ev('cart', 'write', 'win::__B__')]);
    expect(one(s, cart())).toMatchObject({ undeclaredWrites: ['win::__B__'], ok: false });
    expect(one(s, cart({ approved: { write: ['win::__B__'] } }))).toMatchObject({ undeclaredWrites: [], ok: true });
  });

  it('fix-0201:input feat-0204:input a read permission does not cover a write, globs match, and malformed entries are ignored without throwing', () => {
    const s = store([ev('cart', 'write', 'win::__TOTAL__'), ev('cart', 'read', 'win::__CART_X__')]);
    expect(one(s, cart({ globals: { requestedPermissions: [{ key: '__TOTAL__', access: 'read' }] } })).undeclaredWrites).toEqual(['win::__TOTAL__']);
    expect(one(s, cart({ globals: { reads: ['__CART_*'] } })).undeclaredReads).toEqual([]);
    const junk = cart({ globals: { reads: 'oops', writes: [null, 3], requestedPermissions: [null, { access: 'write' }, { key: 5, access: 'write' }] } } as any);
    expect(() => one(s, junk)).not.toThrow();
    expect(one(s, junk)).toMatchObject({ undeclaredReads: ['win::__CART_X__'], undeclaredWrites: ['win::__TOTAL__'] });
    // globals.* only speaks for window globals: it never covers storage.
    expect(one(store([ev('cart', 'write', 'storage::local::__B__', 'storage')]), cart({ globals: { writes: ['*'] } })).undeclaredWrites).toEqual(['storage::local::__B__']);
  });

  it('fix-0201:order feat-0204:order a global defined at load is skipped, a write also covers its later reads, and other MFEs do not leak in', () => {
    const s = store([ev('cart', 'define', 'win::__A__'), ev('cart', 'read', 'win::__B__'), ev('cart', 'write', 'win::__B__'), ev('shell', 'write', 'win::__Z__')]);
    const r = one(s, cart({ globals: { writes: ['__B__'] } }));
    expect(r).toMatchObject({ observed: { reads: 1, writes: 1 }, undeclaredReads: [], undeclaredWrites: [], ok: true });
  });

  it('fix-0201:integration the check reads a manifest exactly as the runtime does, and its JSON stays schema-valid', () => {
    const m = cart({ approved: { read: ['storage::local::cart:*'] }, globals: { reads: ['__A__'], writes: ['__B*'], requestedPermissions: [{ key: '__P__', access: 'readwrite' }, { key: '__R__', access: 'read' }] } });
    const resources = ['win::__A__', 'win::__B1__', 'win::__P__', 'win::__R__', 'win::__N__', 'storage::local::cart:x', 'storage::local::other'];
    const trail = resources.flatMap((x) => [ev('cart', 'read', x, x.startsWith('win') ? 'win' : 'storage'), ev('cart', 'write', x, x.startsWith('win') ? 'win' : 'storage')]);
    const r = manifestCheck(store(trail), [m]);
    expect(validateArtifact('cli', r)).toEqual({ ok: true, errors: [] });
    expect(r.manifests[0].undeclaredReads).toEqual(resources.filter((x) => !manifestRequests(m, x, 'read')).sort());
    expect(r.manifests[0].undeclaredWrites).toEqual(resources.filter((x) => !manifestRequests(m, x, 'write')).sort());
    expect(r.manifests[0].undeclaredWrites).toEqual(['storage::local::cart:x', 'storage::local::other', 'win::__A__', 'win::__N__', 'win::__R__']);
  });
});

describe('fix-0201 audit follow-ups', () => {
  it('fix-0201:input fix-0201:integration entries the runtime drops (bad access, invalid key, over-long pattern) do not pass the check either', () => {
    const raw = cart({ approved: { read: ['storage::local::' + 'x'.repeat(400)] }, globals: { reads: ['__A-B__'], requestedPermissions: [{ key: '__X__', access: 'bogus' as any }] } });
    const resources = ['win::__A-B__', 'win::__X__', 'storage::local::' + 'x'.repeat(400)];
    const s = store(resources.map((x) => ev('cart', 'read', x, x.startsWith('win') ? 'win' : 'storage')));
    const r = one(s, raw);
    expect(r.undeclaredReads).toEqual([...resources].sort());
    const v = validateManifest(raw, () => undefined)!;
    expect(r.undeclaredReads).toEqual(resources.filter((x) => !manifestRequests(v, x, 'read')).sort());
  });
});
