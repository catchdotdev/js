import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  INestApplication,
} from '@nestjs/common';
import { init, log } from '@catch.dev/core';

@Catch()
export class CatchGlobalExceptionFilter implements ExceptionFilter {
  constructor(
    key?: string,
    version?: string,
    environment?: string,
    url?: string,
  ) {
    init(key, version, environment, url);
  }

  catch(exception: any, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest();
    const status =
      exception instanceof HttpException ? exception.getStatus() : 500;
    const errorResponse = {
      timestamp: new Date().toISOString(),
      path: request.url,
      method: request.method,
      message: exception.message || 'Internal server error',
    };
    log(
      exception.message,
      exception.source || '',
      exception.line || 0,
      exception.column || 0,
      exception,
      { stack: exception.stack || '' },
    );
    response.status(status).json(errorResponse);
  }
}
