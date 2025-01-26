import { init as initForPlatform } from "@tinycatch/init";
import { log, logActivity, manualSync } from "./log.js";
import {
  setBaseUrl,
  setEnvironment,
  setKey,
  setVersion,
} from "@tinycatch/globals";
import { identify as identifyForPlatform } from "@tinycatch/user";

const init = (
  givenKey?: string,
  givenVersion?: string,
  givenEnvironment?: string,
  givenBaseUrl?: string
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
  initForPlatform(log, logActivity);
  setInterval(
    () => {
      manualSync()
        .then(() => {
          console.log("Manual sync completed ✅");
        })
        .catch((error) => {
          console.error("Manual sync error:", error);
        });
    },
    5 * 60 * 1000
  );
  console.log("TinyCatch initialized! ✅");
};

// On NodeJS environments identify acts as a "logActivity" function to count active users.
const identify = (userId: string): void => {
  logActivity();
  identifyForPlatform(userId);
};

export { init, identify, log };
