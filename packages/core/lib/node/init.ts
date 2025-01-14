import type { LogFunction, LogActivityFunction } from "../log";

export const init = (log: LogFunction, logActivity: LogActivityFunction) => {
  // Register error handlers to send events to the server.
  process.on("uncaughtException", (err: Error) => {
    log(err.message, "", undefined, undefined, {
      name: "",
      stack: err.stack,
      message: "",
    });
  });
  process.on("unhandledRejection", (reason: any) => {
    const { message, stack } = reason || {};
    log(message || "Unhandled rejection", "", undefined, undefined, {
      name: "",
      stack,
      message: "",
    });
  });

  // We don't use logActivity on the server. We instead use the "identify" function to logActivity.
};
