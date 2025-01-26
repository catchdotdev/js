import { defineConfig } from '@playwright/test';

export default defineConfig({
  webServer: {
    command: 'npx http-server ./ -p 3030',
    reuseExistingServer: !process.env.CI,
  },
  use: {
    headless: true,
    baseURL: `http://localhost:3030`,
  },
});
