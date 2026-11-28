import path from 'node:path';
import { fileURLToPath } from 'node:url';
import base from '../../jest.config.mjs';
import { pinned } from '../../jest.pinned.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * These tests against the React that the package in `packageDir` depends on.
 * react-test itself runs them against React 18; react-test-v19 runs the same
 * files against React 19.
 */
export function configFor(packageDir, reactMajor) {
  return {
    ...base,
    rootDir: packageDir,
    roots: [path.join(here, '__tests__')],
    // Which React this run is meant to be against: a test checks it.
    globals: { reactMajor },
    moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
    extensionsToTreatAsEsm: ['.ts', '.tsx'],
    testEnvironment: 'jsdom',
    // One React for the tests, the boundary and the testing library, as in an app.
    moduleNameMapper: pinned(packageDir, ['react', 'react-dom']),
    transform: {
      '^.+\\.(ts|tsx)$': [
        'ts-jest',
        {
          useESM: true,
          tsconfig: path.join(here, 'tsconfig.json'),
          // Type-checked once, by react-test, against the React it is written for.
          diagnostics: packageDir === here,
        },
      ],
    },
    testMatch: ['**/__tests__/**/*.test.(ts|tsx)'],
  };
}

export default configFor(here, 18);
