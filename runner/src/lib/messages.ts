/**
 * Every sentence the factory's code sends a person, in one place (fix 9, part A).
 *
 * Why one place: a sentence built next to the record it describes borrows the
 * record's words. That is how "the gates passed on a1b2c3d" and "#7 is not a
 * factory change in the ledger" reached people. Here each sentence is a
 * function of plain facts (a number, a name, a count). It cannot be wrong about
 * what happened, because it is only told what happened.
 *
 * The rule each one is written to is AGENTS.md, "How the factory talks to
 * people": start from the ground, short ordinary words, one idea per sentence,
 * no internal names, say what to do next. `EXAMPLES` fills every template with a
 * real case; the test reads each result against that rule.
 *
 * A template here never takes a commit id, a record name or a check name. If a
 * person needs to find something, it takes the thing they see: the PR number,
 * the work item's title, a label.
 */

/* ----------------------------------------------------------- held changes */

/** Asked to clear a pull request the factory never opened. */
export const notOurChange = (pr: number): string => `Pull request #${pr} is not one the factory opened, so I left it alone.`;

/** Asked to clear a change that is not stopped. `status` is the plain word for where it is. */
export const notStopped = (title: string, status: string): string => `${title} is ${status}, so it is not stopped and there is nothing to clear.`;

/** Work stopped because the money ran out is never cleared by passing checks. */
export const stoppedOnMoney = (pr: number): string => `Pull request #${pr} stopped because the budget ran out. Passing checks do not fix that, so I left it stopped.`;

/** The checks have not passed on the newest version of the change. */
export const checksNotPassed = (): string => "The checks have not passed on the newest version of this change yet, so I left it stopped.";

export const alreadyCleared = (pr: number): string => `Pull request #${pr} is already cleared. Nothing to do.`;

export const cleared = (title: string, pr: number): string => `${title} (#${pr}) is cleared. Its checks passed on the newest version.`;

/* ------------------------------------------------------------------ retry */

export const retryChecksRunning = (): string => "The checks are still running or waiting to start, so there is nothing to retry yet. Try again when they finish.";

export const retryWaitingToMerge = (): string => "The checks passed. This change is waiting to be merged, not waiting for a retry.";

export const retryRevisedEnough = (times: number): string =>
  `This change has already been revised ${times} times on a reviewer's request. That is as many as the factory does alone. Edit the pull request by hand, or open a new request.`;

export const retryHeldByLabel = (label: string): string => `The pull request has the "${label}" label. Remove it and the factory will carry on.`;

/** The opening line of the comment that says the factory is trying again. */
export const retryOpening = (failedAttempt: number, nextAttempt: number, max: number): string =>
  `**Attempt ${failedAttempt} did not pass.** The factory is already trying again, as attempt ${nextAttempt} of ${max}. Nothing is needed from you.`;

/* ------------------------------------------------------------ merge queue */

export const queueChecksOnOlderVersion = (): string => "The checks passed on an older version of this change, not the newest one. They run again.";

export const queueReadyToMerge = (): string => "The checks passed on the newest version, and nothing has changed on main since. Ready to merge.";

/* ------------------------------------------------------------- the limits */

/** The note on a report when a text is over its limit and could not be written shorter. It is kept whole, never cut. */
export const overLimit = (what: string, size: number, limit: number): string => `${what} is ${size} characters, over the ${limit} the PR shows in its first view. It is kept whole.`;

/** The note on a report when there are more lines than the first view shows. All of them are kept. */
export const tooManyLines = (what: string, count: number, limit: number): string => `${what} has ${count} lines, over the ${limit} the PR shows in its first view. All of them are kept.`;

/** What the person is told when a text had to be rewritten to fit. */
export const rewroteToFit = (what: string): string => `${what} was too long, so it was written again, shorter.`;

/** What the person is told when a text was hard to read and was written again from what they see. */
export const rewroteToRead = (what: string): string => `${what} was hard to read on first sight, so it was written again, starting from what you see.`;

/** What the person is told when text was judged hard to follow and the factory could not rewrite it. */
export const hardToFollow = (what: string, why: string): string => `${what} may be hard to follow: ${why}`;

/**
 * One real case for every template, keyed by its name. The wording test fills
 * each of these and reads the result. A template without an entry here fails
 * that test, so a new sentence cannot be added without being read.
 */
export const EXAMPLES: Readonly<Record<string, () => string>> = {
  notOurChange: () => notOurChange(41),
  notStopped: () => notStopped("Add a CSV export", "merged"),
  stoppedOnMoney: () => stoppedOnMoney(41),
  checksNotPassed: () => checksNotPassed(),
  alreadyCleared: () => alreadyCleared(41),
  cleared: () => cleared("Add a CSV export", 41),
  retryChecksRunning: () => retryChecksRunning(),
  retryWaitingToMerge: () => retryWaitingToMerge(),
  retryRevisedEnough: () => retryRevisedEnough(3),
  retryHeldByLabel: () => retryHeldByLabel("factory:hold"),
  retryOpening: () => retryOpening(1, 2, 3),
  queueChecksOnOlderVersion: () => queueChecksOnOlderVersion(),
  queueReadyToMerge: () => queueReadyToMerge(),
  overLimit: () => overLimit("The first summary line", 240, 200),
  tooManyLines: () => tooManyLines("The summary", 5, 3),
  rewroteToFit: () => rewroteToFit("The first summary line"),
  rewroteToRead: () => rewroteToRead("The summary"),
  hardToFollow: () => hardToFollow("The summary", "it starts with a setting name instead of what the person sees."),
};

/** Words that mean the factory's own machinery, which a person does not see. */
export const INTERNAL_WORDS: readonly RegExp[] = [
  /\bledger\b/i,
  /\bgates?\b/i,
  /\bdata ref\b/i,
  /\bhead commit\b/i,
  /\bsha\b/i,
  /\bwork[_ ]item\b/i,
  /\bfingerprint\b/i,
  /\b[0-9a-f]{7,40}\b/,
];

/** The internal words found in a text. Empty when it reads as plain English. */
export function internalWordsIn(text: string): string[] {
  return INTERNAL_WORDS.flatMap((re) => {
    const m = re.exec(text);
    return m === null ? [] : [m[0]];
  });
}
