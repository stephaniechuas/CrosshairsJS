import hostManifest from '../crosshairs.manifest.json';

/**
 * Host shell bootstrap. Crosshairs boots here (pre-mount): before App is imported, before any remoteEntry.js
 * is fetched and before the Angular remote brings in Zone.js. With ENABLE_CROSSHAIRS=false the whole branch,
 * including the dynamic import of @crosshairsjs/runtime, is dead code and is removed from the bundle.
 */
async function start() {
  if (__CROSSHAIRS_ENABLED__) {
    const { boot } = await import(/* webpackChunkName: "crosshairs" */ '@crosshairsjs/runtime');
    const remoteManifests = await Promise.all(
      // remote-legacy ships no manifest: its fetch 404s and it is reported as 'manifest missing'.
      [__SANDBOX_URLS__.remoteReact, __SANDBOX_URLS__.remoteAngular, __SANDBOX_URLS__.remoteWishlist, __SANDBOX_URLS__.remoteLegacy].map((u) =>
        fetch(`${u}/crosshairs.manifest.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null)),
    );
    boot({
      env: __CROSSHAIRS_ENV__ === 'dev' ? 'dev' : 'sit',
      manifests: [hostManifest, ...remoteManifests.filter(Boolean)],
      sinkUrl: '/__crosshairs',
      bridgeOrigins: [__SANDBOX_URLS__.frame],
      // Remote kill switch: polled once after boot; { disabled: true } restores every hook without a redeploy.
      killSwitch: { url: '/crosshairs-flag.json' },
      // Stage 1 host policy: a remote's manifest only requests window globals; the host approves them here,
      // each grant pinned to the reviewed commit. Anything else a remote writes to window stays a finding.
      hostPolicy: {
        policyVersion: 'sandbox-2026.12.21',
        grants: [
          { mfe: 'remote-react', resource: 'win::__SHARED_THEME__', access: 'read', state: 'approved', repoRef: 'stephaniechuas/crosshairsjs@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0' },
          { mfe: 'remote-angular', resource: 'win::__SHARED_THEME__', access: 'read', state: 'approved', repoRef: 'stephaniechuas/crosshairsjs@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0' },
          { mfe: 'remote-react', resource: 'win::__CART_COUNT__', access: 'write', state: 'approved', repoRef: 'stephaniechuas/crosshairsjs@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0' },
          { mfe: 'remote-angular', resource: 'win::__CART_COUNT__', access: 'read', state: 'approved', repoRef: 'stephaniechuas/crosshairsjs@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0' },
          { mfe: 'remote-wishlist', resource: 'win::__WISHLIST_COUNT__', access: 'write', state: 'approved', repoRef: 'stephaniechuas/crosshairsjs@627b0e6c7d84c2aefa86cafbad2caf4fdd780ba0' },
        ],
      },
    });
  }
  const { mountApp } = await import('./App');
  mountApp(document.getElementById('root')!);
}

start().catch((e) => { console.error("[host] bootstrap failed", e); });
