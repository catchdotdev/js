// Throws where nothing of the app's catches it: Next.js answers 500, and tells
// the hook in instrumentation.ts.
export const dynamic = 'force-dynamic';

export async function GET() {
  throw new Error('Thrown by a route handler');
}
