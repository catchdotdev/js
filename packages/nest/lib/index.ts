import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpServer,
  INestApplication,
  INestMicroservice,
  Inject,
  Logger,
  Optional,
} from '@nestjs/common';
import { ApplicationConfig, BaseExceptionFilter } from '@nestjs/core';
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
//
// It must not replace the app's own filters either. Nest gives an exception
// to one filter: of the global ones, the last registered that catches it. A
// filter that catches everything, registered after the app's own, is that one
// every time, and the app's filters never run: a 402 the app answers for a
// declined payment became Nest's 500. So this filter looks for the global
// filter of the app's that Nest would have picked without it, and when there
// is one, that filter answers (see `displaced`).

/** The settings `init` takes, for the form of the constructor that is given the app. */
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

const isApp = (value: unknown): value is INestApplication =>
  isObject(value) &&
  typeof value.getHttpAdapter === 'function' &&
  typeof value.get === 'function';

/** The HTTP adapter in what the constructor was given: the app, or the adapter itself. */
function adapterIn(given: unknown): HttpServer | undefined {
  if (isAdapter(given)) return given;
  if (!isApp(given)) return undefined;
  try {
    const adapter = given.getHttpAdapter();
    return isAdapter(adapter) ? adapter : undefined;
  } catch {
    return undefined;
  }
}

type Settings = { getGlobalFilters(): unknown };

/**
 * The app's settings, which hold its global filters.
 *
 * Read as properties and never asked for with `app.get()`. A call on the app
 * that throws is caught by Nest itself, which then ends the process (its
 * `abortOnError`): in an app with two copies of NestJS the class this package
 * would ask for is not the app's, and asking ended the app as it started.
 */
