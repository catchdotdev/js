import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  INestApplication,
} from "@nestjs/common";
import { init, log } from "@tinycatch/core";

@Catch()
export class TinyCatchGlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly key?: string) {
    init(key, "0.0.1", "development");
  }

  catch(exception: any, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest();
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const errorResponse = {
      timestamp: new Date().toISOString(),
      path: request.url,
      method: request.method,
      message: exception.message || "Internal server error",
    };
    log(exception.message, "", 0, 0, exception, { userId: 0 });
    response.status(status).json(errorResponse);
  }
}
