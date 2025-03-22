export default {
  preset: 'ts-jest/presets/js-with-ts-esm',
  testEnvironment: 'node',
  testMatch: ['**/tests/api/**/*.spec.ts'],
  transform: {
    '^.+\\.(ts|tsx)$': [
      'ts-jest',
      {
        useESM: true,
        tsconfig: {
          // Allow importing TypeScript files without extensions
          allowImportingTsExtensions: true,
        },
      },
    ],
  },
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    // Handle .js extensions in imports (ESM requires extensions)
    '^(\\.{1,2}/.*)\\.js$': '$1',
    // Also handle imports without extensions
    '^(\\.{1,2}/.*?)(\\.ts|\\.tsx)?$': '$1',
  },
  // Make sure Next.js specific modules are mocked
  modulePathIgnorePatterns: ['<rootDir>/node_modules/'],
  transformIgnorePatterns: ['node_modules/(?!(next|@tinycatch)/)'],
};
