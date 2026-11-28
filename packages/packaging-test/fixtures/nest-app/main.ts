// A NestJS app as `nest new` sets one up: TypeScript compiled to CommonJS.
import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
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
    new CatchGlobalExceptionFilter('test-key', '1.0.0', 'test', process.env.SINK),
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const response = await app.inject({ method: 'GET', url: '/boom' });
  // The report is sent without holding the response up: give it a moment.
  await new Promise((resolve) => setTimeout(resolve, 500));
  console.log(
    JSON.stringify({ status: response.statusCode, body: response.json() }),
  );
  await app.close();
  process.exit(0);
}

main();
