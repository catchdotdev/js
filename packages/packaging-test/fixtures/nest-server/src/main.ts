// A NestJS app as `nest new` lays one out, listening on a port of its own. Node
// runs what tsc makes of it; Bun runs that, or this file as it is. It reports
// to the address in SINK, takes its HTTP platform from PLATFORM, and says on
// its first line which port it listens on.
import 'reflect-metadata';
import { Controller, Get, Module, NotFoundException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';

@Controller()
class OrdersController {
  @Get('/orders/:id')
  order() {
    throw new Error('the orders lookup failed');
  }

  // The app saying no: not an error to report.
  @Get('/invoices/:id')
  invoice() {
    throw new NotFoundException('No such invoice');
  }

  // A crash outside any request, after this one has been answered.
  @Get('/crash')
  crash() {
    setTimeout(() => {
      throw new Error('the server crashed');
    }, 50);
    return { crashing: true };
  }
}

@Module({ controllers: [OrdersController] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(
    AppModule,
    process.env.PLATFORM === 'fastify' ? new FastifyAdapter() : new ExpressAdapter(),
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
  await app.listen(0, '127.0.0.1');
  console.log(`listening on ${app.getHttpServer().address().port}`);
}

bootstrap();
