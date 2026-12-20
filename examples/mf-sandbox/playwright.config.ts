import { defineConfig, devices } from '@playwright/test';

/**
 * SIT suite: production-minified bundles built with ENABLE_CROSSHAIRS=true, CROSSHAIRS_ENV=sit.
 * Crosshairs is opt-in in SIT; the fixture activates it through window.__CROSSHAIRS_PLAYWRIGHT__.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1, // one sandbox server on fixed ports (remote URLs are baked into the builds)
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }]],
  use: { baseURL: 'http://localhost:4100', trace: 'retain-on-failure' },
  projects: [
    { name: 'gating', testMatch: /build-gating\.spec\.ts/ },
    { name: 'sit', testMatch: /sit\/.*\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
    { name: 'tools', testMatch: /tools\/.*\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'node server.mjs',
    url: 'http://localhost:4100/',
    reuseExistingServer: !process.env.CI,
    env: { OUT_DIR: 'dist-sit', CROSSHAIRS_DIR: '.crosshairs' },
  },
});
