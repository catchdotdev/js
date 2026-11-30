/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The package as an app's Node finds it: through its "exports". Build it first (the
// repo's CI does).
const here = fileURLToPath(new URL('..', import.meta.url));

function resolve(how: 'require' | 'import', specifier: string) {
  const args =
    how === 'require'
      ? ['-e', `console.log(require.resolve(${JSON.stringify(specifier)}))`]
      : ['--input-type=module', '-e', `console.log(import.meta.resolve(${JSON.stringify(specifier)}))`];
  return spawnSync(process.execPath, args, {
    cwd: here,
    encoding: 'utf8',
    // Not this process's own options: Jest runs with flags of its own.
    env: { ...process.env, NODE_OPTIONS: '' },
    timeout: 30000,
  });
}

describe('the package', () => {
  it.each([
    ['require', '@catch.dev/feedback/package.json', /packages\/feedback\/package\.json$/],
    ['require', '@catch.dev/feedback/dist/feedback.iife.js', /packages\/feedback\/dist\/feedback\.iife\.js$/],
    ['import', '@catch.dev/feedback/package.json', /packages\/feedback\/package\.json$/],
    ['import', '@catch.dev/feedback/dist/feedback.iife.js', /packages\/feedback\/dist\/feedback\.iife\.js$/],
  ] as const)('lets an app %s %s', (how, specifier, file) => {
    // Both were refused (ERR_PACKAGE_PATH_NOT_EXPORTED): tools that read a package's
    // package.json, and apps that serve the script-tag build from their own site.
    const result = resolve(how, specifier);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toMatch(file);
  });

  it('names the script-tag build for CDNs, so the package address alone serves it', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../feedback/package.json', import.meta.url), 'utf8'),
    );
    expect(manifest.unpkg).toBe('dist/feedback.iife.js');
    expect(manifest.jsdelivr).toBe('dist/feedback.iife.js');
    expect(existsSync(new URL(`../../feedback/${manifest.unpkg}`, import.meta.url))).toBe(true);
  });
});
