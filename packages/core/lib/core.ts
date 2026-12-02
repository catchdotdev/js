import { init as initForPlatform } from "@catch.dev/init";
import { log, logActivity } from "./log.js";
import {
  getRememberVisitor,
  markStarted,
  setBaseUrl,
  setEnvironment,
  setKey,
  setRememberVisitor,
  setTrackActivity,
  setVersion,
} from "@catch.dev/globals";
import {
  forgetStoredIds,
  identify as identifyForPlatform,
} from "@catch.dev/user";

export interface InitOptions {
  /**
   * Say that the site is in use: a "ping" is sent when the visitor clicks, types
   * or touches, at most once per five minutes, and the dashboard shows the app as
   * live before it has sent an error. Browser only. Default true.
   */
  trackActivity?: boolean;
  /**
   * Keep the anonymous visitor id, and the user id given to `identify`, in the
   * browser's storage, so the same browser counts as the same visitor on its
   * next visit. When false both last for the page only, nothing is stored, and
   * what an earlier visit stored is removed. Browser only. Default true.
   */
  rememberVisitor?: boolean;
}

let hooked = false;

const init = (
  givenKey?: string,
  givenVersion?: string,
  givenEnvironment?: string,
  givenBaseUrl?: string,
  options: InitOptions = {},
): void => {
  if (givenKey) {
    setKey(givenKey);
  }
  if (givenVersion) {
    setVersion(givenVersion);
  }
  if (givenEnvironment) {
    setEnvironment(givenEnvironment);
  }
  if (givenBaseUrl) {
    setBaseUrl(givenBaseUrl);
  }
  if (options.trackActivity !== undefined) {
    setTrackActivity(options.trackActivity);
  }
  if (options.rememberVisitor !== undefined) {
    setRememberVisitor(options.rememberVisitor);
  }
  // From here on the browser build may use storage, if the app wants it to.
  // Not before: until init() has run, nobody has said.
  markStarted();
  if (!getRememberVisitor()) {
    forgetStoredIds();
  }

  // The hooks into the page or process go in once, however often init runs
  // (twice under React's strict mode, once per Nest filter instance), and once
  // per page or process when two copies of this package are loaded. A second
  // set would report every error twice.
  if (hooked) return;
  hooked = true;
  initForPlatform(log, logActivity);
};

// In a browser: remember the app's id for the signed-in user, and say that the
// site is in use. An empty id forgets the user (call it when they sign out). On a
// server this does nothing: a process serves many users at once, so a user id
// goes with the event itself (see the Express handler).
const identify = (userId: string): void => {
  identifyForPlatform(userId);
  logActivity();
};

export { init, identify, log };
