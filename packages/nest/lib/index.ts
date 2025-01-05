import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  INestApplication,
} from "@nestjs/common";
import { install, log } from "@tinycatch/shared-backend";

@Catch()
export class TinyCatchGlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly key?: string) {
    // TODO: Install to listen to global errors?
    install(key, "0.0.1", "development");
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
      message: exception.message || "Internal server error",
    };

    // Log or report the error
    // if (this.logger) {
    //   this.logger(exception);
    // } else {
    //   console.error("Unhandled exception:", exception);
    // }

    // response.status(status).json(errorResponse);
    log(exception.message, "", "", "", { stack: exception.stack });

    // Ensure that this passes through to the global exception filter.
  }
}
