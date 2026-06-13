import config from '../../jest.config.mjs';

export default {
  ...config, // base config (moduleDirectories, ESM treatment)
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  testEnvironment: 'jsdom',
  transform: {
    // isolatedModules: transpile only (no cross-file type-checking — that's the build's job).
    '^.+\\.(ts|tsx)$': ['ts-jest', { useESM: true, isolatedModules: true }],
  },
  testMatch: ['**/__tests__/**/*.test.(ts|tsx|js|jsx)'],
};
