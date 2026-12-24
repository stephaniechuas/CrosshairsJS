import { describe, it, expect } from 'vitest';
import { classifyManifest, normalizeRemote, fetchAndNormalize } from '../src/normalizer.js';
import { sha1_8 } from '../src/sha1.js';

const stats = { id: 'remote_react', name: 'remote_react', metaData: { name: 'remote_react', buildInfo: { buildVersion: 'rr-2026.12.20' } }, exposes: [{ path: './mount', name: 'mount', assets: { js: { sync: ['mount.js'] } } }], shared: [{ name: 'react', version: '18.3.1', singleton: true, requiredVersion: '^18.3.1' }], remotes: [] };
const fedJson = { name: 'remote_angular', exposes: [{ key: './mount', outFileName: 'mount.js' }], shared: [{ packageName: '@angular/core', version: '18.2.14', singleton: true, strictVersion: true }] };
const assets = { files: { 'main.js': '/main.abc.js' }, entrypoints: ['static/js/main.js', 'static/css/main.css'] };

describe('shape-based manifest normalizer', () => {
  it('feat-0010:happy classifies by JSON shape regardless of filename', () => {
    expect(classifyManifest(stats).kind).toBe('federation-stats');
    expect(classifyManifest(fedJson).kind).toBe('federation-json');
    expect(classifyManifest(assets).kind).toBe('asset-manifest');
    expect(classifyManifest({ hello: 1 }).kind).toBe('none');
    for (const name of ['custom-stats.json', 'remote-meta.json', 'assets.json', 'mf-manifest.json']) {
      const d = normalizeRemote({ entryUrl: 'http://x/remoteEntry.js', manifestUrl: `http://x/${name}`, manifestJson: stats });
      expect(d.manifestKind).toBe('federation-stats');
    }
  });
  it('feat-0010:input flags ambiguity and applies precedence', () => {
    const both = { ...stats, files: {}, entrypoints: ['a.js'] };
    const d = normalizeRemote({ entryUrl: 'http://x/remoteEntry.js', manifestJson: both });
    expect(d.manifestAmbiguous).toBe(true);
    expect(d.manifestKind).toBe('federation-stats');
    expect(d.diagnostics?.join(' ')).toMatch(/federation-stats, asset-manifest/);
  });
  it('feat-0010:order buildId precedence: fnMeta > federation-stats > asset hash > crosshairs manifest > entryUrl suffix', () => {
    const cm = { mfe: 'remote_react', ownerTeam: 'team-cart', buildId: 'cm-1' };
    expect(normalizeRemote({ entryUrl: 'e', manifestJson: stats, fnMetaBuildId: 'fn-9', crosshairsManifest: cm })).toMatchObject({ buildId: 'fn-9', buildIdSource: 'fn-meta' });
    expect(normalizeRemote({ entryUrl: 'e', manifestJson: stats, crosshairsManifest: cm })).toMatchObject({ buildId: 'rr-2026.12.20', buildIdSource: 'federation-stats' });
    expect(normalizeRemote({ entryUrl: 'e', manifestJson: assets })).toMatchObject({ buildId: sha1_8('static/css/main.css\nstatic/js/main.js'), buildIdSource: 'asset-manifest' });
    expect(normalizeRemote({ entryUrl: 'e', manifestJson: fedJson, crosshairsManifest: cm })).toMatchObject({ buildId: 'cm-1', buildIdSource: 'crosshairs-manifest' });
    expect(normalizeRemote({ entryUrl: 'http://x/remoteEntry.js?v=abc123' })).toMatchObject({ buildId: 'abc123', buildIdSource: 'entry-url-low-confidence' });
  });
  it('feat-0010:happy policy (ownerTeam) only from crosshairs.manifest.json; exposes/shared auto-seeded', () => {
    const d = normalizeRemote({ entryUrl: 'e', manifestJson: { ...fedJson, ownerTeam: 'evil' }, crosshairsManifest: { mfe: 'remote_angular', ownerTeam: 'team-checkout' } });
    expect(d.ownerTeam).toBe('team-checkout');
    expect(d.exposes).toEqual([{ key: './mount', file: 'mount.js' }]);
    expect(d.shared[0]).toMatchObject({ packageName: '@angular/core', strictVersion: true });
  });
  it('feat-0010:fallback 404, invalid JSON and network failure resolve to none with entryUrl preserved', async () => {
    const mk = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    const a = await fetchAndNormalize({ entryUrl: 'http://x/remoteEntry.js', manifestPath: 'mf.json' }, mk(404, 'nope'));
    expect(a).toMatchObject({ manifestKind: 'none', entryUrl: 'http://x/remoteEntry.js', manifestUrl: 'http://x/mf.json' });
    const b = await fetchAndNormalize({ entryUrl: 'http://x/remoteEntry.js', manifestPath: 'mf.json' }, mk(200, '{not json'));
    expect(b.manifestKind).toBe('none');
    const c = await fetchAndNormalize({ entryUrl: 'http://x/remoteEntry.js', manifestPath: 'mf.json' }, (async () => { throw new Error('offline'); }) as unknown as typeof fetch);
    expect(c.manifestKind).toBe('none');
  });
});

describe('Module Federation 2 mf-manifest.json', () => {
  it('feat-0010:integration classifies as federation-stats and ignores an UNKNOWN buildVersion', () => {
    const mf2 = { id: 'remote_wishlist', name: 'remote_wishlist', metaData: { name: 'remote_wishlist', buildInfo: { buildVersion: 'UNKNOWN' }, remoteEntry: { name: 'remoteEntry.js', type: 'global' } }, shared: [{ id: 'remote_wishlist:react', name: 'react', version: '18.3.1', singleton: true, requiredVersion: '18.3.1', assets: {} }], remotes: [], exposes: [{ id: 'remote_wishlist:mount', name: 'mount', path: './mount', assets: { js: { sync: ['static/js/async/__federation_expose_mount.js'], async: [] } } }] };
    const d = normalizeRemote({ entryUrl: 'http://localhost:4105/mf-manifest.json', manifestUrl: 'http://localhost:4105/mf-manifest.json', manifestJson: mf2, crosshairsManifest: { mfe: 'remote-wishlist', ownerTeam: 'team-wishlist' }, remoteKey: 'remote-wishlist' });
    expect(d).toMatchObject({ mfe: 'remote-wishlist', manifestKind: 'federation-stats', ownerTeam: 'team-wishlist', exposes: [{ key: './mount', file: 'static/js/async/__federation_expose_mount.js' }] });
    expect(d.buildIdSource).not.toBe('federation-stats');
    expect(d.diagnostics?.join(' ')).toMatch(/remote_wishlist vs declared remote-wishlist/);
  });
});
