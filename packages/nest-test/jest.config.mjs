import path from 'node:path';
import { fileURLToPath } from 'node:url';
import base from '../../jest.config.mjs';
import { pinned } from '../../jest.pinned.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The tests in `src/` of the package in `packageDir`, against the NestJS that
 * package depends on. nest-test runs them against NestJS 10. nest-test-v11 and
 * nest-test-v12 copy the same files (scripts/copy-tests.mjs) and run them
 * against theirs.
 */
export function configFor(packageDir, nestMajor) {
  return {
    ...base,
    rootDir: packageDir,
    roots: [path.join(packageDir, 'src')],
    // Which NestJS this run is meant to be against: a test checks it.
    globals: { nestMajor },
    // The Fastify adapter of NestJS 11 and 12 require()s an ES module, which
    // Jest cannot do by itself.
    resolver: path.join(here, '../../jest.require-esm.cjs'),
    // The filter under test loads the NestJS of the test package, as it would
    // load the app's.
    moduleNameMapper: pinned(packageDir, [
      '@nestjs/common',
      '@nestjs/core',
      '@nestjs/platform-fastify',
      '@nestjs/platform-express',
    ]),
    transform: {
      '^.+\\.ts$': [
        'ts-jest',
        {
          useESM: true,
          tsconfig: path.join(here, 'tsconfig.json'),
          // Type-checked once, by nest-test, against the NestJS it is written for.
          diagnostics: packageDir === here,
        },
      ],
    },
  };
}

export default configFor(here, 10);
