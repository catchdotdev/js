import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  Logger,
} from '@nestjs/common';
import { init, log } from '@catch.dev/core';

// A global exception filter that reports server errors to catch.dev.
//
// A filter that catches everything replaces Nest's own handling of a request,
// and installing an error tracker must not change what an app answers. So
// this filter leaves the answering to Nest wherever Nest allows it:
//
// - NestJS 11.2 and later answer a request themselves, with their built-in
//   filter, when a filter returns an Error and has not answered. This filter
//   returns one, so status, body, headers and logging are Nest's own, for
//   whichever version is installed.
// - Earlier versions ignore what a filter returns, so nobody would answer.
//   There this filter answers, one turn later, the way NestJS 10 does.
//
// What it adds is the report, made once the answer is known: an answer of 500
// or above is reported, anything below is the app working.
//
// An earlier version answered every error with `exception.message`, which put
// database errors, file paths and upstream responses into API responses, in a
// body of its own shape, and failed outright on the Fastify adapter. The one
// after it applied NestJS 10's rules on every version, where NestJS 11 and 12
// hide messages that 10 shows.

type Answer = { status: number; body: unknown };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

/**
 * An HttpException, recognised by its methods and not by `instanceof`: an app
 * that ends up with two copies of @nestjs/common would otherwise have every
 * 404 turned into a 500.
 */
function isHttpException(
  thrown: unknown,
): thrown is { getStatus(): unknown; getResponse(): unknown } {
  return (
    isObject(thrown) &&
    typeof thrown.getStatus === 'function' &&
    typeof thrown.getResponse === 'function'
  );
}

/** A status a server can send. Anything else is answered as 500. */
function asStatus(value: unknown): number {
  return Number.isInteger(value) &&
    (value as number) >= 100 &&
    (value as number) <= 599
    ? (value as number)
    : 500;
}

/**
 * What NestJS 10 answers for this exception. For the versions that leave the
 * answering to the filter (see the top of this file), and for telling a server
 * error from the rest where there is no HTTP answer to look at.
 */
export function answerFor(exception: unknown): Answer {
  if (isHttpException(exception)) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    return {
      status: asStatus(status),
      body: isObject(response)
        ? response
        : { statusCode: status, message: response },
    };
  }

  // NestJS 10's rule for errors made by the `http-errors` package (a body that
  // is too large, JSON that does not parse): their own status and message.
  if (isObject(exception) && exception.statusCode && exception.message) {
    return {
      status: asStatus(exception.statusCode),
      body: { statusCode: exception.statusCode, message: exception.message },
    };
  }

  return {
    status: 500,
    body: { statusCode: 500, message: 'Internal server error' },
  };
}

const isFastifyReply = (response: any): boolean =>
  typeof response?.code === 'function' && typeof response?.send === 'function';

/** Whether the response has begun: its headers are on their way. */
function hasStarted(response: any): boolean {
  if (!response) return true; // nothing to answer
  return isFastifyReply(response)
    ? // `sent` turns true when the reply is handed over, `headersSent` when a
      // handler wrote to the raw response itself.
      response.sent === true || response.raw?.headersSent === true
    : response.headersSent === true;
}

/** The status that was answered, once the response has begun. */
function statusOf(response: any): number | undefined {
  const status = response?.statusCode ?? response?.raw?.statusCode;
  return typeof status === 'number' ? status : undefined;
}

/**
 * End a response that began before the error: a stream that failed half-way.
 * There is nothing left to say, but left open the client waits for good.
 */
function endResponse(response: any): void {
  const raw = isFastifyReply(response) ? response.raw : response;
  if (typeof raw?.end === 'function') raw.end();
}

/**
 * Send an answer the way NestJS 10's adapter for this platform does.
 *
 * Both adapters reset a Content-Type the route had already set: an error is
 * answered as JSON whatever the route was going to send. Fastify refuses to
 * serialise an object under another type (it throws, and the request then
 * comes back to the filter a second time), and Express would label the JSON
 * body with the route's type.
 */
