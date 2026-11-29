/**
 * The mode Node was started in for unhandled promise rejections
 * (`--unhandled-rejections`). Node has no API that says, so the flag is read
 * from where it can be given: the command line and NODE_OPTIONS.
 *
 * Read once, when this file is loaded. Node reads it once too, at startup, and
 * an app may change `process.env.NODE_OPTIONS` afterwards for the processes it
 * starts: that must not change what this process is taken to be doing.
 */
function read(): string {
  if (typeof process === "undefined") return "throw";
  const args = [
    ...((process.env && process.env.NODE_OPTIONS) || "").split(/\s+/),
    ...(process.execArgv ?? []),
  ];
  let mode = "throw"; // Node's default
  for (let i = 0; i < args.length; i++) {
    // NODE_OPTIONS may quote an argument.
    const arg = args[i].replace(/^["']|["']$/g, "");
    const equals = arg.indexOf("=");
    // Node takes underscores for dashes in the names of its options.
    const name = (equals < 0 ? arg : arg.slice(0, equals)).replace(/_/g, "-");
    if (name !== "--unhandled-rejections") continue;
    const value =
      equals < 0
        ? (args[i + 1] ?? "").replace(/^["']|["']$/g, "")
        : arg.slice(equals + 1);
    if (value) mode = value;
  }
  return mode;
}

const mode = read();

export const rejectionMode = (): string => mode;
