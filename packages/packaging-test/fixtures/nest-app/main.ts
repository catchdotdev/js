// A NestJS app as `nest new` sets one up: TypeScript compiled to CommonJS.
import 'reflect-metadata';
import { createRequire } from 'node:module';
import { Controller, Get, Module, NotFoundException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';

@Controller()
class AppController {
  @Get('/boom')
  boom() {
    throw new Error('thrown in a CommonJS Nest app');
  }

  @Get('/missing')
  missing() {
    throw new NotFoundException('No such thing');
  }
}

@Module({ controllers: [AppController] })
class AppModule {}

async function main() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter(),
    { logger: false },
  );
  app.useGlobalFilters(
    new CatchGlobalExceptionFilter(app, {
      key: 'test-key',
      version: '1.0.0',
      environment: 'test',
      url: process.env.SINK,
    }),
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const response = await app.inject({ method: 'GET', url: '/boom' });
  const missing = await app.inject({ method: 'GET', url: '/missing' });
  // The report is sent without holding the response up: give it a moment.
  await new Promise((resolve) => setTimeout(resolve, 500));
  // Whether the filter's NestJS is the app's own: an installed package has no
  // other, and a second test gives it one.
  const forTheFilter = createRequire(require.resolve('@catch.dev/nest'));
  console.log(
    JSON.stringify({
      oneNest:
        forTheFilter.resolve('@nestjs/common') ===
          require.resolve('@nestjs/common') &&
        forTheFilter.resolve('@nestjs/core') === require.resolve('@nestjs/core'),
      status: response.statusCode,
      body: response.json(),
      missing: missing.statusCode,
    }),
  );
  await app.close();
  process.exit(0);
}

main();
