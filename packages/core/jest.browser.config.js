module.exports = {
  preset: "ts-jest",
  testEnvironment: "jsdom",
  moduleFileExtensions: ["ts", "js"],
  testMatch: ["<rootDir>/tests/browser/**/*.test.ts"],
  globals: {
    "ts-jest": {
      tsconfig: "tsconfig.web.json",
    },
  },
};
