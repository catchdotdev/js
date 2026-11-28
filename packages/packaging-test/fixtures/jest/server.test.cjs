test('the server packages load in a CommonJS Jest run', () => {
  const { init, log } = require('@catch.dev/core');
  const { Catch } = require('@catch.dev/express');
  const { CatchGlobalExceptionFilter } = require('@catch.dev/nest');
  const next = require('@catch.dev/next/node');

  expect(typeof log).toBe('function');
  expect(Catch.init).toBe(init);
  expect(next.init).toBe(init);
  expect(typeof CatchGlobalExceptionFilter).toBe('function');
});
