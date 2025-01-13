export const init = (log, logActivity) => {
  // Register error handlers to send events to the server.
  process.on("uncaughtException", (err: Error) => {
    log(err.message, "", "", "", { stack: err.stack });
  });
  process.on("unhandledRejection", (reason: any) => {
    const { message, stack } = reason || {};
    log(message || "Unhandled rejection", "", "", "", { stack });
  });

  // For DAU, HAU, WAU, MAU, etc. Send a ping every 5 minutes.
  // TODO
  // document.addEventListener("click", logActivity);
  // document.addEventListener("keydown", logActivity);
  // document.addEventListener("touchstart", logActivity);
};
