import Catch, { log } from '@catch.dev/next';

// A route handler that takes the tracker from the package's main entry, the
// one browser code imports. That entry is a client module, and Next.js does
// not let server code call what a client module exports: the call threw.

// The tests listen on this port to see what the server sends. Nothing leaves
// the machine.
const TEST_INGEST = 'http://127.0.0.1:3998';

// Run for each request, not once while the app is built.
export const dynamic = 'force-dynamic';

export async function GET() {
  Catch.init('test-api-key', '1.0.0', 'test', TEST_INGEST);
  try {
    throw new Error('Reported through the main entry');
  } catch (error) {
    if (error instanceof Error) await log(error.message, 'api', 0, 0, error);
    return Response.json({ reported: true });
  }
}
