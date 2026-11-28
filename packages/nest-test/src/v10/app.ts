import { NestFactory } from '@nestjs/core';
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpException,
  HttpStatus,
  Module,
  NotFoundException,
  Res,
} from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';

// The text of an error the app never meant to show anyone.
export const SECRET_ERROR_TEXT =
  'connect ECONNREFUSED 10.0.0.5:5432 (password=hunter2)';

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

  // A response that fails after it has begun.
  @Get('/late')
  getLate(@Res() reply: { raw: { write(chunk: string): void } }) {
    reply.raw.write('first half');
    throw new Error('failed half-way');
  }
}

@Module({
  controllers: [AppController],
})
export class AppModule {}

/**
 * The app, ready for requests but not listening on any port. With `filter`
 * false it is plain Nest, to compare answers against.
 */
async function bootstrap(filter = true): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter(),
    { logger: false },
  );
  if (filter) app.useGlobalFilters(new CatchGlobalExceptionFilter('test-key'));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

export default bootstrap;
