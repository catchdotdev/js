export const init = (
  givenKey?: string,
  givenVersion?: string,
  givenEnvironment?: string,
  givenBaseUrl?: string
): void => {
  if (givenKey) {
    key = givenKey;
  }
  if (givenVersion) {
    version = givenVersion;
  }
  if (givenEnvironment) {
    environment = givenEnvironment;
  }
  if (givenBaseUrl) {
    baseUrl = givenBaseUrl;
    url = `${baseUrl}/api/v1/event`;
  }
  process.on("uncaughtException", (err: Error) => {
    processOnError(err.message, "", "", "", { stack: err.stack });
  });
  process.on("unhandledRejection", (reason: any) => {
    const { message, stack } = reason || {};
    processOnError(message || "Unhandled rejection", "", "", "", { stack });
  });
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
