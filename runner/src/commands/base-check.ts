import type { GitHub } from "../lib/github.js";

/**
 * Is the base branch already failing? (FEEDBACK_V3 cause 1)
 *
 * The factory built first and found the base was red only when its own gates
 * failed, then retried three times and counted each base failure against the
 * change ($6.26 on one request). This reads the checks already reported on the
 * base's head commit, whatever tool produced them, and says so before any
 * model is paid. Nothing here knows a language, a runner or a CI product.
 */
export interface CheckLike {
  readonly name: string;
  readonly status?: string;
  readonly conclusion?: string | null;
  readonly html_url?: string | null;
  readonly check_suite?: { readonly id?: number } | null;
}

export type BaseState =
  | { readonly state: "none" }
  | { readonly state: "green"; readonly checked: number }
  | { readonly state: "red"; readonly failing: readonly { readonly name: string; readonly url: string | null }[]; readonly checked: number }
  | { readonly state: "unknown"; readonly why: string };

const BAD = new Set(["failure", "timed_out", "startup_failure", "action_required"]);

/** Checks the factory writes about a change are not the base's own state. */
const OWN_PR_CHECK = /^factory\/(?!gate-|gates$)/;

/**
 * `notFromPush` holds the check suites of workflow runs started some other way
 * (by hand, on a schedule, by another workflow). They ran on this commit but
 * say nothing about what a change to it would face, so they are not the base's
 * state. Checks from any other tool are kept.
 */
export function classifyBase(checks: readonly CheckLike[], notFromPush: ReadonlySet<number> = new Set()): BaseState {
  const finished = checks.filter(
    (c) => c.status === "completed" && !OWN_PR_CHECK.test(c.name) && !(typeof c.check_suite?.id === "number" && notFromPush.has(c.check_suite.id)),
  );
  if (finished.length === 0) return { state: "none" };
  const failing = finished.filter((c) => BAD.has(c.conclusion ?? ""));
  if (failing.length === 0) return { state: "green", checked: finished.length };
  // The same check name reporting again on the same commit: the latest wins, so a flake re-run that passed is not red.
  const latest = new Map<string, CheckLike>();
  for (const c of finished) latest.set(c.name, c);
  const bad = [...latest.values()].filter((c) => BAD.has(c.conclusion ?? ""));
  if (bad.length === 0) return { state: "green", checked: finished.length };
  return { state: "red", failing: bad.map((c) => ({ name: c.name, url: c.html_url ?? null })), checked: finished.length };
}

export async function readBase(gh: GitHub, branch?: string): Promise<BaseState & { readonly sha?: string }> {
  try {
    const b = branch ?? (await gh.defaultBranch());
    const head = await gh.get<{ sha: string }>(`repos/${gh.repo}/commits/${encodeURIComponent(b)}`);
    const runs = await gh.get<{ check_runs: readonly CheckLike[] }>(`repos/${gh.repo}/commits/${head.sha}/check-runs?per_page=100`);
    const actions = await gh.get<{ workflow_runs: readonly { event: string; check_suite_id?: number }[] }>(
      `repos/${gh.repo}/actions/runs?head_sha=${head.sha}&per_page=100`,
    );
    const notFromPush = new Set(actions.workflow_runs.filter((r) => r.event !== "push" && typeof r.check_suite_id === "number").map((r) => r.check_suite_id as number));
    return { ...classifyBase(runs.check_runs, notFromPush), sha: head.sha };
  } catch (e) {
    return { state: "unknown", why: e instanceof Error ? e.message : String(e) };
  }
}

export function baseRedWords(failing: readonly { readonly name: string }[]): { reason: string; action: string } {
  const names = failing.slice(0, 4).map((f) => f.name).join(", ");
  return {
    reason: `the base branch already fails ${failing.length === 1 ? "a check" : "checks"} (${names}${failing.length > 4 ? ", …" : ""}), so any change would fail ${failing.length === 1 ? "it" : "them"} too`,
    action: "Fix the base yourself (the request resumes by itself once it is green), or reply /build-anyway on the issue to build on a failing base",
  };
}
