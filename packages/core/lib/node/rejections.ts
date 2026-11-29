/**
 * The mode the runtime was started in for unhandled promise rejections
 * (`--unhandled-rejections`). There is no API that says, so the flag is read
 * from where it can be given: the command line and NODE_OPTIONS.
 *
 * Read once, when this file is loaded. Node reads it once too, at startup, and
 * an app may change `process.env.NODE_OPTIONS` afterwards for the processes it
 * starts: that must not change what this process is taken to be doing. (An app
 * that changes the variable before it loads this package is read wrongly. See
 * where a crash is handed back, in init.ts, for what that is allowed to cost.)
 */
type Started = {
  /** The mode: Node's default where nothing was said. */
  mode: string;
  /** Whether the flag was given at all. */
  given: boolean;
};

/**
 * NODE_OPTIONS as Node splits it: at spaces, but not inside double quotes,
 * where a backslash keeps the character after it. The quotes themselves are
 * dropped, wherever they stand (`--unhandled-rejections="warn"` is `warn`).
 */
function optionsIn(text: string): string[] {
  const found: string[] = [];
  let quoted = false;
  let fresh = true;
  for (let at = 0; at < text.length; at++) {
    let character = text[at];
    if (character === "\\" && quoted) {
      if (at + 1 === text.length) break; // Node refuses to start over this
      character = text[++at];
    } else if (character === " " && !quoted) {
      fresh = true;
      continue;
    } else if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (fresh) {
      found.push(character);
      fresh = false;
    } else {
      found[found.length - 1] += character;
    }
  }
  return found;
}

function read(): Started {
  if (typeof process === "undefined") return { mode: "throw", given: false };
  // Bun takes the flag from its own command line and from BUN_OPTIONS, both
  // of which it puts into `execArgv`. It does not read NODE_OPTIONS.
  const bun = typeof process.versions?.bun === "string";
  const args = [
    ...(bun ? [] : optionsIn((process.env && process.env.NODE_OPTIONS) || "")),
    ...(process.execArgv ?? []),
  ];
  let mode = "throw"; // Node's default
  let given = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const equals = arg.indexOf("=");
    // Node takes underscores for dashes in the names of its options.
    const name = (equals < 0 ? arg : arg.slice(0, equals)).replace(/_/g, "-");
    if (name !== "--unhandled-rejections") continue;
    const value = equals < 0 ? (args[i + 1] ?? "") : arg.slice(equals + 1);
    if (value) {
      mode = value;
      given = true;
    }
  }
  return { mode, given };
}

const started = read();

export const rejectionMode = (): string => started.mode;

/** Whether the process was told a mode, or runs in its runtime's default. */
export const rejectionModeGiven = (): boolean => started.given;
