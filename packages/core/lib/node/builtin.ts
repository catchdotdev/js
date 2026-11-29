/**
 * One of Node's own modules, when it can be had without importing it.
 *
 * Nothing in this build imports one at the top of a file: the build is also
 * bundled for runtimes that have no such modules (edge functions), and an
 * import would break their builds for the sake of cases they cannot be in.
 * `process.getBuiltinModule` is there from Node 20.16 and 22.3. Before that
 * the answer is `undefined`, and each caller says what it does without.
 */
export function builtin<T>(id: string): T | undefined {
  try {
    const get = (process as { getBuiltinModule?: (id: string) => unknown })
      .getBuiltinModule;
    if (typeof get !== "function") return undefined;
    return (get.call(process, id) as T | undefined) ?? undefined;
  } catch {
    return undefined;
  }
}
