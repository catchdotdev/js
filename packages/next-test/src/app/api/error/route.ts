import { NextRequest } from 'next/server';
import { TinyCatch, handleAppRouterError } from '@tinycatch/next';

TinyCatch.init('test-api-key');

export async function GET(request: NextRequest) {
  try {
    throw new Error('Test API error');
  } catch (error) {
    if (error instanceof Error) {
      handleAppRouterError(error, { path: '/api/error' });
    }
    return new Response(JSON.stringify({ error: 'Test API error' }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }
}
