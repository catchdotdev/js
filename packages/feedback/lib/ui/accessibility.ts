// Stable identifiers for the reporter's interactive elements. Copied verbatim from the
// native SDKs so e2e tests stay aligned across platforms. Each control gets both a
// `data-catchdev="<id>"` attribute (test selector) and an aria-label.
export const A11Y = {
  launcher: 'catchdev.launcher',
  message: 'catchdev.reporter.message',
  send: 'catchdev.reporter.send',
  cancel: 'catchdev.reporter.cancel',
  undo: 'catchdev.reporter.undo',
  clear: 'catchdev.reporter.clear',
  screenshot: 'catchdev.reporter.screenshot',
  removeScreenshot: 'catchdev.reporter.removeScreenshot',
  contact: 'catchdev.reporter.contact',
  error: 'catchdev.reporter.error',
  success: 'catchdev.reporter.success',
  successDone: 'catchdev.reporter.success.done',
} as const;
