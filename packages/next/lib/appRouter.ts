import { log } from '@tinycatch/core';

/**
 * Error handler for Next.js App Router
 * This can be used in error.tsx files in the App Router
 */
export function handleAppRouterError(
  error: Error,
  context: { path?: string; params?: any } = {},
  userId?: string,
): void {
  const { path, params } = context;

  log(error.message, path || '', 0, 0, error, {
    userId,
    params,
    isServerSide: true,
    isAppRouter: true,
  });
}

/**
 * Creates a global error handler for Next.js App Router
 * This can be used in the global-error.tsx file
 */
export function createGlobalErrorHandler(options: { userId?: string } = {}) {
  return function globalErrorHandler(error: Error): void {
    handleAppRouterError(error, {}, options.userId);
  };
}
