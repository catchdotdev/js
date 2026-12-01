import { defineConfig } from '@playwright/test';

// The port the pages are served on: 3031, or FEEDBACK_E2E_PORT. A second run on the
// same machine takes a port of its own (FEEDBACK_E2E_PORT=3431): outside CI a server
// already on the port is reused as it is, and it may be serving another checkout.
const PORT = Number(process.env.FEEDBACK_E2E_PORT || 3031);
const ORIGIN = `http://localhost:${PORT}`;

// Serve the whole `packages/` dir so test.html can load the built widget bundle at
// /feedback/dist/feedback.iife.js. e2e specs live in ./e2e so they never collide with
// the Jest unit specs in ./__tests__.
export default defineConfig({
  testDir: './e2e',
  webServer: {
    // On this machine's own address only: the default is every network
    // interface, which would serve this folder to the local network.
    command: `npx http-server ../ -a 127.0.0.1 -p ${PORT} -c-1 --silent`,
    url: `${ORIGIN}/feedback-test/test.html`,
    reuseExistingServer: !process.env.CI,
  },
  use: {
    headless: true,
    baseURL: ORIGIN,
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
