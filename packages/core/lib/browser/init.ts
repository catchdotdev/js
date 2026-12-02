import type { LogFunction, LogActivityFunction } from "../log";

// One set of hooks per page, however many copies of this package it has loaded
// (the script tag twice, or the script tag and an app that bundles the npm
// package). A second set would report every error twice.
const SHARED = Symbol.for("catch.dev/page-hooks");

// Hooks into the page.
//
// Everything is added with addEventListener, so whatever the app has on
// window.onerror keeps working (assigning to it, as this used to, replaced the
// app's own handler). And nothing here may throw: a failure while reporting
// would itself be an error on the page, and reporting that one starts a loop.
export const init = (log: LogFunction, logActivity: LogActivityFunction) => {
  // The browser build also gets loaded where there is no page: a React app
  // rendered on the server runs its components' code there first. There is
  // nothing to hook into, and nothing here may fail.
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  const shared = window as unknown as Record<symbol, boolean | undefined>;
  if (shared[SHARED]) return;
  shared[SHARED] = true;

  const quietly = (report: () => void) => {
    try {
      report();
    } catch {
      // Never into the page.
    }
  };

  window.addEventListener("error", (event: ErrorEvent) => {
    quietly(() => {
      void log(
        event.message,
        event.filename,
        event.lineno,
        event.colno,
        event.error,
      );
    });
  });

  window.addEventListener(
    "unhandledrejection",
    (event: PromiseRejectionEvent) => {
      quietly(() => {
        // A promise can be rejected with anything, or with nothing at all.
        // What counts as an error is what looks like one: an Error from
        // another frame is not an `instanceof Error` here.
        const reason: unknown = event.reason;
        const errorLike =
          typeof reason === "object" &&
          reason !== null &&
          typeof (reason as { message?: unknown }).message === "string"
            ? (reason as Error)
            : undefined;
        const message = errorLike
          ? errorLike.message
          : typeof reason === "string"
            ? reason
            : "Unhandled promise rejection";
        void log(message, "", undefined, undefined, errorLike);
      });
    },
  );

  // To show the app as live before it has sent an error: a "ping", at most one
  // per five minutes, when the visitor does something. Off when the app set
  // trackActivity to false.
  const active = () => quietly(logActivity);
  for (const type of ["click", "keydown", "touchstart"]) {
    document.addEventListener(type, active, { passive: true, capture: true });
  }
};
