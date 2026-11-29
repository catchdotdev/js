import { createRequire } from 'node:module';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import * as nest from '@nestjs/common';
import {
  BadRequestException,
  Controller,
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
} from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';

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

@Controller()
export class AppController {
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
 * - `adapter`: `app.useGlobalFilters(new CatchGlobalExceptionFilter(app.getHttpAdapter()))`.
 * - `provider`: an `APP_FILTER` provider in a module, created by Nest.
 * - `bare`: `new CatchGlobalExceptionFilter(key)`, with no adapter.
 */
export type Style = 'plain' | 'adapter' | 'provider' | 'bare';

/** The same module with the filter registered as a provider. */
function withProvider(base: Type<unknown>): Type<unknown> {
  @Module({
    imports: [base],
    providers: [{ provide: APP_FILTER, useClass: CatchGlobalExceptionFilter }],
  })
  class WithFilter {}
  return WithFilter;
}

/** How often the slow hook of an app has run (see `slowHook` below). */
export const hookRuns = new WeakMap<INestApplication, { count: number }>();

/**
 * The app, ready for requests.
 *
 * With `slowHook`, a Fastify app gets an `onSend` hook that takes 20 ms, as a
 * session store or a compression plugin does: a reply is then still on its
 * way a turn of the event loop after it was sent.
 */
async function bootstrap(
  style: Style = 'adapter',
  platform: Platform = 'fastify',
  { slowHook = false }: { slowHook?: boolean } = {},
): Promise<INestApplication> {
  const base: Type<unknown> = middlewareLoads(platform)
    ? AppModule
    : AppModuleWithoutMiddleware;
  const app = await NestFactory.create(
    style === 'provider' ? withProvider(base) : base,
    platform === 'fastify' ? new FastifyAdapter() : new ExpressAdapter(),
    { logger: false },
  );
  if (style === 'adapter') {
    app.useGlobalFilters(
      new CatchGlobalExceptionFilter(app.getHttpAdapter(), { key: 'test-key' }),
    );
  } else if (style === 'bare') {
    app.useGlobalFilters(new CatchGlobalExceptionFilter('test-key'));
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
