import { createRequire } from 'node:module';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import * as nest from '@nestjs/common';
import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  Controller,
  ExceptionFilter,
  ForbiddenException,
  Get,
  Header,
  HttpException,
  HttpStatus,
  INestApplication,
  MiddlewareConsumer,
  Module,
  NestModule,
  NotFoundException,
  Res,
  Type,
  UseFilters,
} from '@nestjs/common';
import {
  ClientProxyFactory,
  EventPattern,
  MessagePattern,
  RpcException,
  Transport,
} from '@nestjs/microservices';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { firstValueFrom, from, lastValueFrom, throwError, timeout } from 'rxjs';
import { CatchGlobalExceptionFilter, reportException } from '@catch.dev/nest';

// The text of an error the app never meant to show anyone.
export const SECRET_ERROR_TEXT =
  'connect ECONNREFUSED 10.0.0.5:5432 (password=hunter2)';

/**
 * An error as the `http-errors` package makes them: what body parsers and
 * static-file middleware throw. `expose` says whether the message is meant for
 * the client.
 */
function httpError(status: number, message: string, expose: boolean): Error {
  return Object.assign(new Error(message), { status, statusCode: status, expose });
}

/** Answer from a filter, on either platform. */
function answer(host: ArgumentsHost, status: number, body: unknown): void {
  const response = host.switchToHttp().getResponse();
  if (typeof response.code === 'function') response.code(status).send(body);
  else response.status(status).json(body);
}

// Exception filters of the app's own, as apps have them.

/** An error of the app's, which it answers itself. */
export class PaymentDeclined extends Error {}

/** For one kind of exception. */
@Catch(PaymentDeclined)
export class PaymentFilter implements ExceptionFilter {
  catch(_exception: PaymentDeclined, host: ArgumentsHost) {
    answer(host, 402, { error: 'payment declined' });
  }
}

/** For every exception: the app's own shape for an error. */
@Catch()
export class EnvelopeFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    answer(host, status, { ok: false, status });
  }
}

/** Bound to one route. Nest asks it before any global filter. */
@Catch()
class MaintenanceFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost) {
    answer(host, 503, { error: 'down for maintenance' });
  }
}

/** The same, telling catch.dev about what it answers. */
@Catch()
class ReportingMaintenanceFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    reportException(exception, host);
    answer(host, 503, { error: 'down for maintenance' });
  }
}

@Controller()
export class AppController {
  @Get('/pay')
  getPay() {
    throw new PaymentDeclined('card expired');
  }

  @Get('/maintenance')
  @UseFilters(MaintenanceFilter)
  getMaintenance() {
    throw new Error('the upgrade is still running');
  }

  @Get('/maintenance-reported/:part')
  @UseFilters(ReportingMaintenanceFilter)
  getMaintenanceReported() {
    throw new Error('the upgrade is still running');
  }

  // Work that fails after the client has stopped waiting for it.
  @Get('/slow-failure')
  async getSlowFailure() {
    await new Promise((resolve) => setTimeout(resolve, 150));
    throw new Error('the database timed out');
  }

  @Get('/slow-missing')
  async getSlowMissing() {
    await new Promise((resolve) => setTimeout(resolve, 150));
    throw new NotFoundException('gone by the time it was looked for');
  }

