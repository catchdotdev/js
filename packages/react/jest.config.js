module.exports = {
  preset: "ts-jest", // Use ts-jest for TypeScript support
  testEnvironment: "jsdom", // Use jsdom for testing React components
  moduleDirectories: ["node_modules"], // Ensure Jest resolves modules from node_modules
  moduleNameMapper: {
    "\\.(css|less|scss|sass)$": "identity-obj-proxy", // Mock CSS imports
  },
  testMatch: ["**/__tests__/**/*.[jt]s?(x)"], // Look for tests in __tests__ directory
  transform: {
    "^.+\\.[tj]sx?$": "ts-jest", // Use ts-jest to process .ts, .tsx, .js, and .jsx files
  },
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json", "node"], // Recognize these extensions
};
