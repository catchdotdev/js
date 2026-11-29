export default {
  testEnvironment: "node",
  transform: {
    '^.+\\.ts$': ['ts-jest', { useESM: true }],
  },
  // No "moduleDirectories" here: each import is found the way Node finds it,
  // from the importing file's own folder upwards. This used to name the
  // repository's root node_modules, which Jest then searched before a package's
  // own: a test ran against whatever version of a dependency sat at the root.
  extensionsToTreatAsEsm: [".ts"],
};
