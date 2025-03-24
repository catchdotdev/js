import TinyCatch from '@tinycatch/next/node';

export async function GET(request: any) {
  TinyCatch.init('test-api-key');
  try {
    throw new Error('Test API error');
  } catch (error) {
    if (error instanceof Error) {
      TinyCatch.log(error.message, 'api', 0, 0, error);
    }
    return new Response(JSON.stringify({ error: 'Test API error' }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }
}
