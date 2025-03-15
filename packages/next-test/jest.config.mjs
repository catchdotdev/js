import config from '../../jest.config.mjs';

export default {
  ...config, // Spread base configuration first
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  testEnvironment: 'jsdom',
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', { useESM: true }], // Transform .ts and .tsx files
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1', // Example alias for src directory
  },
  testMatch: [
    '**/__tests__/**/*.test.(ts|tsx|js|jsx)', // Look for test files in __tests__ folders
    '**/?(*.)+(spec|test).(ts|tsx|js|jsx)', // Look for test files with .spec or .test suffix
  ],
};
