module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  moduleFileExtensions: ["ts", "js"],
  testMatch: ["<rootDir>/__tests__/node/**/*.test.ts"],
  globals: {
    "ts-jest": {
      tsconfig: "tsconfig.node.json",
    },
  },
};
