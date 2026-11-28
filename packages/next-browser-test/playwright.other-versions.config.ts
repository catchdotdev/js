import { defineConfig, devices } from '@playwright/test';

// For the packages that run this package's tests against another Next.js
// (next-browser-test-v15, next-browser-test-v16): each re-exports this from its
// own playwright.config.ts, so the paths below are relative to that package.
export default defineConfig({
  testDir: '../next-browser-test/tests/e2e',
  // One worker: the server-side test listens on a fixed local port.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'line',
  use: {
    baseURL: 'http://localhost:3001',
    trace: 'off',
  },
  // Copy the app, build it with this package's Next.js, and serve it.
  webServer: {
    command:
      'npm run prepare-app && npm run build-test-app && npm run start-test-app',
    url: 'http://localhost:3001',
    // Never a server that is already there: it could be another version's.
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 240000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
