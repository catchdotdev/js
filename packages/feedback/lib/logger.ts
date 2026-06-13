export type LogFn = (...args: unknown[]) => void;

// A no-op unless debug logging is enabled. Prefixed `[CatchDev]` to match the native SDKs.
export function makeLogger(isEnabled: () => boolean): LogFn {
  return (...args: unknown[]) => {
    if (!isEnabled()) return;
    // eslint-disable-next-line no-console
    console.log('[CatchDev]', ...args);
  };
}
