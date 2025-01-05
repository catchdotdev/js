import { Request, Response, NextFunction } from "express";
import { install, log } from "@tinycatch/shared-backend";

export class TinyCatch {
  constructor(private readonly key?: string) {
    install(key, "0.0.1", "development", "http://localhost:4000");
  }

  errorHandler(
    err: any,
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    log(err.message, "", "", "", { stack: err.stack });
    next();
  }
}
