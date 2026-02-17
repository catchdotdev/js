import Catch from '@catch.dev/next/node';

export async function GET(request: any) {
  Catch.init('test-api-key');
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
