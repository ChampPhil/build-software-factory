import type { GitHub } from "../lib/github.js";

/**
 * A crashed bookkeeping step, said out loud on the pull request.
 *
 * The step that acts on a verdict (`bsf run decide`, and the sweep that
 * stands in for it) once crashed after the verifier had judged a change. The
 * builder never got the findings back, nothing was said on the PR, and the
 * only sign was a red job in a run log. A crash after a verdict is now a
 * named stop: which step, what error, and what will happen next. It is posted
 * once per step and error, however often the step is re-run.
 */

/** Whether an error is worth one more try within the same step: a moved ref, a rate limit, a server hiccup. */
export function transient(e: unknown): boolean {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /RefMoved|HTTP 5\d\d|HTTP 429|secondary rate limit|ETIMEDOUT|ECONNRESET|socket hang up|fetch failed/i.test(m);
}

/**
 * Run a step, trying again on errors that may pass.
 *
 * @param step - what runs
 * @param opts.tries - how many attempts in all
 * @param opts.sleep - waits between attempts; replaced in tests
 * @param opts.backoffMs - the first wait, doubled each time
 */
export async function withRetries<T>(
  step: () => Promise<T>,
  opts: { readonly tries?: number; readonly backoffMs?: number; readonly sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const tries = opts.tries ?? 3;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let wait = opts.backoffMs ?? 5_000;
  for (let i = 1; ; i++) {
    try {
      return await step();
    } catch (e) {
      if (i >= tries || !transient(e)) throw e;
      await sleep(wait);
      wait *= 2;
    }
  }
}

/** The first line of an error, short enough for a comment. */
export function errorLine(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return (m.split("\n").find((l) => l.trim() !== "") ?? "unknown error").trim().slice(0, 300);
}

/** The hidden marker for one stall, so a re-run says it once. */
export const stallMarker = (step: string, key: string): string => `<!-- bsf:stalled ${step} ${key} -->`;

/**
 * The stop message for a step that crashed.
 *
 * @param step - the step's name as a person would look for it in the run, e.g. "decide"
 * @param error - what it failed with
 * @param next - what happens now, in one sentence
 */
export function stallBody(step: string, key: string, error: string, next: string): string {
  return [
    stallMarker(step, key),
    `**The factory's \`${step}\` step crashed, so this change did not move on.** This is a fault in the factory, not a finding about the change.`,
    "",
    `- Error: \`${error.replace(/`/g, "'")}\``,
    `- Next: ${next}`,
  ].join("\n");
}

/**
 * Post a crashed step's stop message on a PR, once per step and error.
 * Never throws: telling a person must not become a second crash.
 */
export async function reportStall(
  gh: Pick<GitHub, "get" | "send" | "repo">,
  pr: number,
  step: string,
  error: string,
  next: string,
): Promise<void> {
  const key = Buffer.from(error).toString("base64url").slice(0, 24);
  try {
    const existing = await gh.get<{ body?: string }[]>(`repos/${gh.repo}/issues/${pr}/comments?per_page=100`);
    if (existing.some((c) => (c.body ?? "").includes(stallMarker(step, key)))) return;
    await gh.send("POST", `repos/${gh.repo}/issues/${pr}/comments`, { body: stallBody(step, key, error, next) });
  } catch {
    // The job log still has the error.
  }
}
