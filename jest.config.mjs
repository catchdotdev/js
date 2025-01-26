export default {
  testEnvironment: "node",
  transform: {
    '^.+\\.ts$': ['ts-jest', { useESM: true }],
  },
  moduleDirectories: [
    "<rootDir>/../../node_modules",
    "<rootDir>/../../node_modules/@fastify/ajv-compiler/node_modules",
  ],
  extensionsToTreatAsEsm: [".ts"],
};
