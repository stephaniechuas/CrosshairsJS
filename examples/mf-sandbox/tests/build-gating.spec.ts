import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = dirname(fileURLToPath(import.meta.url));
import { execFileSync } from 'node:child_process';

/**
 * Build gating: the same sources built with ENABLE_CROSSHAIRS=false must contain no Crosshairs code at all —
 * no runtime, no fnMeta stamping, no adapters, no manifest fetching, no container wrapping, no frame bridge,
 * no dev sink and no react-dom/profiling. The enabled build is the positive control for every marker.
 */
const root = join(__dirname, '..');
const apps = ['host', 'remote-react', 'remote-wishlist', 'remote-angular'];

function jsFiles(dist: string, app: string): string[] {
  const dir = join(root, dist, app);
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.js')).map((f) => join(dir, f));
}
function bundleText(dist: string, app: string): string {
  return jsFiles(dist, app).map((f) => readFileSync(f, 'utf8')).join('\n');
}
function bundleBytes(dist: string): number {
  return apps.reduce((n, a) => n + jsFiles(dist, a).reduce((m, f) => m + statSync(f).size, 0), 0);
}

const MARKERS: Array<[string, string, string[]]> = [
  // [description, marker, apps where the enabled build must contain it]
  ['collector store window.__CROSSHAIRS__', '__CROSSHAIRS__', ['host', 'remote-react', 'remote-wishlist', 'remote-angular']],
  ['idempotency guard Symbol.for("crosshairs.installed")', 'crosshairs.installed', ['host']],
  ['build-plugin fnMeta stamping', 'crosshairs.fnMeta', ['host', 'remote-react', 'remote-wishlist', 'remote-angular']],
  ['build-plugin wrappers', '__CROSSHAIRS_WRAP__', ['host', 'remote-react', 'remote-wishlist', 'remote-angular']],
  ['provenance stamps (ownerTeam)', 'team-cart', ['remote-react']],
  ['manifest normalizer / fetching', 'federation-stats', ['host']],
  ['container handshake hooks', 'crosshairs.hook', ['host']],
  ['Module Federation 2 runtime plugin', 'crosshairs-federation', ['host']],
  ['crosshairs:v1 frame bridge', 'crosshairs:v1', ['host']],
  ['dev sink endpoint', '/__crosshairs', ['host']],
  ['stamp format 1 per-module registration', '__CROSSHAIRS_STAMPS__', ['host', 'remote-react', 'remote-wishlist', 'remote-angular']],
  ['kill-switch flag poll', 'crosshairs-flag.json', ['host']],
  ['React adapter (MfeProfilerBoundary epochs)', 'react.componentDidCatch', ['host', 'remote-react', 'remote-wishlist']],
  ['Angular adapter ErrorHandler', 'angular.ErrorHandler', ['remote-angular']],
  ['style attribution attribute', 'data-crosshairs-mfe', ['remote-react', 'remote-wishlist', 'remote-angular']],
  ['react-dom/profiling alias', 'injectProfilingHooks', ['host', 'remote-react', 'remote-wishlist']],
];

test.beforeAll(() => {
  for (const [dist, flag] of [['dist-on', 'true'], ['dist-off', 'false']] as const) {
    if (!existsSync(join(root, dist, 'host', 'index.html'))) {
      execFileSync('node', ['build.mjs'], { cwd: root, stdio: 'inherit', env: { ...process.env, ENABLE_CROSSHAIRS: flag, CROSSHAIRS_ENV: 'sit', OUT_DIR: dist } });
    }
  }
});

test.describe('ENABLE_CROSSHAIRS=false strips instrumentation', () => {
  for (const [what, marker, enabledIn] of MARKERS) {
    test(`feat-0006:happy ${what}: present when enabled, absent when disabled`, () => {
      for (const app of enabledIn) expect(bundleText('dist-on', app), `${app} (enabled) should contain ${marker}`).toContain(marker);
      for (const app of apps) expect(bundleText('dist-off', app), `${app} (disabled) must not contain ${marker}`).not.toContain(marker);
    });
  }

  test('feat-0006:happy no crosshairs.manifest.json emitted, and smaller bundles when disabled', () => {
    for (const app of apps.slice(1)) expect(existsSync(join(root, 'dist-on', app, 'crosshairs.manifest.json'))).toBe(true);
    for (const app of apps) expect(existsSync(join(root, 'dist-off', app, 'crosshairs.manifest.json'))).toBe(false);
    expect(bundleBytes('dist-off')).toBeLessThan(bundleBytes('dist-on'));
  });

  test('feat-0006:fallback a remote that opted out of the build plugin carries no instrumentation even in the enabled build', () => {
    for (const marker of ['crosshairs.fnMeta', '__CROSSHAIRS_WRAP__', '__CROSSHAIRS_STAMPS__']) expect(bundleText('dist-on', 'remote-legacy')).not.toContain(marker);
    expect(existsSync(join(root, 'dist-on', 'remote-legacy', 'crosshairs.manifest.json'))).toBe(false);
  });

  test('feat-0006:integration NODE_ENV is not the gate: both builds are Rsbuild production (minified) builds', () => {
    for (const dist of ['dist-on', 'dist-off']) for (const app of apps) {
      const biggest = jsFiles(dist, app).map((f) => readFileSync(f, 'utf8')).sort((a, b) => b.length - a.length)[0];
      expect(biggest.length / biggest.split('\n').length, `${dist}/${app} average line length`).toBeGreaterThan(300); // minified
    }
  });
});

test.describe('zero-config: the build plugin ships and registers each remote manifest', () => {
  const builds: Record<string, string> = { 'remote-react': 'rr-2026.12.20', 'remote-wishlist': 'wl-2026.12.20', 'remote-angular': 'ra-2026.12.20' };

  test('feat-0206:happy feat-0206:integration each remote ships crosshairs.manifest.json with its build id next to remoteEntry.js; the source file has none', () => {
    for (const [app, buildId] of Object.entries(builds)) {
      const shipped = JSON.parse(readFileSync(join(root, 'dist-on', app, 'crosshairs.manifest.json'), 'utf8'));
      const source = JSON.parse(readFileSync(join(root, app, 'crosshairs.manifest.json'), 'utf8'));
      expect(shipped).toEqual({ ...Object.fromEntries(Object.entries(source).filter(([k]) => k !== '$schema')), buildId });
      expect(source.buildId).toBeUndefined();
      expect(existsSync(join(root, 'dist-on', app, 'remoteEntry.js'))).toBe(true);
    }
    expect(existsSync(join(root, 'dist-on', 'host', 'crosshairs.manifest.json'))).toBe(false);
  });

  test('feat-0022:integration each remote bundle registers its own manifest; the host bundle and every disabled bundle carry no registration', () => {
    // The virtual module's own code: the entry it hands to the collector, keyed by the host symbol.
    const marker = /\["registerManifest",[a-z]\]|"registerManifest",\{/;
    for (const app of Object.keys(builds)) expect(bundleText('dist-on', app), app).toMatch(marker);
    expect(bundleText('dist-on', 'host')).not.toMatch(marker);
    for (const app of apps) expect(bundleText('dist-off', app)).not.toMatch(marker);
  });
});
