import path from 'node:path';
import { fileURLToPath } from 'node:url';
import base from '../../jest.config.mjs';
import { pinned } from '../../jest.pinned.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The tests in `__tests__/` of the package in `packageDir`, against the React
 * that package depends on. react-test runs them against React 18.
 * react-test-v19 copies the same files (scripts/copy-tests.mjs) and runs them
 * against React 19.
 */
export function configFor(packageDir, reactMajor) {
  return {
    ...base,
    rootDir: packageDir,
    roots: [path.join(packageDir, '__tests__')],
    // Which React this run is meant to be against: a test checks it.
    globals: { reactMajor },
    moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
    extensionsToTreatAsEsm: ['.ts', '.tsx'],
    testEnvironment: 'jsdom',
    // The boundary under test, and the testing library, load the React of the
    // test package, as they would load the app's.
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
