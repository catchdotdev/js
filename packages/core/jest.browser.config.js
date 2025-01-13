module.exports = {
  preset: "ts-jest",
  testEnvironment: "jsdom",
  lib: ["ES6", "DOM"], // Include DOM for browser types
  moduleFileExtensions: ["ts", "js"],
  testMatch: ["<rootDir>/tests/browser/**/*.test.ts"],
  globals: {
    "ts-jest": {
      tsconfig: "tsconfig.web.json",
    },
  },
};
