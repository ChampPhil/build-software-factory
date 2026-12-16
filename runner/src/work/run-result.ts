import type { RunDoc } from "@bsf/shared";

/**
 * What a work run hands back. `handoff` is set when the run did not fail but stopped on purpose
 * because the test machine had to be fixed first: the fix, not this run, carries the work on, so
 * the job must end as a success and the work item must not be marked as aborted.
 */
export type WorkRunResult = RunDoc & { readonly handoff?: "sandbox_repair" };

export function wasHandedOff(run: WorkRunResult): boolean {
  return run.handoff === "sandbox_repair";
}
