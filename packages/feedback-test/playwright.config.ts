import { defineConfig } from '@playwright/test';

// Serve the whole `packages/` dir so test.html can load the built widget bundle at
// /feedback/dist/feedback.iife.js. e2e specs live in ./e2e so they never collide with
// the Jest unit specs in ./__tests__.
export default defineConfig({
  testDir: './e2e',
  webServer: {
    // On this machine's own address only: the default is every network
    // interface, which would serve this folder to the local network.
    command: 'npx http-server ../ -a 127.0.0.1 -p 3031 -c-1 --silent',
    url: 'http://localhost:3031/feedback-test/test.html',
    reuseExistingServer: !process.env.CI,
  },
  use: {
    headless: true,
    baseURL: 'http://localhost:3031',
    // Fallback for environments where the init-script stub is bypassed: auto-accept the
    // capture prompt and select a source. The e2e primarily stubs getDisplayMedia.
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--auto-select-desktop-capture-source=Entire screen',
      ],
    },
  },
});
