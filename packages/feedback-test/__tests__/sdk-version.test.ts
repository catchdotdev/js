import { readFileSync } from 'node:fs';
import { SDK_VERSION } from '../../feedback/lib/sdk-info';

// `sdkVersion` is sent to the backend; keep it in lockstep with package.json so a
// version bump can't silently desync (mirrors the native SDKs' version-sync guard).
it('SDK_VERSION matches the package.json version', () => {
  const pkg = JSON.parse(
    readFileSync(new URL('../../feedback/package.json', import.meta.url), 'utf8'),
  );
  expect(SDK_VERSION).toBe(pkg.version);
});
