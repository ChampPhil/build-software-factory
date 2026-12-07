/**
 * Facts about a job of an Actions run, shared by the runner and the dashboard so both sort a failure the same way.
 *
 * GitHub always returns the same data for a job, so nothing here reads a message.
 */

/** A job of an Actions run, as GitHub returns it. */
export interface JobFact {
  readonly id?: number;
  readonly name: string;
  readonly conclusion: string | null;
  readonly steps?: readonly { readonly name: string; readonly conclusion: string | null }[];
  readonly runner_id?: number | null;
  readonly runner_name?: string | null;
  readonly check_run_url?: string | null;
}

/**
 * A job GitHub never started: it failed, it has no steps, and no runner ever took it.
 * A skipped job has the conclusion "skipped" and a null runner id, and is not a failure.
 */
export function neverStarted(j: JobFact): boolean {
  return j.conclusion === "failure" && Array.isArray(j.steps) && j.steps.length === 0 && j.runner_id === 0 && j.runner_name === "";
}

/** The first step of a job that started and then failed, or null. */
export function failedStepOf(j: JobFact): string | null {
  return j.steps?.find((s) => s.conclusion === "failure")?.name ?? null;
}

/** The check-run id: the last number of the job's check-run URL. */
export function checkRunId(url: string | null | undefined): number | null {
  const m = /(\d+)\/?$/.exec(url ?? "");
  return m === null ? null : Number(m[1]);
}
