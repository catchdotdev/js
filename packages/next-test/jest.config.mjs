export default {
  testEnvironment: "node",
  transform: {
    '^.+\\.(t|j)s$': 'babel-jest',
  },
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/src/$1",
  },
  transformIgnorePatterns: [
    '/node_modules/(?!node-fetch|fetch-mock|fetch-mock-jest)', 
  ],
  extensionsToTreatAsEsm: [".ts"],
};
