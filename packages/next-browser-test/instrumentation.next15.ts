// What the README says to put in instrumentation.ts, with the tests' own key and
// address. copy-app.mjs puts it there in the apps built with Next.js 15 and 16.
// Not in src: Next.js 14 has no such hook, and no type for it.
import type { Instrumentation } from 'next';
import Catch from '@catch.dev/next/node';

export function register() {
  Catch.init('test-api-key', '1.0.0', 'test', 'http://127.0.0.1:3998');
}

export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  const caught = error instanceof Error ? error : new Error(String(error));
  Catch.log(caught.message, context.routePath, undefined, undefined, caught, {
    method: request.method,
    route: context.routePath,
    traceparent: request.headers.traceparent,
  });
};
