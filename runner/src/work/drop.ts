import type { WorkItemDoc } from "@bsf/shared";
import type { GitHub } from "../lib/github.js";
import type { FactoryStore } from "../state/store.js";

/**
 * What happened to one request a person dropped.
 *
 * `stopped_run` is true when a run was live and was told to stop. `closed_pr` is the pull request number that was closed, or null when there was none to close.
 */
export interface DropResult {
  readonly id: string;
  readonly outcome: "dropped" | "already_over" | "not_found";
  readonly stopped_run: boolean;
  readonly closed_pr: number | null;
}

/** Statuses after which there is nothing left to drop. */
const OVER = new Set(["merged", "dropped"]);

/**
 * Drop requests for real: mark each one dropped, tell its live run to stop, and close its pull request with the reason.
 *
 * The item is saved as dropped first, so a run that ends a moment later (because it was told to stop) keeps it dropped
 * instead of overwriting it. Telling a run to stop and closing a pull request are best effort: when either is refused,
 * the request is still dropped and the result says what was not done.
 */
export async function dropWorkItems(opts: {
  readonly gh: GitHub;
  readonly store: FactoryStore;
  readonly ids: readonly string[];
  readonly why: string;
  readonly actor: string;
}): Promise<readonly DropResult[]> {
  const out: DropResult[] = [];
  const reason = opts.why.trim() === "" ? "No reason was given." : opts.why.trim();
  for (const id of opts.ids) {
    const item: WorkItemDoc | null = await opts.store.readWorkItem(id);
    if (item === null) { out.push({ id, outcome: "not_found", stopped_run: false, closed_pr: null }); continue; }
    if (OVER.has(item.status)) { out.push({ id, outcome: "already_over", stopped_run: false, closed_pr: null }); continue; }

    const state = await opts.store.readState();
    const live = state.recent_runs.filter((r) => r.work_item === id && r.outcome === "running");

    await opts.store.saveWorkAndRun({
      ...item,
      status: "dropped",
      waiting: null,
      blocked_reason: null,
      updated_at: new Date().toISOString(),
    });

    let stopped = false;
    for (const r of live) {
      const run = await opts.store.readRun(r.id).catch(() => null);
      const actionsRun = run?.actions_run_id ?? null;
      if (actionsRun === null) continue;
      try {
        await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/runs/${actionsRun}/cancel`, {});
        stopped = true;
      } catch { /* The run may already be over, or the token may not be allowed to cancel. The request is dropped either way. */ }
    }

    let closed: number | null = null;
    if (item.pr !== null) {
      try {
        await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${item.pr}/comments`, {
          body: `Dropped from the dashboard by ${opts.actor}. The factory has stopped working on this.\n\nReason: ${reason}`,
        });
        await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${item.pr}`, { state: "closed" });
        closed = item.pr;
      } catch { /* Already closed or merged by someone else. */ }
    }
    out.push({ id, outcome: "dropped", stopped_run: stopped, closed_pr: closed });
  }
  return out;
}