  @Get('/fake-error')
  getFakeError() {
    throw new HttpException(
      'INTERNAL_SERVER_ERROR',
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
  }

  @Get('/boom')
  getBoom() {
    throw new Error(SECRET_ERROR_TEXT);
  }

  @Get('/missing')
  getMissing() {
    throw new NotFoundException('No such thing');
  }

  @Get('/invalid')
  getInvalid() {
    throw new BadRequestException({
      statusCode: 400,
      message: ['email must be an email'],
      error: 'Bad Request',
    });
  }

  @Get('/thrown-string')
  getThrownString() {
    throw 'not an error object';
  }

  @Get('/users/:id')
  getUser() {
    throw new Error('lookup failed');
  }

  // A route that answers with something other than JSON, and turns a request
  // down. Nest sets the header before the handler runs.
  @Get('/metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  getMetrics() {
    throw new ForbiddenException('scrapers only');
  }

  @Get('/export.csv')
  @Header('Content-Type', 'text/csv')
  getExport() {
    throw new Error(SECRET_ERROR_TEXT);
  }

  // Statuses below 400 thrown as exceptions: unusual, and legal.
  @Get('/not-modified')
  getNotModified() {
    throw new HttpException('Not Modified', HttpStatus.NOT_MODIFIED);
  }

  @Get('/moved')
  getMoved() {
    throw new HttpException({ url: '/login' }, HttpStatus.FOUND);
  }

  @Get('/reset-content')
  getResetContent() {
    throw new HttpException('Reset Content', HttpStatus.RESET_CONTENT);
  }

  // Errors that are not Nest's own but carry a status. What Nest makes of them
  // differs between its versions: 11 and 12 hide messages that 10 shows.
  @Get('/carries-a-status')
  getCarriesAStatus() {
    throw Object.assign(
      new Error('Access Denied (RequestId: 4F2A, bucket: internal-invoices)'),
      { statusCode: 403 },
    );
  }

  @Get('/carries-a-503')
  getCarriesA503() {
    throw Object.assign(new Error(SECRET_ERROR_TEXT), { statusCode: 503 });
  }

  @Get('/upstream-refused')
  getUpstreamRefused() {
    throw httpError(502, SECRET_ERROR_TEXT, false);
  }

  @Get('/file-missing')
  getFileMissing() {
    throw httpError(
      404,
      "ENOENT: no such file or directory, stat '/srv/app/private/a.txt'",
      false,
    );
  }

  @Get('/too-large')
  getTooLarge() {
    throw httpError(413, 'request entity too large', true);
  }

  @Get('/with-error-code')
  getWithErrorCode() {
    throw new HttpException('Order is locked', HttpStatus.CONFLICT, {
      errorCode: 'ORDER_LOCKED',
    } as never);
  }

  @Get('/thrown-object-200')
  getThrownObject200() {
    throw { statusCode: 200, message: 'not an error at all' };
  }

  @Get('/thrown-object-422')
  getThrownObject422() {
    throw { statusCode: 422, message: 'cannot be processed' };
  }

  // An exception Nest (11 and later) answers without logging it.
  @Get('/intrinsic')
  getIntrinsic() {
    const Intrinsic = (nest as { IntrinsicException?: new (message: string) => Error })
      .IntrinsicException;
    throw Intrinsic ? new Intrinsic('not for the log') : new Error('not for the log');
  }

  @Get('/behind-middleware')
  getBehindMiddleware() {
    return 'never reached';
  }

  // A response that fails after it has begun.
  @Get('/late')
  getLate(@Res() response: any) {
    (response.raw ?? response).write('first half');
    throw new Error('failed half-way');
  }
}

@Module({
  controllers: [AppController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(() => {
        throw new Error('thrown in middleware');
      })
      .forRoutes('/behind-middleware');
  }
}

/** The same app with no middleware: see `middlewareLoads`. */
@Module({
  controllers: [AppController],
})
export class AppModuleWithoutMiddleware {}

export type Platform = 'fastify' | 'express';

/**
 * Whether the platform's middleware support can be loaded in this test run.
 *
 * On Fastify, Nest loads @fastify/middie when an app has middleware. The one
 * that goes with NestJS 11 and 12 requires an ES-module-only package, which
 * Node can do and Jest cannot. There the app is built without middleware, and
 * the test for an error thrown in middleware is skipped, by name.
 */
export function middlewareLoads(platform: Platform): boolean {
  if (platform === 'express') return true;
  try {
    createRequire(import.meta.url)('@fastify/middie');
    return true;
  } catch {
    return false;
  }
}

/**
 * How the filter is put into the app:
 * - `plain`: not at all. What Nest answers on its own, to compare against.
 * - `app`: `app.useGlobalFilters(new CatchGlobalExceptionFilter(app))`.
 * - `adapter`: the same, given only `app.getHttpAdapter()`.
 * - `provider`: an `APP_FILTER` provider in a module, created by Nest.
 * - `bare`: `new CatchGlobalExceptionFilter(key)`, with neither.
 */
export type Style = 'plain' | 'app' | 'adapter' | 'provider' | 'bare';

/**
 * Global filters of the app's own, beside this package's:
 * - `filters`: one for one kind of exception, or that one and one for all.
 * - `as`: how the app registers them.
 * - `ours`: whether this package's filter is registered before or after them.
 */
export type Own = {
  filters: 'for-one-kind' | 'for-all';
  as: 'provider' | 'global';
  ours: 'first' | 'last';
};

const ownFilters = (own: Own): Type<ExceptionFilter>[] =>
  // The one for everything first, as an app has it: Nest asks the last first.
  own.filters === 'for-all' ? [EnvelopeFilter, PaymentFilter] : [PaymentFilter];

/** A module around the app's, with global filters as providers, in this order. */
function withProviders(base: Type<unknown>, filters: Type<unknown>[]): Type<unknown> {
  @Module({
    imports: [base],
    providers: filters.map((useClass) => ({ provide: APP_FILTER, useClass })),
  })
  class WithFilters {}
  return WithFilters;
}

/** How often the slow hook of an app has run (see `slowHook` below). */
export const hookRuns = new WeakMap<INestApplication, { count: number }>();

/**
 * The app, ready for requests.
 *
 * With `slowHook`, a Fastify app gets an `onSend` hook that takes 20 ms, as a
 * session store or a compression plugin does: a reply is then still on its
 * way a turn of the event loop after it was sent.
 *
 * With `own`, the app has global exception filters of its own.
 */
async function bootstrap(
  style: Style = 'app',
  platform: Platform = 'fastify',
  {
    slowHook = false,
    own,
    acrossTurns = false,
  }: {
    slowHook?: boolean;
    own?: Own;
    /** Set up in more than one turn of the event loop, as an app with awaits in its `main` is. */
    acrossTurns?: boolean;
  } = {},
): Promise<INestApplication> {
  const base: Type<unknown> = middlewareLoads(platform)
    ? AppModule
    : AppModuleWithoutMiddleware;

  // The filters Nest creates, in the order they are registered.
  const providers: Type<unknown>[] = own?.as === 'provider' ? ownFilters(own) : [];
  if (style === 'provider') {
    if (own?.ours === 'last') providers.push(CatchGlobalExceptionFilter);
    else providers.unshift(CatchGlobalExceptionFilter);
  }
  const app = await NestFactory.create(
    providers.length > 0 ? withProviders(base, providers) : base,
    platform === 'fastify' ? new FastifyAdapter() : new ExpressAdapter(),
    { logger: false },
  );

  // And the ones made with `new`, which Nest asks before any of those.
  const ours = () => {
    if (style === 'app') {
      app.useGlobalFilters(new CatchGlobalExceptionFilter(app, { key: 'test-key' }));
    } else if (style === 'adapter') {
      app.useGlobalFilters(
        new CatchGlobalExceptionFilter(app.getHttpAdapter(), { key: 'test-key' }),
      );
    } else if (style === 'bare') {
      app.useGlobalFilters(new CatchGlobalExceptionFilter('test-key'));
    }
  };
  const theirs = () => {
    if (own?.as === 'global') {
      app.useGlobalFilters(...ownFilters(own).map((Filter) => new Filter()));
    }
  };
  const aTurn = async () => {
    if (!acrossTurns) return;
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  if (own?.ours === 'first') {
    ours();
    await aTurn();
    theirs();
  } else {
    theirs();
    await aTurn();
    ours();
  }

  if (slowHook && platform === 'fastify') {
    const runs = { count: 0 };
    hookRuns.set(app, runs);
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onSend', async (_request: unknown, _reply: unknown, payload: unknown) => {
        runs.count += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return payload;
      });
  }
  await app.init();
  if (platform === 'fastify') {
    await app.getHttpAdapter().getInstance().ready();
  }
  return app;
}

export default bootstrap;

// A microservice, by itself or beside an HTTP app.

/** For one kind of exception, in a microservice: the client is told which. */
@Catch(PaymentDeclined)
class RpcPaymentFilter implements ExceptionFilter {
  catch() {
    return throwError(() => ({ code: 'PAYMENT_DECLINED' }));
  }
}

/** For every exception, in a microservice: the app's own shape for an error. */
@Catch()
class RpcEnvelopeFilter implements ExceptionFilter {
  catch(exception: unknown) {
    return throwError(() => ({
      ok: false,
      onPurpose: exception instanceof RpcException,
    }));
  }
}

/** The same, and it reports what it answers, as the README asks of such a filter. */
@Catch()
class RpcReportingEnvelopeFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    reportException(exception, host);
    return throwError(() => ({ ok: false }));
  }
}

