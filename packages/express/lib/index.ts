import { Request, Response, NextFunction } from "express";
import { init, log, identify } from "@tinycatch/core";

export class TinyCatch {
  static init = init;

  // In expressjs, we use res.locals to store the userId and meta.
  // This is automatically cleared after the request is completed.
  static identify(res: Response, userId: string): void {
    res.locals.tinycatch = {
      userId,
    };
    identify(userId);
  }

  static errorHandler(
    err: any,
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    const userId = res?.locals?.tinycatch?.userId;
    log(err.message, "", 0, 0, err, { userId });
    next(err);
  }
}
