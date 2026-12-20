import { defineConfig, devices } from '@playwright/test';

/** Runs the same app built with ENABLE_CROSSHAIRS=false and proves nothing of Crosshairs reaches the page. */
export default defineConfig({
  testDir: './tests/off',
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4100', ...devices['Desktop Chrome'] },
  webServer: { command: 'node server.mjs', url: 'http://localhost:4100/', reuseExistingServer: false, env: { OUT_DIR: 'dist-off' } },
});
