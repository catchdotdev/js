# Catch Next.js Test

This package contains a minimal Next.js application for testing the Catch Next.js integration.

## Setup

```bash
# Install dependencies
npm install

# Build the test app
npm run build-test-app
```

## Testing Approaches

This package demonstrates two complementary testing approaches for Catch integration:

### E2E Tests with Playwright

```bash
# Run E2E tests
npm run test:e2e

# Run E2E tests with UI mode
npm run test:e2e:ui
```

The E2E tests use Playwright to:

1. Start a minimal Next.js application
2. Intercept network requests to the Catch API
3. Trigger errors and verify that Catch captures them correctly

### API Tests with Jest

```bash
# Run API tests
npm run test:api
```

The API tests use Jest to:

1. Directly test the API route handlers
2. Mock the global fetch function to capture requests to the Catch API
3. Verify that errors are properly reported to Catch

This approach allows for more precise testing of server-side error handling, ensuring that:

- API routes properly send error data to Catch
- Error responses are correctly formatted
- Server-side errors are properly captured

## Why Both Testing Approaches?

- **Playwright E2E Tests**: Test the full user experience and client-side error reporting
- **Jest API Tests**: Focus specifically on server-side error handling

Using both approaches provides comprehensive test coverage for the Catch integration.

## Development

```bash
# Start the development server
npm run dev
```

## Project Structure

- `src/app/`: Minimal Next.js application for testing
- `tests/e2e/`: Playwright E2E tests
- `tests/api/`: Jest API tests
- `playwright.config.ts`: Playwright configuration
- `jest.config.mjs`: Jest configuration

## How It Works

The E2E tests use Playwright's network interception capabilities to:

1. Capture requests to the Catch API
2. Verify the request payload contains the expected error information
3. Mock the API response to ensure tests are deterministic

The API tests use Jest's mocking capabilities to:

1. Mock the global fetch function
2. Capture and inspect requests made to the Catch API
3. Verify that error data is properly formatted and sent

This approach allows you to test the full integration between your Next.js application and Catch without making actual API calls.
