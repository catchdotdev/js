import { ArgumentsHost, Catch, HttpServer, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { init, log } from '@catch.dev/core';

// A global exception filter that reports server errors to catch.dev.
//
// A filter that catches everything replaces Nest's own handling of a request,
// and installing an error tracker must not change what an app answers. So
// this filter is Nest's own: it extends the built-in filter of whichever
// NestJS is installed and lets that answer, through the app's HTTP adapter.
// What it adds is the report, decided by the status the response ends with:
// 500 or above is reported, anything below is the app working.
//
// Earlier versions wrote the answer themselves, and each got it wrong in its
// own way. The first answered every error with `exception.message`, which put
// database errors and file paths into API responses. The second applied
// NestJS 10's rules on every version, where 11 and 12 hide messages that 10
// shows. The third handed the exception back to the versions of Nest that
// then answer it themselves, and looked one turn later to see whether one
// had: on Fastify, with a hook that takes its time, Nest's answer was still
// on its way and the request got a second one. What Nest answers, and how its
// adapters write it, differs between its versions in more ways than a copy
// can keep up with.

/** The settings `init` takes, for the form of the constructor that is given the adapter. */
export type CatchSettings = {
  key?: string;
  version?: string;
  environment?: string;
  url?: string;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

const isAdapter = (value: unknown): value is HttpServer =>
  isObject(value) &&
  typeof value.reply === 'function' &&
  typeof value.isHeadersSent === 'function';

/** A status a server can send. */
const isStatus = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 100 && (value as number) <= 599;

/**
 * Whether an exception is the server's failure, going by the exception alone.
 * Used only where there is no answer to go by: outside HTTP, and for a request
 * that was dropped before anything was sent.
 *
 * An HttpException is recognised by its method and not by `instanceof`: in an
 * app that ends up with two copies of @nestjs/common, every 404 would
 * otherwise count as a server error.
 */
function isServerError(exception: unknown): boolean {
  if (!isObject(exception)) return true;
  // An HttpException says so itself. Other errors may carry a status of their
  // own, as those made by the `http-errors` package do: a body that is too
  // large, JSON that does not parse.
  const status =
    typeof exception.getStatus === 'function'
      ? (exception.getStatus as () => unknown)()
      : (exception.statusCode ?? exception.status);
  return !(isStatus(status) && status < 500);
}

const isFastifyReply = (response: any): boolean =>
  typeof response?.code === 'function' && typeof response?.send === 'function';

/** Node's own response object, which is what says when and how a request ended. */
const rawOf = (response: any): any =>
  isFastifyReply(response) ? response.raw : response;

/**
 * The route as it was declared ("/users/:id"), never the address as it was
 * requested: addresses carry ids, tokens and query strings.
 */
function routeOf(request: any): Record<string, string> {
  const meta: Record<string, string> = {};
  if (!isObject(request)) return meta;
  if (typeof request.method === 'string') meta.method = request.method;
  const declared =
    (request.route as { path?: unknown } | undefined)?.path ?? // Express
    // Fastify, which warns when the older of its two names is read where the
    // newer exists (for a request that matched no route, the newer is empty).
    ('routeOptions' in request
      ? (request.routeOptions as { url?: unknown } | undefined)?.url
      : request.routerPath);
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

/**
 * What stands in for the app's HTTP adapter when the filter was given none
 * (see `withoutAnAdapter`). It writes an answer the way the Express and
 * Fastify adapters do in the common case, and no more: what to answer is still
 * decided by Nest's own filter.
 */
const standInAdapter = {
  isHeadersSent(response: any): boolean {
    if (!response) return true; // nothing to answer
    return isFastifyReply(response)
      ? response.sent === true || response.raw?.headersSent === true
      : response.headersSent === true;
  },

  end(response: any): void {
    const raw = rawOf(response);
    if (typeof raw?.end === 'function') raw.end();
  },

  // Both adapters reset a Content-Type the route had already set: an error is
  // answered as JSON whatever the route was going to send.
  reply(response: any, body: unknown, statusCode?: number): void {
    if (isFastifyReply(response)) {
      if (statusCode !== undefined && statusCode !== null) response.code(statusCode);
      const type = response.getHeader?.('Content-Type');
      if (type !== undefined && type !== 'application/json') {
        response.header('Content-Type', 'application/json');
      }
      response.send(body);
    } else if (
      typeof response?.status === 'function' &&
      typeof response?.json === 'function'
    ) {
      // Express
      if (statusCode !== undefined && statusCode !== null) response.status(statusCode);
      const type = response.getHeader?.('Content-Type');
      if (typeof type === 'string' && !type.startsWith('application/json')) {
        response.setHeader('Content-Type', 'application/json');
      }
      if (isObject(body)) response.json(body);
      else response.send(String(body));
    } else if (typeof response?.end === 'function') {
      // A bare Node response: what Fastify hands a filter for an error thrown
      // in middleware.
      const payload = JSON.stringify(body);
      if (statusCode !== undefined && statusCode !== null) response.statusCode = statusCode;
      response.setHeader?.('Content-Type', 'application/json; charset=utf-8');
      response.setHeader?.('Content-Length', Buffer.byteLength(payload));
      response.end(payload);
    }
  },
};

@Catch()
export class CatchGlobalExceptionFilter extends BaseExceptionFilter {
  // The responses already being watched. A failed answer can bring a request
  // back to the filter a second time: it is still one request.
  private readonly watched = new WeakSet<object>();
  private standIn?: BaseExceptionFilter;

  /** Created by Nest (an `APP_FILTER` provider), which supplies the adapter. */
  constructor();
  /** For `app.useGlobalFilters()`: `new CatchGlobalExceptionFilter(app.getHttpAdapter())`. */
  constructor(adapter: HttpServer, settings?: CatchSettings);
  /** Without the adapter, as this class was first written. See `withoutAnAdapter`. */
  constructor(key?: string, version?: string, environment?: string, url?: string);
  constructor(
    first?: HttpServer | string,
    second?: CatchSettings | string,
    environment?: string,
    url?: string,
  ) {
    super(isAdapter(first) ? first : undefined);
    if (isAdapter(first)) {
      const settings = isObject(second) ? (second as CatchSettings) : {};
      init(settings.key, settings.version, settings.environment, settings.url);
    } else {
      init(
        typeof first === 'string' ? first : undefined,
        typeof second === 'string' ? second : undefined,
        environment,
        url,
      );
    }
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      // Not an HTTP request: a GraphQL resolver, say. There Nest takes a
      // filter that returns nothing as "not handled" and goes on to answer
      // (and log) the exception the way it does without this filter
      // (ExternalExceptionsHandler in @nestjs/core).
      if (isServerError(exception)) report(exception, {});
      return;
    }

    const http = host.switchToHttp();
    this.reportByTheAnswer(exception, http.getResponse(), routeOf(http.getRequest()));

    // Nest's own filter answers. If it throws (an adapter can, for a body it
    // cannot send), so it does without this filter, and Nest takes it from
    // there.
    if (this.applicationRef ?? this.httpAdapterHost?.httpAdapter) {
      super.catch(exception, host);
    } else {
      this.withoutAnAdapter().catch(exception, host);
    }
  }

  /**
   * Report the exception if the request ends as a server error. Decided when
   * the response is finished and not before: by then the status is the one the
   * client got, whoever wrote it and however long that took.
   */
  private reportByTheAnswer(
    exception: unknown,
    response: unknown,
    meta: Record<string, string>,
  ): void {
    const raw = rawOf(response);
    if (isObject(raw)) {
      if (this.watched.has(raw)) return;
      this.watched.add(raw);
    }
    if (!isObject(raw) || typeof raw.once !== 'function') {
      // Nothing that says how the request ends.
      if (isServerError(exception)) report(exception, meta);
      return;
    }
    if (raw.headersSent === true) {
      // The response had begun before the error: a stream that failed
      // half-way. Whatever status it began with, the request failed.
      report(exception, meta);
      return;
    }

    const events = raw as unknown as {
      once(event: string, listener: () => void): void;
      removeListener(event: string, listener: () => void): void;
    };
    let over = false;
    const ended = (): void => {
      if (over) return;
      over = true;
      events.removeListener('finish', ended);
      events.removeListener('close', ended);
      // Closed with nothing sent: the client went away before the answer.
      const serverError =
        raw.headersSent === true && isStatus(raw.statusCode)
          ? raw.statusCode >= 500
          : isServerError(exception);
      if (serverError) report(exception, meta);
    };
    events.once('finish', ended);
    events.once('close', ended);
  }

  /**
   * The filter was created with `new` and not given the app's HTTP adapter, so
   * Nest's own filter has nothing to answer through. It is given a stand-in
   * that writes the answer itself. The answer is still what Nest decided; how
   * it is written can differ from the real adapter in details (the headers of
   * a route that had set its own Content-Type, and a warning the adapters
   * log), which is why this is said once in the app's log.
   */
  private withoutAnAdapter(): BaseExceptionFilter {
    if (!this.standIn) {
      this.standIn = new BaseExceptionFilter(standInAdapter as unknown as HttpServer);
      new Logger('CatchGlobalExceptionFilter').warn(
        'Created without the HTTP adapter, so error responses are written by ' +
          "@catch.dev/nest and not by Nest's adapter. Pass it the adapter " +
          '(new CatchGlobalExceptionFilter(app.getHttpAdapter())), or register ' +
          'it with APP_FILTER.',
      );
    }
    return this.standIn;
  }
}
