import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  Logger,
} from '@nestjs/common';
import { init, log } from '@catch.dev/core';

// A global exception filter that reports server errors to catch.dev.
//
// A filter that catches everything replaces Nest's own handling of HTTP
// requests, so this one does what Nest's does (BaseExceptionFilter and the
// Express and Fastify adapters): the same status, the same body, the same line
// in the app's log. The one thing it adds is the report.
//
// An earlier version answered every error with `exception.message`, which put
// database errors, file paths and upstream responses into API responses, in a
// body of its own shape, and failed outright on the Fastify adapter.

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

/** A status the server can send. Anything else becomes 500, as it would in Nest. */
function asStatus(value: unknown): number {
  return Number.isInteger(value) &&
    (value as number) >= 100 &&
    (value as number) <= 999
    ? (value as number)
    : 500;
}

/** What Nest's own handler answers for this exception. */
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

  // Nest's rule for errors made by the `http-errors` package (a body that is
  // too large, JSON that does not parse): their own status and message.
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

/**
 * Send the answer the way Nest's adapter for this platform does.
 *
 * Both adapters reset a Content-Type the route had already set: an error is
 * answered as JSON whatever the route was going to send. Fastify refuses to
 * serialise an object under another type (it throws, and the request then
 * comes back to the filter a second time), and Express would label the JSON
 * body with the route's type.
 */
function reply(response: any, answer: Answer): void {
  if (!response) return;
  const fastify =
    typeof response.code === 'function' && typeof response.send === 'function';

  // The response has started (a stream that failed half-way). There is
  // nothing left to say, but it must still be ended, or the client waits for
  // good. (On Fastify `sent` only turns true once the response has ended, so
  // the raw response is asked as well.)
  const started = fastify
    ? response.sent === true || response.raw?.headersSent === true
    : response.headersSent === true;
  if (started) {
    const raw = fastify ? response.raw : response;
    if (typeof raw?.end === 'function') raw.end();
    return;
  }

  if (fastify) {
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
    response.statusCode = answer.status;
    response.setHeader?.('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify(answer.body));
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

  constructor(
    key?: string,
    version?: string,
    environment?: string,
    url?: string,
  ) {
    init(key, version, environment, url);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const answer = answerFor(exception);
    // Below 500 is the app answering a request as it meant to (not found, not
    // allowed, not valid, a redirect). That is the app working: not reported.
    const isServerError = answer.status >= 500;

    if (host.getType() !== 'http') {
      // Not an HTTP request: a GraphQL resolver, say. There Nest takes a
      // filter that returns nothing as "not handled" and goes on to answer
      // (and log) the exception the way it does without this filter
      // (ExternalExceptionsHandler in @nestjs/core).
      if (isServerError) report(exception, {});
      return;
    }

    const http = host.switchToHttp();
    if (!isHttpException(exception)) {
      // Nest logs what it did not expect, and only that.
      if (isObject(exception) && exception.message) {
        this.logger.error(exception.message, exception.stack);
      } else {
        this.logger.error(exception);
      }
    }
    if (isServerError) report(exception, routeOf(http.getRequest()));
    reply(http.getResponse(), answer);
  }
}
