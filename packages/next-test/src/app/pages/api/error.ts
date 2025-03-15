import type { NextApiRequest, NextApiResponse } from 'next';
import { TinyCatch } from '@tinycatch/next';

// Using the withErrorHandler wrapper
export default TinyCatch.withErrorHandler(async (req: any, res: any) => {
  // Intentionally throw an error
  throw new Error('Test API error');
});
