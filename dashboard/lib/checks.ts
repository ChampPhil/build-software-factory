import type { CheckRunSummary } from "./github";

/**
 * A pull request's checks, the way a person should read them.
 *
 * - One line per check name: the newest run wins. A check re-run on the same
 *   commit leaves its old run behind, and an old "in progress" made a PR look
 *   stuck after the check had long since passed.
 * - A check that concluded neutral or skipped did not apply to this kind of
 *   pull request (a step its pipeline did not plan). It is listed apart and
 *   never counts as failing or running.
 * - "action_required" waits on a person, which is neither a failure nor work
 *   in progress.
 */
export interface GroupedChecks {
  readonly applicable: readonly CheckRunSummary[];
  readonly notApplicable: readonly CheckRunSummary[];
  readonly failing: readonly CheckRunSummary[];
  readonly running: readonly CheckRunSummary[];
  readonly waitingOnYou: readonly CheckRunSummary[];
}

const NOT_APPLICABLE = new Set(["neutral", "skipped"]);
const FAILED = new Set(["failure", "timed_out", "cancelled", "startup_failure"]);

/** Newest first by id, which GitHub assigns in creation order. */
function newestPerName(checks: readonly CheckRunSummary[]): CheckRunSummary[] {
  const byName = new Map<string, CheckRunSummary>();
  for (const c of checks) {
    const seen = byName.get(c.name);
    if (seen === undefined || c.id > seen.id) byName.set(c.name, c);
  }
  // Keep the order GitHub gave, by the surviving run.
  return checks.filter((c) => byName.get(c.name) === c);
}

export function groupChecks(checks: readonly CheckRunSummary[]): GroupedChecks {
  const latest = newestPerName(checks);
  const notApplicable = latest.filter((c) => c.status === "completed" && NOT_APPLICABLE.has(c.conclusion ?? ""));
  const applicable = latest.filter((c) => !notApplicable.includes(c));
  return {
    applicable,
    notApplicable,
    failing: applicable.filter((c) => c.status === "completed" && FAILED.has(c.conclusion ?? "")),
    running: applicable.filter((c) => c.status !== "completed"),
    waitingOnYou: applicable.filter((c) => c.status === "completed" && c.conclusion === "action_required"),
  };
}
