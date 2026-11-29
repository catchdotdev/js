import { defineConfig, devices } from '@playwright/test';

// What this package's app is built with: a test checks it.
process.env.EXPECTED_NEXT_MAJOR = '14';
process.env.EXPECTED_REACT_MAJOR = '18';

export default defineConfig({
  testDir: './tests/e2e',
  // One worker: the server-side test listens on a fixed local port.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'line',
  use: {
    baseURL: 'http://localhost:3001',
    trace: 'off',
  },
  // Build the test app and serve it before the tests start.
  webServer: {
    command: 'npm run build-test-app && npm run start-test-app',
    url: 'http://localhost:3001',
    reuseExistingServer: !process.env.CI,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 180000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
