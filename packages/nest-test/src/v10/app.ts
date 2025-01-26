import { NestFactory } from '@nestjs/core';
import {
  Module,
  Controller,
  Get,
  Req,
  Res,
  Injectable,
  NestModule,
  MiddlewareConsumer,
  RequestMethod,
} from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { FastifyRequest, FastifyReply } from 'fastify';
import { TinyCatchGlobalExceptionFilter } from '@tinycatch/nest';

// ---------------------
// Controller
// ---------------------

@Controller()
export class AppController {
  @Get('/fake-error')
  async getFakeError() {
    // Simulate an error by throwing it
    // throw new Error('This is a test error!');
    throw new HttpException('INTERNAL_SERVER_ERROR', HttpStatus.INTERNAL_SERVER_ERROR);
  }
}

// ---------------------
// Application Module
// ---------------------

@Module({
  controllers: [AppController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
  }
}

// ---------------------
// Bootstrap Function
// ---------------------
import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  INestApplication,
} from "@nestjs/common";
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: any, host: ArgumentsHost) {
    console.log('kkkkkk')
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    // Get status code and message
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? exception.message
        : 'Internal server error';

    // Create error response object
    const errorResponse = {
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      message: message,
      stack: exception.stack,
      // Optional: include more error details
      name: exception.name,
      details: exception.response?.message || exception.message,
    };

    // Log the full error details to console
    console.error(exception.stack);

    // Remove stack trace from response in production
    if (process.env.NODE_ENV === 'production') {
      delete errorResponse.stack;
    }

    // response.status(status).json(errorResponse);
  }
}

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
  app.useGlobalFilters(
    new TinyCatchGlobalExceptionFilter(),
  );
  const PORT = process.env.PORT || 3000;
  await app.listen(PORT, '0.0.0.0');
  return app;
}

export default bootstrap;
