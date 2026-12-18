import type { Request, Response, NextFunction } from "express";
import { init, log } from "@catch.dev/core";

/**
 * True for an error the app did not plan for. An error that carries a 4xx
 * status (from `http-errors`, or a body that would not parse) is the app
 * saying no to a request, which is the app working.
 */
function isServerError(err: unknown): boolean {
  const carried = err as { status?: unknown; statusCode?: unknown } | null;
  const status = carried?.status ?? carried?.statusCode;
  return !(typeof status === "number" && status >= 400 && status < 500);
}

export class Catch {
  static init = init;

  /**
   * Name the signed-in user for this request. Errors reported while handling
   * it carry the id. It is kept on `res.locals`, which lasts for one request:
   * a server handles many users at once, so there is no "current user" for the
   * whole process to remember.
   */
  static identify(res: Response, userId: string): void {
    res.locals.catchdev = { userId };
  }

  /**
   * Error-handling middleware. Put it after the routes and before the app's
   * own error handler: it reports the error and passes it on unchanged.
   */
  static errorHandler(
    err: unknown,
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    try {
      if (isServerError(err)) {
        const error = err instanceof Error ? err : undefined;
        const message = error
          ? error.message
          : typeof err === "string"
            ? err
            : "Non-error value passed to next()";
        void log(message, "", undefined, undefined, error, {
          userId: res?.locals?.catchdev?.userId,
          method: req?.method,
          // The route as declared ("/users/:id"), never the address as
          // requested: addresses carry ids, tokens and query strings.
          route: req?.route?.path,
          // The caller's trace, when it sent one: the error is reported as
          // part of it. @catch.dev/core reads the header, and leaves out
          // anything that isn't one valid header.
          traceparent: req?.headers?.traceparent,
        });
      }
    } catch {
      // Reporting an error must not become one.
    }
    next(err);
  }
}