/** The same, answering once something else is done (its own log, say): it reports after an await. */
@Catch()
class RpcReportingLaterFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    return from(
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        reportException(exception, host);
        throw { ok: false };
      })(),
    );
  }
}

/**
 * A microservice's handlers, as a controller. With `bound`, this package's
 * filter is bound to it (`@UseFilters()`), as it would be to an HTTP one.
 */
function handlers(bound: boolean): Type<unknown> {
  // A failure the app keeps, and throws for every message that needs what failed.
  const stored = new Error('could not connect');

  @Controller()
  class Handlers {
    @MessagePattern('stored')
    storedFailure() {
      throw stored;
    }

    @MessagePattern('fine')
    fine() {
      return 'fine';
    }

    @MessagePattern('boom')
    boom() {
      throw new Error('the handler failed');
    }

    // What a microservice throws to answer its client with an error.
    @MessagePattern('declined')
    declined() {
      throw new RpcException('declined');
    }

    @MessagePattern('pay')
    pay() {
      throw new PaymentDeclined('card expired');
    }

    // What an HTTP client throws for another service's 404.
    @MessagePattern('upstream')
    upstream() {
      throw Object.assign(new Error('Request failed with status code 404'), {
        status: 404,
        statusCode: 404,
      });
    }

    // Something that is no error, thrown.
    @MessagePattern('text')
    text() {
      throw 'the handler failed, in words';
    }

    // Two handlers of one event, which Nest calls one after the other, with
    // the same arguments.
    @EventPattern('order_placed')
    charge() {
      throw new Error('the first handler of the event failed');
    }

    @EventPattern('order_placed')
    ship() {
      throw new Error('the second handler of the event failed');
    }
  }
  if (bound) UseFilters(CatchGlobalExceptionFilter)(Handlers);
  return Handlers;
}

