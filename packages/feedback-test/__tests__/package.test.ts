/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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

  it('is kept by a bundler when an app imports the script-tag build for what it does', async () => {
    // What an app writes to put the widget on its pages from its own bundle. With
    // "sideEffects": false the bundler dropped the import without a word: a 54-byte
    // bundle with no widget in it.
    const esbuild = createRequire(import.meta.url)('esbuild') as typeof import('esbuild');
    const result = await esbuild.build({
      stdin: {
        contents: "import '@catch.dev/feedback/dist/feedback.iife.js';",
        resolveDir: here,
        sourcefile: 'app.js',
      },
      bundle: true,
      write: false,
      logLevel: 'silent',
    });
    expect(result.warnings).toEqual([]);
    const bundle = result.outputFiles[0].text;
    expect(bundle).toContain('catchdev.launcher');
    expect(bundle.length).toBeGreaterThan(10_000);

    // The package's own entry is still free of side effects: imported for nothing, it
    // leaves nothing behind.
    const unused = await esbuild.build({
      stdin: { contents: "import '@catch.dev/feedback';", resolveDir: here, sourcefile: 'app.js' },
      bundle: true,
      write: false,
      logLevel: 'silent',
    });
    expect(unused.outputFiles[0].text).not.toContain('catchdev.launcher');
  });
});
