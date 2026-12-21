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
    });
  }
  const { mountApp } = await import('./App');
  mountApp(document.getElementById('root')!);
}

start().catch((e) => { console.error("[host] bootstrap failed", e); });