export const PATTERNS = ['fine', 'boom', 'declined', 'pay', 'upstream', 'text'];

/**
 * - `beside`: whether the microservice is by itself (`createMicroservice`), or
 *   connected to an HTTP app (`connectMicroservice`), and then whether it
 *   shares the app's global filters (`inheritAppConfig`).
 * - `ours`: this package's filter as a global one, registered after the app's
 *   own; bound to the controller; or not there (what Nest does by itself).
 * - `own`: global filters of the app's own, for microservices: one for one kind
 *   of exception, and one for everything in front of it; or one for everything
 *   that reports what it answers with `reportException`, at once or after an
 *   await.
 */
export type RpcSetUp = {
  beside: 'nothing' | 'http' | 'http, sharing its filters';
  ours: 'global' | 'bound' | 'none';
  own?: 'for-one-kind' | 'for-all' | 'for-all, reporting' | 'for-all, reporting later';
};

export type Answer = { ok: unknown } | { error: unknown } | 'no answer';

export type Rpc = {
  /** Send a message to a handler, and say what came back. */
  send(pattern: string): Promise<Answer>;
  /** Send an event, to which nothing comes back. */
  emit(pattern: string): Promise<void>;
  close(): Promise<void>;
};

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function bootstrapRpc({ beside, ours, own }: RpcSetUp): Promise<Rpc> {
  @Module({ controllers: [handlers(ours === 'bound')] })
  class RpcModule {}

  const tcp = {
    transport: Transport.TCP as const,
    options: { host: '127.0.0.1', port: await freePort() },
  };
  // The one for everything first, as an app has it: Nest asks the last first.
  const theirs = (): ExceptionFilter[] =>
    own === 'for-all'
      ? [new RpcEnvelopeFilter(), new RpcPaymentFilter()]
      : own === 'for-one-kind'
        ? [new RpcPaymentFilter()]
        : own === 'for-all, reporting'
          ? [new RpcReportingEnvelopeFilter()]
          : own === 'for-all, reporting later'
            ? [new RpcReportingLaterFilter()]
            : [];

  let running: { close(): Promise<void> };
  if (beside === 'nothing') {
    const microservice = await NestFactory.createMicroservice(RpcModule, {
      ...tcp,
      logger: false,
    });
    microservice.useGlobalFilters(...theirs());
    if (ours === 'global') {
      microservice.useGlobalFilters(
        new CatchGlobalExceptionFilter(microservice, { key: 'test-key' }),
      );
    }
    await microservice.listen();
    running = microservice;
  } else {
    const app = await NestFactory.create(RpcModule, new ExpressAdapter(), { logger: false });
    const sharing = beside === 'http, sharing its filters';
    // An app that keeps its microservice's filters apart has one for HTTP,
    // which knows nothing of microservices.
    app.useGlobalFilters(...(sharing ? theirs() : [new EnvelopeFilter()]));
    if (ours === 'global') {
      app.useGlobalFilters(new CatchGlobalExceptionFilter(app, { key: 'test-key' }));
    }
    app.connectMicroservice(tcp, { inheritAppConfig: sharing });
    await app.startAllMicroservices();
    await app.init();
    running = app;
  }

  const client = ClientProxyFactory.create(tcp);
  await client.connect();
  return {
    send: (pattern) =>
      firstValueFrom(client.send(pattern, {}).pipe(timeout(1500))).then(
        (ok): Answer => ({ ok }),
        (error): Answer =>
          error?.name === 'TimeoutError' ? 'no answer' : { error },
      ),
    emit: async (pattern) => {
      await lastValueFrom(client.emit(pattern, {}), { defaultValue: undefined });
    },
    close: async () => {
      await client.close();
      await running.close();
    },
  };
}
