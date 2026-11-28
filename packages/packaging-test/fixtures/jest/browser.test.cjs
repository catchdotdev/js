/** @jest-environment jsdom */

// A component test, as a React project writes them: Jest's browser-like
// environment, where packages are resolved as a browser bundler resolves them.
test('the browser packages load, and the error boundary renders', () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const { ErrorBoundary, init } = require('@catch.dev/react');
  const next = require('@catch.dev/next');

  expect(typeof init).toBe('function');
  expect(next.ErrorBoundary).toBe(ErrorBoundary);
  expect(next.default.init).toBe(init);

  const page = document.createElement('div');
  React.act(() => {
    createRoot(page).render(React.createElement(ErrorBoundary, null, 'the page'));
  });
  expect(page.textContent).toBe('the page');
});
