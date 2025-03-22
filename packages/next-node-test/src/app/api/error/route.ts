import { NextRequest } from 'next/server';
import { init, log } from '@tinycatch/next/node';

init('test-api-key');

export async function GET(request: NextRequest) {
  try {
    throw new Error('Test API error');
  } catch (error) {
    if (error instanceof Error) {
      log(error.message, 'api', 0, 0, error);
    }
    return new Response(JSON.stringify({ error: 'Test API error' }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }
}
