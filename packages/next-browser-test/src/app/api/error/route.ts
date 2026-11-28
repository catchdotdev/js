import Catch from '@catch.dev/next/node';

// The tests listen on this port to see what the server sends. Nothing leaves
// the machine.
const TEST_INGEST = 'http://127.0.0.1:3998';

export async function GET() {
  Catch.init('test-api-key', '1.0.0', 'test', TEST_INGEST);
  try {
    throw new Error('Test API error');
  } catch (error) {
    if (error instanceof Error) {
      Catch.log(error.message, 'api', 0, 0, error);
    }
    return new Response(JSON.stringify({ error: 'Test API error' }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }
}
