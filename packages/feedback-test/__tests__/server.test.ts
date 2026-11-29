/** @jest-environment node */
import { spawnSync } from 'node:child_process';

// The package where there is no page. An app that renders on a server imports
// its client code there first, so the widget is loaded, and often started, in
// Node. Each case is a real Node process loading the package as it was built.
const program = (load: string): string =>
  `${load}\n` +
  `CatchDev.start('test-key', {\n` +
  // A path on the app's own site, as the README gives it: on a server there
  // is no page to judge it by, and nothing to warn about.
  `  endpoint: '/feedback-proxy',\n` +
  `  environment: 'production',\n` +
  `  user: { id: 'user-1' },\n` +
  `});\n` +
  `CatchDev.setMetadata({ plan: 'pro' });\n` +
  `CatchDev.isLauncherEnabled = false;\n` +
  `CatchDev.presentReporter();\n` +
  `setTimeout(() => console.log(typeof window + ' ' + CatchDev.isLauncherEnabled), 50);\n`;

describe('the widget, loaded on a server', () => {
  it.each([
    ['an ES module', ['--input-type=module', '-e', program(`import { CatchDev } from '@catch.dev/feedback';`)]],
    ['CommonJS', ['-e', program(`const { CatchDev } = require('@catch.dev/feedback');`)]],
  ])('loads and starts as %s without a window, and touches nothing', (_how, args) => {
    const result = spawnSync(process.execPath, args, {
      encoding: 'utf8',
      // Not this process's own options: Jest runs with flags of its own.
      env: { ...process.env, NODE_OPTIONS: '' },
      timeout: 30000,
    });

    // Nothing thrown, nothing printed: not even a warning about the endpoint.
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe('undefined false\n');
    expect(result.status).toBe(0);
  });
});
