import { buildApp } from './rsbuild.factory.mjs';

const outDir = process.env.OUT_DIR ?? 'dist';
const apps = [
  { app: 'host', mfe: 'host', ownerTeam: 'team-platform', buildId: 'host-2026.12.20', urlKey: 'host', kind: 'host', federationName: 'host' },
  { app: 'remote-react', mfe: 'remote-react', ownerTeam: 'team-cart', buildId: 'rr-2026.12.20', urlKey: 'remoteReact', kind: 'mf1', federationName: 'remote_react', exposes: { './mount': './src/mount.tsx' } },
  { app: 'remote-wishlist', mfe: 'remote-wishlist', ownerTeam: 'team-wishlist', buildId: 'wl-2026.12.20', urlKey: 'remoteWishlist', kind: 'mf2', federationName: 'remote_wishlist', exposes: { './mount': './src/mount.tsx' } },
  // Angular example remote (MF1). Its remoteEntry.json build manifest uses the federation-json shape.
  { app: 'remote-angular', mfe: 'remote-angular', ownerTeam: 'team-checkout', buildId: 'ra-2026.12.20', urlKey: 'remoteAngular', kind: 'mf1', react: false, federationName: 'remote_angular', exposes: { './mount': './src/mount.ts' },
    extraJson: [['remoteEntry.json', JSON.stringify({ name: 'remote-angular', exposes: [{ key: './mount', outFileName: 'remoteEntry.js' }], shared: [{ packageName: '@angular/core', version: '18.2.14', singleton: false, strictVersion: false }] }, null, 2)]] },
  // A third-party remote that skipped the build-plugin mandate: never instrumented, no crosshairs.manifest.json.
  { app: 'remote-legacy', mfe: 'remote-legacy', ownerTeam: 'team-vendor', buildId: 'lg-2026.12.21', urlKey: 'remoteLegacy', kind: 'mf1', react: false, federationName: 'remote_legacy', exposes: { './mount': './src/mount.ts' }, crosshairs: false },
];

for (const a of apps) {
  await buildApp({ ...a, outDir });
}
console.log(`built ${apps.length} apps with Rsbuild into ${outDir} (ENABLE_CROSSHAIRS=${process.env.ENABLE_CROSSHAIRS})`);
