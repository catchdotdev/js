export default {
  testEnvironment: "node",
  transform: {
    '^.+\\.ts$': ['ts-jest', { useESM: true }],
  },
  // Each import is looked for the way Node looks for it, from the importing
  // file's own folder upwards, before the folders named here. The list used to
  // be those two folders only, which ignored whatever version a package had
  // installed for itself.
  moduleDirectories: [
    "node_modules",
    "<rootDir>/../../node_modules",
    "<rootDir>/../../node_modules/@fastify/ajv-compiler/node_modules",
  ],
  extensionsToTreatAsEsm: [".ts"],
};
