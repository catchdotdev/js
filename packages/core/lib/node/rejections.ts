/**
 * The mode Node was started in for unhandled promise rejections
 * (`--unhandled-rejections`). Node has no API that says, so the flag is read
 * from where it can be given: the command line and NODE_OPTIONS.
 */
export function rejectionMode(): string {
  if (typeof process === "undefined") return "throw";
  const args = [
    ...((process.env && process.env.NODE_OPTIONS) || "").split(/\s+/),
    ...(process.execArgv ?? []),
  ];
  let mode = "throw"; // Node's default
  for (let i = 0; i < args.length; i++) {
    const equals = args[i].indexOf("=");
    // Node takes underscores for dashes in the names of its options.
    const name = (equals < 0 ? args[i] : args[i].slice(0, equals)).replace(/_/g, "-");
    if (name !== "--unhandled-rejections") continue;
    const value = equals < 0 ? args[i + 1] : args[i].slice(equals + 1);
    if (value) mode = value;
  }
  return mode;
}