function settingsOf(app: unknown): Settings | undefined {
  try {
    const { config, applicationConfig, container } = app as {
      config?: unknown;
      applicationConfig?: unknown;
      container?: { applicationConfig?: unknown };
    };
    for (const found of [config, applicationConfig, container?.applicationConfig]) {
      if (isObject(found) && typeof found.getGlobalFilters === 'function') {
        return found as unknown as Settings;
      }
    }
  } catch {
    // Not to be had: see where this is used.
  }
  return undefined;
}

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
function isServerError(exception: unknown, http: boolean): boolean {
  if (!isObject(exception)) return true;
  // What a microservice or a gateway throws to answer its client with an
  // error (RpcException, WsException): the app working, as a 4xx is.
  if (typeof exception.getError === 'function') return false;
  // An HttpException says so itself.
  if (typeof exception.getStatus === 'function') {
    const status = (exception.getStatus as () => unknown)();
    return !(isStatus(status) && status < 500);
  }
  // Other errors may carry a status of their own, as those made by the
  // `http-errors` package do (a body that is too large, JSON that does not
  // parse), and Nest answers an HTTP request by it. Only there: a handler
  // outside HTTP that fails with another service's 404 has failed (Nest
  // answers "Internal server error"), whatever status the error carries.
  if (!http) return true;
  const status = exception.statusCode;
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

/**
 * The caller's trace, when its request carries a `traceparent` header: the
 * error is reported as part of it. @catch.dev/core reads the header, and leaves
 * out anything that isn't one valid header. Node's own request object in Express,
 * and Fastify's, which hands on the same headers.
 */
function traceOf(request: any): Record<string, string> {
  const headers = isObject(request) ? request.headers : undefined;
  const header = isObject(headers) ? headers.traceparent : undefined;
  return typeof header === 'string' ? { traceparent: header } : {};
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

// The responses being watched, each with the exception it will be reported
// for. A request can come to a filter twice: when the answer to its exception
// could not be sent (a hook failed), the failure is a second exception for the
// same request. It is still one request, and what it ends with is the answer
// to the second.
const watched = new WeakMap<object, { exception: unknown; meta: Record<string, string> }>();

/**
 * Report the exception if the request ends as a server error. Decided when
 * the response is finished and not before: by then the status is the one the
 * client got, whoever wrote it and however long that took.
 */
function reportByTheAnswer(
  exception: unknown,
  response: unknown,
  meta: Record<string, string>,
): void {
  const raw = rawOf(response);
  if (!isObject(raw) || typeof raw.once !== 'function') {
    // Nothing that says how the request ends.
    if (isServerError(exception, true)) report(exception, meta);
    return;
  }
  const already = watched.get(raw);
  if (already) {
    already.exception = exception;
    return;
  }
  const request = { exception, meta };
  watched.set(raw, request);

  if (raw.headersSent === true) {
    // The response had begun before the error: a stream that failed
    // half-way. Whatever status it began with, the request failed.
    report(exception, meta);
    return;
  }
  if (raw.destroyed === true) {
    // The client went away while the request was being worked on, and the
    // response is closed already: it will not say so a second time. The work
    // failed all the same.
    if (isServerError(exception, true)) report(exception, meta);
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
        : isServerError(request.exception, true);
    if (serverError) report(request.exception, request.meta);
  };
  events.once('finish', ended);
  events.once('close', ended);
}

// Outside HTTP there is no response to tell one request from the next, but
// Nest makes something new for each message it hands to a handler, and every
// filter that is asked about a failure sees the same one (see `messageOf`).
// An exception is reported once for each message, whoever reports it and
// however long after the first: a filter of the app's own may report after
// an await. (Remembered for two turns of the event loop instead, such a
// filter's report came too late to be known, and every failure was reported
// twice; remembered by the exception, a string thrown was reported twice
// too.) An error object that the app keeps and throws for every message (a
// stored "could not connect") is reported for each message.
//
// The message and the exception, together: Nest calls every handler of an
// event with the same arguments, so the handlers of one event share its
// context, and each that fails has failed. Remembered by the message alone,
// the second handler's failure was taken for the first's.
const reportedMessages = new WeakMap<object, Set<unknown>>();

/**
 * What stands for one message outside HTTP: an object that Nest makes for
 * that message alone. For a microservice, the context of the message (a
 * TcpContext, a KafkaContext, gRPC's metadata), which is also what an
 * interceptor is given; for a GraphQL resolver, the `info` of that one field;
 * for anything else, the list of arguments the handler was called with.
 */
function messageOf(host: ArgumentsHost): object | undefined {
  try {
    const args: unknown = host.getArgs();
    if (!Array.isArray(args)) return undefined;
    const type: string = host.getType();
    const itsOwn = type === 'rpc' ? args[1] : type === 'graphql' ? args[3] : undefined;
    return isObject(itsOwn) ? itsOwn : args;
  } catch {
    return undefined;
  }
}

/**
 * Report an exception from an exception filter of your own.
 *
 * Nest gives an exception to one filter. One that a filter of yours answers
 * is not seen by `CatchGlobalExceptionFilter` when yours is bound to a
 * controller or a route (`@UseFilters()`), or is a global filter registered
 * after it. Call this from your filter's `catch`, before or after it answers:
 * the exception is reported if the request ends as a server error, exactly as
 * the filter in this package would report it, and once however many filters
 * call this for the same request or message.
 */
export function reportException(exception: unknown, host: ArgumentsHost): void {
  try {
    if (host.getType() !== 'http') {
      if (!isServerError(exception, false)) return;
      const message = messageOf(host);
      if (message) {
        const reported = reportedMessages.get(message);
        if (reported?.has(exception)) return;
        if (reported) reported.add(exception);
        else reportedMessages.set(message, new Set([exception]));
      }
      report(exception, {});
      return;
    }
    const http = host.switchToHttp();
    const request = http.getRequest();
    reportByTheAnswer(exception, http.getResponse(), {
      ...routeOf(request),
      ...traceOf(request),
    });
  } catch {
    // Reporting an error must not become one.
  }
}

// Where `@Catch()` keeps the exception types a filter was declared for
// (FILTER_CATCH_EXCEPTIONS in @nestjs/common, which does not export it).
const CATCHES = '__filterCatchExceptions__';

type Filter = { catch(exception: unknown, host: ArgumentsHost): unknown };

const isFilter = (value: unknown): value is Filter =>
  isObject(value) && typeof value.catch === 'function';

const metadataOf = (key: string, target: object): unknown =>
  (
    Reflect as unknown as { getMetadata?: (key: string, target: object) => unknown }
  ).getMetadata?.(key, target);

/**
 * The exception types a filter catches, as Nest reads them: those given to
 * `@Catch()`, and none (which means every exception) for a filter declared
 * with `@Catch()` alone or without it.
 */
function typesCaughtBy(filter: object): unknown[] {
  const declared = Object.getPrototypeOf(filter)?.constructor;
  const types = typeof declared === 'function' ? metadataOf(CATCHES, declared) : undefined;
  return Array.isArray(types) ? types : [];
}

/** Nest's own test for whether a filter is the one for an exception. */
const catches = (filter: object, exception: unknown): boolean => {
  const types = typesCaughtBy(filter);
  return (
    types.length === 0 ||
    types.some((type) => typeof type === 'function' && exception instanceof type)
  );
};

const nameOf = (filter: object): string =>
  Object.getPrototypeOf(filter)?.constructor?.name || 'A filter';

/**
 * An HttpException of another copy of @nestjs/common than the one this
 * package has loaded, as one of this copy's.
 *
 * Nest's filter tells an HttpException by `instanceof`. In an app that ends up
 * with two copies of NestJS (a linked package, a workspace that did not hoist),
 * the app's exceptions are instances of the other copy's class, and this
 * package's copy of the filter would answer every one of them, a 404 included,
 * with 500.
 */
function asOwn(exception: unknown): unknown {
  if (exception instanceof HttpException || !isObject(exception)) return exception;
  const { getStatus, getResponse } = exception;
  if (typeof getStatus !== 'function' || typeof getResponse !== 'function') return exception;
  try {
    // Another class of that name in what it inherits from: not just any object
    // with these two methods, which Nest answers as the unknown error it is.
    let foreign = false;
    for (
      let prototype = Object.getPrototypeOf(exception);
      prototype && !foreign;
      prototype = Object.getPrototypeOf(prototype)
    ) {
      foreign = prototype.constructor?.name === 'HttpException';
    }
    if (!foreign) return exception;
    const status = getStatus.call(exception);
    if (!isStatus(status)) return exception;
    return new HttpException(getResponse.call(exception), status, { cause: exception });
  } catch {
    return exception;
  }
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
  // The app's settings, which hold its global filters. From Nest for a filter
  // it creates, and from the app for one created with `new`.
  @Optional()
  @Inject(ApplicationConfig)
  private applicationConfig?: Settings;

  private standIn?: BaseExceptionFilter;
  private warnedOfTheOneInFront = false;

  /** Created by Nest (an `APP_FILTER` provider), which supplies what it needs. */
  constructor();
  /** For `app.useGlobalFilters()`: `new CatchGlobalExceptionFilter(app)`. */
  constructor(
    app: INestApplication | INestMicroservice | HttpServer,
    settings?: CatchSettings,
  );
  /** Without the app, as this class was first written. See `withoutAnAdapter`. */
  constructor(key?: string, version?: string, environment?: string, url?: string);
  // Gathered (`...given`), so that the class declares no parameters. NestJS 12
  // counts the ones a constructor declares and, finding nothing that says what
  // to inject for them, warns in the app's log at every start.
  constructor(...given: unknown[]) {
    super(adapterIn(given[0]));
    const [first, second, environment, url] = given;
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
    if (typeof first === 'string' || first === undefined) {
      init(first, text(second), text(environment), text(url));
      return;
    }
    const settings = isObject(second) ? (second as CatchSettings) : {};
    init(settings.key, settings.version, settings.environment, settings.url);
    // From whatever was given: an app, or a microservice. Where they are not
    // to be had (an adapter alone), the app's own filters cannot be looked at,
    // and this filter answers as Nest's own does.
    this.applicationConfig = settingsOf(first);
    if (!this.applicationConfig) return;
    // Nest tells a filter it created when the app is ready. This one looks
    // for itself: once the code that is setting the app up has had its turn,
    // and again when the server starts to listen (an app set up across several
    // awaits; one that never listens is one behind a serverless handler).
    setImmediate(() => this.onApplicationBootstrap());
    try {
      if (isApp(first)) {
        first.getHttpServer()?.once?.('listening', () => this.onApplicationBootstrap());
      }
    } catch {
      // Then the first look has to do.
    }
  }

  catch(exception: unknown, host: ArgumentsHost): unknown {
    const theirs = this.displaced(exception, host);

    if (host.getType() !== 'http') {
      // Not an HTTP request: a GraphQL resolver, say, or a microservice. There
      // Nest takes a filter that returns nothing as "not handled" and goes on
      // to answer (and log) the exception the way it does without this filter
      // (ExternalExceptionsHandler in @nestjs/core, RpcExceptionsHandler in
      // @nestjs/microservices). Not so for a WebSocket gateway, where any
      // filter counts as the answer: the README says not to bind this one to
      // a gateway.
      //
      // There is no status to go by out here. What a filter of the app's own
      // answers that was declared for this kind of exception is the app
      // answering, as a 4xx is, and is left to it (`reportException`). A
      // filter that catches everything says nothing about this exception: it
      // is reported for what was thrown, as it is when Nest answers it.
      if (theirs && typesCaughtBy(theirs).length > 0) return theirs.catch(exception, host);
      reportException(exception, host);
      return theirs ? theirs.catch(exception, host) : undefined;
    }

    reportException(exception, host);
    // A filter of the app's own that Nest would have given this exception to.
    if (theirs) return theirs.catch(exception, host);

    // Nest's own filter answers. If it throws (an adapter can, for a body it
    // cannot send), so it does without this filter, and Nest takes it from
    // there.
    const answered = asOwn(exception);
    if (this.applicationRef ?? this.httpAdapterHost?.httpAdapter) {
      return super.catch(answered, host);
    }
    return this.withoutAnAdapter().catch(answered, host);
  }

  /**
   * The global filter of the app's own that Nest would have given this
   * exception to, had this filter not been registered after it.
   *
   * Nest keeps the global filters in the order they were registered and asks
   * them last to first: the first that catches the exception gets it. This
   * filter catches every exception, so the ones registered before it are never
   * asked. They are asked here instead, the same way.
   */
  private displaced(exception: unknown, host: ArgumentsHost): Filter | undefined {
    try {
      // (If Nest ever keeps what `@Catch()` is given somewhere else, this
      // class would not carry it here either: then nothing is handed on.)
      if (!Array.isArray(metadataOf(CATCHES, CatchGlobalExceptionFilter))) return undefined;
      const filters = this.globalFilters();
      const mine = filters.lastIndexOf(this);
      // Not among them: bound to a controller or a route (`@UseFilters()`),
      // where Nest asks it before every global filter. All of them were
      // displaced, if they are the ones Nest would have gone on to ask.
      if (mine < 0 && !this.globalFiltersComeNext(host)) return undefined;
      const from = mine < 0 ? filters.length - 1 : mine - 1;
      for (let at = from; at >= 0; at--) {
        const filter = filters[at];
        if (filter !== this && isFilter(filter) && catches(filter, exception)) return filter;
      }
    } catch {
      // Then this filter answers, as Nest's own does.
    }
    return undefined;
  }

  private globalFilters(): unknown[] {
    const filters = this.applicationConfig?.getGlobalFilters();
    return Array.isArray(filters) ? filters : [];
  }

  /**
   * For this filter where it is not one of the global filters it knows of:
   * whether those are the ones Nest goes on to ask after it.
   *
   * For an HTTP request and a GraphQL resolver they are. A WebSocket gateway
   * is given no global filters at all. A microservice has global filters of
   * its own, unless it was connected to an app and told to share the app's
   * (`inheritAppConfig`), and nothing in here says which. Without an HTTP
   * adapter there is no app it could be connected to: the filters known here
   * are the microservice's. With one they are the HTTP app's, and handed a
   * microservice's exception, a filter written for HTTP fails
   * (`response.status is not a function`; with NestJS 10 the process ended
   * over it). Then nothing is handed on.
   */
  private globalFiltersComeNext(host: ArgumentsHost): boolean {
    const type: string = host.getType();
    if (type === 'ws') return false;
    if (type === 'rpc') return !(this.applicationRef ?? this.httpAdapterHost?.httpAdapter);
    return true;
  }

  /**
   * Called when the app is ready. A global filter that catches everything and
   * was registered after this one is given every exception: this one is never
   * called, and reports nothing. That is said once in the app's log, because
   * nothing else would show it.
   */
  onApplicationBootstrap(): void {
    try {
      if (this.warnedOfTheOneInFront) return;
      const filters = this.globalFilters();
      const mine = filters.lastIndexOf(this);
      if (mine < 0) return;
      const after = filters.slice(mine + 1);
      // Another of this package's own, registered later, sees what this one
      // does not.
      if (after.some((filter) => filter instanceof CatchGlobalExceptionFilter)) return;
      const inFront = after.find(
        (filter): filter is Filter => isFilter(filter) && typesCaughtBy(filter).length === 0,
      );
      if (!inFront) return;
      this.warnedOfTheOneInFront = true;
      const theirs = nameOf(inFront);
      new Logger('CatchGlobalExceptionFilter').warn(
        `${theirs} was registered after this filter and catches every exception, ` +
          'so this filter is never called: nothing is reported unless ' +
          `${theirs} calls reportException(exception, host). Or register this ` +
          'one last: app.useGlobalFilters(new CatchGlobalExceptionFilter(app)), ' +
          'after your own.',
      );
    } catch {
      // Nothing to say, then.
    }
  }

  /**
   * The filter was created with `new` and not given the app, so Nest's own
   * filter has nothing to answer through. It is given a stand-in that writes
   * the answer itself. The answer is still what Nest decided; how it is
   * written can differ from the real adapter in details (the headers of a
   * route that had set its own Content-Type, and a warning the adapters log),
   * which is why this is said once in the app's log.
   */
  private withoutAnAdapter(): BaseExceptionFilter {
    if (!this.standIn) {
      this.standIn = new BaseExceptionFilter(standInAdapter as unknown as HttpServer);
      new Logger('CatchGlobalExceptionFilter').warn(
        'Has no HTTP adapter to answer through, so error responses are written ' +
          'by @catch.dev/nest itself. Give it the app: ' +
          'app.useGlobalFilters(new CatchGlobalExceptionFilter(app)). (If it is ' +
          'registered with APP_FILTER, the app has a second copy of @nestjs/core ' +
          'beside @catch.dev/nest, and Nest cannot hand it the adapter.)',
      );
    }
    return this.standIn;
  }
}
