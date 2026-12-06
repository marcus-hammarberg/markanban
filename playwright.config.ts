import { defineConfig } from '@playwright/test';

// Each test starts its own server on its own board folder (e2e/fixture.ts); there is no shared webServer.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
});
