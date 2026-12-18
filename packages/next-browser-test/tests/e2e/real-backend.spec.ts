import { test, expect } from '@playwright/test';

// A Next.js server reporting to a real Catch backend: a route handler of the
// built app, with `@catch.dev/next/node`, sends its error straight there.
//
// Skipped unless the run is given a backend:
//   CATCH_E2E_ENDPOINT  the API's address, e.g. http://127.0.0.1:4018
//   CATCH_E2E_KEY       an access key of an app there
//   CATCH_E2E_RUN       an id for this run. Each test adds an ending of its own,
//                       and the error it causes names the result.
// The app's server reads the first two from its own environment (it is started
// by this run, so it has them), and is told the id with the request. The
// monorepo's SDK e2e job sets them against a local backend, then checks what
// the backend stored for each test's id (the `check-event:` line above a
// test). This repository's own CI has no backend, and skips them.
//
// next-browser-test-v15 and -v16 run this file against their Next.js. The ids
// are the same from each, so a run of one of those against the same backend
// needs a CATCH_E2E_RUN of its own.
const ENDPOINT = process.env.CATCH_E2E_ENDPOINT ?? '';
const KEY = process.env.CATCH_E2E_KEY ?? '';
const RUN = process.env.CATCH_E2E_RUN ?? '';

test.skip(
  !ENDPOINT || !KEY || !RUN,
  'No backend given: set CATCH_E2E_ENDPOINT, CATCH_E2E_KEY and CATCH_E2E_RUN',
);

// check-event: <run>-next-route environment=e2e meta.runtime=node source=api userId=- visitorId=- traceId=4bf92f3577b34da6a3ce929d0e0e4736 spanId=00f067aa0ba902b7 meta.traceparent=-
test('reports an error from a route handler to a real backend', async ({ request }) => {
  // From a caller whose request names its trace.
  const response = await request.get(`/api/real-backend?run=${RUN}-next-route`, {
    headers: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
  });

  // The app's own answer, with what the tracker said of the report: handed to
  // the network. Whether it arrived is for the check above to say.
  expect(await response.json()).toEqual({ error: 'The route handler failed', reported: true });
  expect(response.status()).toBe(500);
});
