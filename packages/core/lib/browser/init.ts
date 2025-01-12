export const init = (log, logActivity) => {
  // Register error handlers to send events to the server.
  window.onerror = (arg1, arg2, arg3, arg4, arg5) => {
    if (process.env.TC_LOG_ENABLED) {
      console.log("window.onerror", arg1, arg2, arg3, arg4, arg5);
    }
    log(arg1, arg2, arg3, arg4, arg5);
  };
  window.addEventListener("unhandledrejection", (event) => {
    if (process.env.TC_LOG_ENABLED) {
      console.log("window.unhandledrejection", event);
    }
    const { message, stack } = event.reason;
    log(message, "", undefined, undefined, {
      name: "",
      stack,
      message: "",
    });
  });

  // For DAU, HAU, WAU, MAU, etc. Send a ping every 5 minutes.
  document.addEventListener("click", logActivity);
  document.addEventListener("keydown", logActivity);
  document.addEventListener("touchstart", logActivity);
};
