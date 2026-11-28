import path from 'node:path';
import { fileURLToPath } from 'node:url';
import base from '../../jest.config.mjs';
import { pinned } from '../../jest.pinned.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * These tests against the NestJS that the package in `packageDir` depends on.
 * nest-test itself runs them against NestJS 10; nest-test-v11 and nest-test-v12
 * run the same files against theirs.
 */
export function configFor(packageDir, nestMajor) {
  return {
    ...base,
    rootDir: packageDir,
    // Which NestJS this run is meant to be against: a test checks it.
    globals: { nestMajor },
    roots: [path.join(here, 'src')],
    // One NestJS for the tests, the filter and NestJS itself, as in an app.
    moduleNameMapper: pinned(packageDir, ['@nestjs/common', '@nestjs/core', '@nestjs/platform-fastify']),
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
