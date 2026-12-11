/**
 * Telling a network blip from a real failure, and trying again only for the blip.
 *
 * Why this exists: a sandbox fetches things from outside while it starts: a
 * database image from a registry, packages from a package server, a tool from a
 * download host. Those servers fail for a minute now and then (a 500 from a
 * registry, a timeout, a name that does not resolve). The change under test did
 * nothing wrong, but the step failed once and the whole check went red.
 *
 * The rule here does not depend on what the sandbox runs. It reads the words a
 * failed step printed. If they say the network or a server outside the repo
 * failed, the step is run again after a wait, a few times. If they say anything
 * else, it is a real failure and is never run again here.
 */

/** Words that mean "the network or an outside server failed", each with the plain reason to show. */
const TROUBLE: readonly { readonly pattern: RegExp; readonly reason: string }[] = [
  { pattern: /\b(?:HTTP\/[\d.]+\s+|status(?: code)?:?\s*|error:?\s*|status\s+)?(?:500|502|503|504)\s+(?:Internal Server Error|Bad Gateway|Service (?:Temporarily )?Unavailable|Gateway Time-?out)/i, reason: "a server outside your repo answered with an error (a 5xx)" },
  { pattern: /unexpected status(?: code)?:? (?:from \w+ request to \S+:? )?5\d\d\b/i, reason: "a server outside your repo answered with an error (a 5xx)" },
  { pattern: /toomanyrequests|too many requests|rate limit(?:ed)? exceeded|\b429\b.*(?:too many|rate)/i, reason: "a server outside your repo is limiting how often it can be asked" },
  { pattern: /TLS handshake timeout|handshake (?:timed out|failure)/i, reason: "a secure connection to a server outside your repo timed out" },
  { pattern: /i\/o timeout|ETIMEDOUT|ESOCKETTIMEDOUT|read timed out|connection timed out|operation timed out|request canceled while waiting for connection|Client\.Timeout exceeded/i, reason: "a connection to a server outside your repo timed out" },
  { pattern: /ECONNRESET|connection reset by peer|unexpected EOF|broken pipe|socket hang up|ECONNREFUSED.*(?:registry|mirror|proxy)/i, reason: "a connection to a server outside your repo was cut" },
  { pattern: /EAI_AGAIN|temporary failure in name resolution|could not resolve host|name or service not known|no such host|\bENOTFOUND\b/i, reason: "a server name outside your repo could not be looked up" },
  { pattern: /network is unreachable|no route to host|ENETUNREACH|EHOSTUNREACH/i, reason: "the network could not be reached" },
  { pattern: /failed to (?:fetch|get) (?:an )?oauth token|failed to authorize.*(?:token|registry)/i, reason: "a registry's sign-in service failed" },
];

/** The plain reason the words show a network or outside-server failure, or null when they do not. */
export function networkTrouble(text: string): string | null {
  for (const t of TROUBLE) if (t.pattern.test(text)) return t.reason;
  return null;
}

/** How long to wait before each further try, in seconds. Three more tries, then the failure stands. */
export const RETRY_WAITS_SECONDS: readonly number[] = [10, 30, 60];

/** What to add to a failure that stayed a network failure after every try, so nobody blames the change. */
export function networkNote(reason: string, tries: number): string {
  return `This looks like a network problem, not your change: ${reason}. It was tried ${tries} times, with a wait between, and failed each time. Running the check again later usually passes.`;
}

export const sleepSeconds = (s: number): Promise<void> => new Promise((r) => setTimeout(r, s * 1000));

/**
 * Run an attempt, and again while it fails with network trouble.
 *
 * attempt: runs once and says whether it worked and what it printed.
 * opts.waits: seconds to wait before each further try (default: 10, 30, 60).
 * opts.sleep: how to wait; a test passes one that returns at once.
 * opts.log: where the "trying again" lines go.
 * opts.what: what is being run, for those lines.
 * Returns the last result, how many tries were made, and the reason when it still failed from network trouble.
 */
export async function retryWhileNetworkTrouble<T extends { readonly ok: boolean; readonly text: string }>(
  attempt: () => Promise<T> | T,
  opts: { readonly what: string; readonly waits?: readonly number[]; readonly sleep?: (s: number) => Promise<void>; readonly log?: (line: string) => void },
): Promise<{ readonly result: T; readonly tries: number; readonly trouble: string | null }> {
  const waits = opts.waits ?? RETRY_WAITS_SECONDS;
  const sleep = opts.sleep ?? sleepSeconds;
  let result = await attempt();
  let tries = 1;
  while (!result.ok) {
    const why = networkTrouble(result.text);
    if (why === null) return { result, tries, trouble: null };
    const wait = waits[tries - 1];
    if (wait === undefined) return { result, tries, trouble: why };
    opts.log?.(`${opts.what}: failed because ${why}. Trying again in ${wait} seconds (try ${tries + 1} of ${waits.length + 1}).`);
    await sleep(wait);
    result = await attempt();
    tries += 1;
  }
  return { result, tries, trouble: null };
}
