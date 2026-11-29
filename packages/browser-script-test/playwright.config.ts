import { defineConfig } from '@playwright/test';

// The pages load the script as it was built, from the package next door, so
// the server's root is the folder that holds both.
export default defineConfig({
  testDir: './__tests__',
  reporter: 'line',
  webServer: {
    // On this machine's own address only: the default is every network
    // interface, which would serve this folder to the local network.
    command: 'npx http-server ../ -a 127.0.0.1 -p 3030 -c-1 --silent',
    url: 'http://127.0.0.1:3030/browser-script/dist/browser-script.js',
    reuseExistingServer: !process.env.CI,
  },
  use: {
    headless: true,
    baseURL: 'http://127.0.0.1:3030/browser-script-test/',
  },
});
