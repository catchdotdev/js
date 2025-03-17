import { NextApiRequest, NextApiResponse } from 'next';
import { ErrorInfo } from 'react';
import { init, log, identify } from '@tinycatch/core';

// Import ErrorBoundary only on the client side
// This prevents server-side errors with React Component
let ErrorBoundary: any;

// Only import ErrorBoundary on the client side
if (typeof window !== 'undefined') {
  // Using dynamic import to avoid server-side issues
  ErrorBoundary = require('./ErrorBoundary.tsx').default;
} else {
  // Provide a placeholder for server-side
  ErrorBoundary = ({ children }: { children: React.ReactNode }) => children;
}

// Export both the original ErrorBoundary and the client-side wrapper
export { ErrorBoundary };
export { default as ClientErrorBoundary } from './ClientErrorBoundary.js';

// Export App Router utilities
export { handleAppRouterError, createGlobalErrorHandler } from './appRouter.js';

export class TinyCatch {
  static init = init;
  static identify = identify;

  /**
   * Error handler for Next.js API routes
   * @param error The error that occurred
   * @param req The Next.js API request object
   * @param res The Next.js API response object
   * @param userId Optional user ID for tracking
   */
  static apiErrorHandler(
    error: Error,
    req: NextApiRequest,
    res: NextApiResponse,
    userId?: string,
  ): void {
    // Extract useful information from the request
    const url = req.url || '';
    const method = req.method || '';
    const headers = req.headers || {};
    const query = req.query || {};
    const body = req.body || {};

    // Log the error with TinyCatch
    log(error.message, url, 0, 0, error, {
      userId,
      method,
      headers,
      query,
      body,
    });

    // Return an appropriate error response
    res.status(500).json({
      statusCode: 500,
      message: 'Internal Server Error',
    });
  }

  /**
   * Middleware wrapper for Next.js API routes
   * @param handler Your API route handler
   * @param options Options for the middleware
   */
  static withErrorHandler(
    handler: (
      req: NextApiRequest,
      res: NextApiResponse,
    ) => Promise<void> | void,
    options: { userId?: string } = {},
  ) {
    return async (req: NextApiRequest, res: NextApiResponse): Promise<void> => {
      try {
        await handler(req, res);
      } catch (error) {
        TinyCatch.apiErrorHandler(error as Error, req, res, options.userId);
      }
    };
  }

  /**
   * Error handler for Next.js getServerSideProps or getStaticProps
   * @param error The error that occurred
   * @param context The context object (path, params, etc.)
   * @param userId Optional user ID for tracking
   */
  static serverErrorHandler(
    error: Error,
    context: { path?: string; params?: any },
    userId?: string,
  ): void {
    const { path, params } = context;

    log(error.message, path || '', 0, 0, error, {
      userId,
      params,
      isServerSide: true,
    });
  }
}
