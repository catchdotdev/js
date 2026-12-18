import { init, identify, log, traceparent } from '@catch.dev/core/browser';

// The script-tag build. It starts itself from the attributes of its own tag
// and leaves two names on the page:
//
//   window.CatchDevErrors.identify(userId)   name the signed-in user
//   window.CatchDevErrors.log(message)       report something by hand
//   window.CatchDevErrors.traceparent()      a header that links a request to the page
//   window.identify(userId)                  the older name for the first
//
// The older name is set only when the page has no `identify` of its own. It
// used to be assigned regardless, replacing the page's function.
init();

const page = window as unknown as Record<string, unknown>;
page.CatchDevErrors = { identify, log, traceparent };
// "Of its own" means a property the page's code put on window. An element with
// id="identify" also shows up as window.identify, and is not one.
if (!Object.prototype.hasOwnProperty.call(window, 'identify')) {
  page.identify = identify;
}
