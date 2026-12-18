import Catch from '@catch.dev/next/node';

// For the test against a real Catch backend (tests/e2e/real-backend.spec.ts).
// Where to send, and with which key, come from the server's environment when
// a request arrives: the app is built once and told at run time. Without them
// this route does nothing.

// Run for each request, not once while the app is built.
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const endpoint = process.env.CATCH_E2E_ENDPOINT;
  const key = process.env.CATCH_E2E_KEY;
  // Which test this is: it goes into the error, so the stored event can be found.
  const run = new URL(request.url).searchParams.get('run');
  if (!endpoint || !key || !run) {
    return Response.json({ error: 'No backend given' }, { status: 404 });
  }

  Catch.init(key, '1.2.3', 'e2e', endpoint);
  try {
    throw new Error(`SDK e2e ${run}: the route handler failed`);
  } catch (error) {
    // In the trace of the request, as the README shows.
    const reported =
      error instanceof Error
        ? await Catch.log(error.message, 'api', 0, 0, error, {
            traceparent: request.headers.get('traceparent'),
          })
        : false;
    return Response.json({ error: 'The route handler failed', reported }, { status: 500 });
  }
}
