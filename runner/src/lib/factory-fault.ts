/**
 * Saying so when a part the factory relies on is missing or cannot be read.
 *
 * The habit this replaces: read something, and when the read failed, quietly
 * use an empty answer and carry on. A person then saw a result built from
 * nothing and could not tell the factory had a fault. A read the code has a
 * safe way to continue without may still continue, but it says first, in the
 * step's own log, in plain words, that the factory broke and what it did
 * instead.
 */

/** One line, on the step's error output so a command's own answer on stdout stays clean. */
export function factoryBroke(what: string, write: (text: string) => void = (t) => void process.stderr.write(t)): void {
  write(`the factory broke: ${what}\n`);
}

function why(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.split("\n")[0]!.trim().slice(0, 200);
}

/**
 * The handler for a `.catch(...)` on a read the step can carry on without. It says the factory
 * broke, in the step's own log, and gives `instead`.
 *
 * `read(x).catch(() => null)` is what this replaces: the same carrying on, with the fault said.
 *
 * @param what - what was being read, finishing "could not read": "the run's live record"
 * @param instead - the answer to use
 * @param then - what the step does instead, in plain words
 */
export function ifBroken<T>(what: string, instead: T, then: string, write?: (text: string) => void): (err: unknown) => T {
  return (err) => {
    factoryBroke(`could not read ${what} (${why(err)}). ${then}`, write);
    return instead;
  };
}

/**
 * Read something the factory expects to be there. When it cannot be read, say
 * so and use `instead`.
 *
 * @param what - what was being read, finishing "could not read": "the list of open requests"
 * @param read - the read
 * @param instead - the answer to use when the read failed
 * @param then - what the step does instead, in plain words
 */
export async function readOrSay<T>(
  what: string,
  read: () => Promise<T>,
  instead: T,
  then: string,
  write?: (text: string) => void,
): Promise<T> {
  try {
    return await read();
  } catch (err) {
    factoryBroke(`could not read ${what} (${why(err)}). ${then}`, write);
    return instead;
  }
}