function reply(response: any, answer: Answer): void {
  if (isFastifyReply(response)) {
    const type = response.getHeader?.('Content-Type');
    if (type !== undefined && type !== 'application/json') {
      response.header('Content-Type', 'application/json');
    }
    response.code(answer.status).send(answer.body);
  } else if (
    typeof response.status === 'function' &&
    typeof response.json === 'function'
  ) {
    const type = response.getHeader?.('Content-Type');
    if (typeof type === 'string' && !type.startsWith('application/json')) {
      response.setHeader('Content-Type', 'application/json');
    }
    response.status(answer.status).json(answer.body); // Express
  } else if (typeof response.end === 'function') {
    // A bare Node response: what Fastify hands a filter for an error thrown
    // in middleware.
    const payload = JSON.stringify(answer.body);
    response.statusCode = answer.status;
    response.setHeader?.('Content-Type', 'application/json; charset=utf-8');
    response.setHeader?.('Content-Length', Buffer.byteLength(payload));
    response.end(payload);
  }
}

/**
 * The route as it was declared ("/users/:id"), never the address as it was
 * requested: addresses carry ids, tokens and query strings.
 */
function routeOf(request: any): Record<string, string> {
  const meta: Record<string, string> = {};
  if (typeof request?.method === 'string') meta.method = request.method;
  const declared =
    request?.route?.path ?? // Express
    request?.routeOptions?.url ?? // Fastify 4.10 and later
    request?.routerPath; // Fastify before that
  if (typeof declared === 'string') meta.route = declared;
  return meta;
}

function report(exception: unknown, meta: Record<string, string>): void {
  const error = exception instanceof Error ? exception : undefined;
  const message = error
    ? error.message
    : typeof exception === 'string'
      ? exception
      : isObject(exception) && typeof exception.message === 'string'
        ? exception.message
        : 'Non-error value thrown';
  void log(message, '', undefined, undefined, error, meta);
}

@Catch()
export class CatchGlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionsHandler');
  // The responses already reported for. A failed answer can bring a request
  // back to the filter a second time.
  private readonly reported = new WeakSet<object>();

  constructor(
    key?: string,
    version?: string,
    environment?: string,
    url?: string,
  ) {
    init(key, version, environment, url);
  }

  catch(exception: unknown, host: ArgumentsHost): unknown {
    if (host.getType() !== 'http') {
      // Not an HTTP request: a GraphQL resolver, say. There Nest takes a
      // filter that returns nothing as "not handled" and goes on to answer
      // (and log) the exception the way it does without this filter
      // (ExternalExceptionsHandler in @nestjs/core).
      if (answerFor(exception).status >= 500) report(exception, {});
      return undefined;
    }

    const http = host.switchToHttp();
    const response = http.getResponse();
    const meta = routeOf(http.getRequest());

    if (hasStarted(response)) {
      // The response began before the error. No version of Nest answers that
      // for a filter, and Nest's own filter ends it: so does this one.
      endResponse(response);
      this.reportOnce(response, exception, meta);
      return undefined;
    }

    // A turn later the answer is known. NestJS 11.2 and later have answered by
    // then (see the return below). Earlier versions have not, and will not.
    setImmediate(() => {
      try {
        if (!hasStarted(response)) this.answerAsNestTen(exception, response);
      } catch {
        // The answer could not be written. Nothing here may throw: this is
        // outside the request, and an error would be the process's.
      }
      const status = statusOf(response) ?? answerFor(exception).status;
      if (status >= 500) this.reportOnce(response, exception, meta);
    });

    // For NestJS 11.2 and later: an Error returned by a filter that has not
    // answered tells Nest the request is still open, and Nest answers the
    // exception it caught with its built-in filter. Which Error is returned
    // does not matter, only that it is one.
    return exception instanceof Error
      ? exception
      : new Error('left for NestJS to answer');
  }

  /** NestJS 10's built-in filter, for the versions that leave the answer to this one. */
  private answerAsNestTen(exception: unknown, response: unknown): void {
    if (!isHttpException(exception)) {
      // Nest logs what it did not expect, and only that.
      if (isObject(exception) && exception.message) {
        this.logger.error(exception.message, exception.stack);
      } else {
        this.logger.error(exception);
      }
    }
    reply(response, answerFor(exception));
  }

  private reportOnce(
    response: unknown,
    exception: unknown,
    meta: Record<string, string>,
  ): void {
    const raw = (response as { raw?: unknown } | undefined)?.raw ?? response;
    if (isObject(raw)) {
      if (this.reported.has(raw)) return;
      this.reported.add(raw);
    }
    report(exception, meta);
  }
}
