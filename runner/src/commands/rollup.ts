import { daysWindow, spentIn } from "@bsf/shared";
import type { Pipeline } from "../lib/types.js";
import { chooseDispatches, type QueuedItem } from "./intake.js";

/**
 * `bsf rollup` — the last step of every factory workflow, plus a daily sweep.
 *
 * It rebuilds `index.json` and `ledger.json`, and dispatches queued work items
 * when concurrency slots are free. That second job is what stops a crashed or
 * cancelled run from stalling the queue (doc 07): the queue drains without a
 * timer, because every workflow ends here.
 */

export interface RunSummary {
  readonly id: string;
  readonly pipeline: Pipeline;
  readonly actor_kind: "agent" | "human";
  readonly started_at: string;
  readonly ended_at: string;
  readonly outcome: string;
  readonly cost_usd: number;
  readonly escalated: boolean;
  readonly pr: number | null;
  /** True when the PR merged with no human code changes. */
  readonly needed_no_human_changes?: boolean;
  /** Set when a factory PR was reverted within 14 days. */
  readonly reverted?: boolean;
  /** Counted when the PR merged; absent means not measured. */
  readonly human_interactions?: { readonly total: number; readonly human_commits?: number; readonly change_requests?: number };
  readonly work_item?: string;
  readonly actions_minutes?: number;
}

export interface WorkItemSummary {
  readonly id: string;
  readonly pipeline: Pipeline;
  readonly status: string;
  readonly priority: "high" | "normal";
  readonly created_at: string;
  readonly merged_at?: string;
  readonly closed_at?: string;
  readonly fingerprint?: string;
  readonly pr?: number | null;
  readonly fixes?: readonly string[];
  readonly source_ref?: string | null;
  readonly blocked?: { readonly kind: string; readonly who?: string; readonly reason: string; readonly action: string; readonly since: string };
}

export interface RollupInput {
  readonly now: string;
  readonly runs: readonly RunSummary[];
  readonly workItems: readonly WorkItemSummary[];
  readonly mergeQueue: readonly { readonly pr: number; readonly eligible_at: string }[];
  readonly runningRuns: number;
  readonly maxRuns: number;
  readonly pausedPipelines: readonly Pipeline[];
  readonly windowDays: number;
  /** False until setup's PR has merged; see chooseDispatches. */
  readonly setupFinished?: boolean;
  /** Items with a run still going, which are never dispatched again (run-lifecycle `itemsWithLiveRuns`). */
  readonly activeItems?: ReadonlySet<string>;
  /** A cause that stops every request (GitHub will not start jobs): nothing new is dispatched while it is set. */
  readonly repoBlocked?: boolean;
}

/** How long a hold that only time clears lasts before the factory tries the item again. */
export const WAIT_HOLD_MINUTES = 15;

/** Whether an item's block still holds: a "wait" block ends after a while by itself. */
export function stillBlocked(b: { readonly who?: string; readonly since: string } | undefined, now: string): boolean {
  if (b === undefined) return false;
  return b.who !== "wait" || Date.parse(now) - Date.parse(b.since) < WAIT_HOLD_MINUTES * 60_000;
}

export interface Metrics {
  readonly window_days: number;
  readonly runs: number;
  readonly merged: number;
  readonly escalated: number;
  /** Absent when no merge in the window was measured: nothing was measured, which is not "every merge needed edits". */
  readonly automation_rate?: number;
  readonly revert_rate: number;
  readonly spend_usd: number;
  readonly cycle_time_p50_sec: number;
  readonly cycle_time_p90_sec: number;
  readonly human_interactions_per_pr: number | null;
  readonly by_pipeline: Readonly<Record<string, { runs: number; merged: number; spend_usd: number; revert_rate: number }>>;
  /** Hardening stops after this many finished runs in a row with no merged change. */
  readonly hardening_breaker?: HardeningBreaker;
}

export interface HardeningBreaker {
  readonly tripped: boolean;
  /** Finished hardening runs in a row, newest first, with nothing merged. */
  readonly streak: number;
  readonly limit: number;
}

/** Ten hardening runs bought no merged change in the data this default comes from, so five in a row is enough to stop. */
export const HARDENING_BREAKER_LIMIT = 5;

/**
 * The circuit breaker (FEEDBACK_V3 8.3): after `limit` finished hardening runs
 * in a row without a merged PR, stop starting more and say so. A merge, from
 * any of the runs counted, resets it. Running runs are not yet an outcome.
 */
export function hardeningBreaker(runs: readonly RunSummary[], limit = HARDENING_BREAKER_LIMIT): HardeningBreaker {
  const done = runs
    .filter((r) => r.pipeline === "hardening" && r.outcome !== "running")
    .sort((a, b) => Date.parse(b.ended_at) - Date.parse(a.ended_at));
  let streak = 0;
  for (const r of done) {
    if (r.outcome === "merged") break;
    streak += 1;
  }
  return { tripped: streak >= limit, streak, limit };
}

export interface RollupResult {
  readonly metrics: Metrics;
  readonly openItems: readonly WorkItemSummary[];
  readonly recentItems: readonly WorkItemSummary[];
  /** Work items to dispatch now, because slots are free. */
  readonly dispatch: readonly string[];
  readonly dispatchReason: string;
}

export const OPEN_STATUSES = new Set(["queued", "running", "in_review", "queued_to_merge", "escalated", "waiting_trust", "needs_info", "in_conversation"]);

function withinWindow(at: string, now: string, days: number): boolean {
  const t = Date.parse(at);
  const n = Date.parse(now);
  if (Number.isNaN(t) || Number.isNaN(n)) return false;
  return n - t <= days * 86_400_000;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export function runRollup(input: RollupInput): RollupResult {
  const inWindow = input.runs.filter((r) => withinWindow(r.ended_at, input.now, input.windowDays));

  // A run recorded as merged counts only while its work item is merged too. A run an older runner
  // closed by mistake (another item's PR merging) would otherwise be a merge nobody made.
  const itemStatus = new Map(input.workItems.map((i) => [i.id, i.status] as const));
  const merged = inWindow.filter((r) => {
    if (r.outcome !== "merged") return false;
    const st = r.work_item === undefined ? undefined : itemStatus.get(r.work_item);
    return st === undefined || st === "merged";
  });
  // Every merge of a factory PR counts, in every pipeline, by anyone or by
  // auto-merge. Nothing ever wrote actor_kind "agent", so the count was zero.
  const agentMerged = merged.filter((r) => r.actor_kind !== "human");
  // Measured at the merge from the PR itself: no commit by a person and no
  // change request. A merge nobody measured is not counted either way.
  const editedByPerson = (r: RunSummary): boolean | null =>
    r.needed_no_human_changes !== undefined
      ? !r.needed_no_human_changes
      : r.human_interactions?.human_commits === undefined || r.human_interactions.change_requests === undefined
        ? null
        : r.human_interactions.human_commits > 0 || r.human_interactions.change_requests > 0;
  const measuredMerges = agentMerged.filter((r) => editedByPerson(r) !== null);
  const noHumanChanges = measuredMerges.filter((r) => editedByPerson(r) === false);
  const reverted = agentMerged.filter((r) => r.reverted === true);

  // Automation rate = merged factory PRs that needed no human code changes
  // over all merged PRs (doc 09).
  const automation_rate = measuredMerges.length === 0 ? undefined : round3(noHumanChanges.length / measuredMerges.length);
  // Revert rate = factory PRs reverted within 14 days over factory PRs merged.
  const revert_rate = agentMerged.length === 0 ? 0 : round3(reverted.length / agentMerged.length);

  const byPipeline: Record<string, { runs: number; merged: number; spend_usd: number; revert_rate: number }> = {};
  for (const r of inWindow) {
    const b = (byPipeline[r.pipeline] ??= { runs: 0, merged: 0, spend_usd: 0, revert_rate: 0 });
    b.runs += 1;
    if (r.outcome === "merged") b.merged += 1;
    b.spend_usd = round2(b.spend_usd + r.cost_usd);
  }
  for (const [pipeline, b] of Object.entries(byPipeline)) {
    const pMerged = agentMerged.filter((r) => r.pipeline === pipeline);
    const pReverted = pMerged.filter((r) => r.reverted === true);
    b.revert_rate = pMerged.length === 0 ? 0 : round3(pReverted.length / pMerged.length);
  }

  // Human interactions per PR, over the merged factory PRs that recorded a
  // count. Null when none did: an unmeasured window reported as zero would
  // read as a factory nobody had to steer, which is the opposite of the truth.
  const measured = agentMerged
    .map((r) => r.human_interactions?.total)
    .filter((n): n is number => typeof n === "number");
  const human_interactions_per_pr =
    measured.length === 0 ? null : round2(measured.reduce((a, b) => a + b, 0) / measured.length);

  // Cycle time = work item created -> merged.
  const cycleTimes: number[] = [];
  for (const item of input.workItems) {
    if (item.merged_at === undefined) continue;
    if (!withinWindow(item.merged_at, input.now, input.windowDays)) continue;
    const d = (Date.parse(item.merged_at) - Date.parse(item.created_at)) / 1000;
    if (Number.isFinite(d) && d >= 0) cycleTimes.push(Math.round(d));
  }
  cycleTimes.sort((a, b) => a - b);

  const openItems = input.workItems.filter((i) => OPEN_STATUSES.has(i.status));
  // Recent: merged, or closed without merging, in the last 30 days. A closed
  // one stays visible so what waited on it (a sandbox report) can see it ended.
  const recentItems = input.workItems.filter((i) => {
    const at = i.merged_at ?? i.closed_at;
    return at !== undefined && !OPEN_STATUSES.has(i.status) && withinWindow(at, input.now, 30);
  });

  // Dispatch queued items when slots are free. This is the backstop that keeps
  // a cancelled run from stalling the queue.
  const queued: QueuedItem[] = openItems
    .filter((i) => i.status === "queued" && !stillBlocked(i.blocked, input.now) && input.activeItems?.has(i.id) !== true)
    .map((i) => ({ work_item: i.id, pipeline: i.pipeline, priority: i.priority, created_at: i.created_at }));

  const breaker = hardeningBreaker(input.runs);
  const dispatch = input.repoBlocked === true
    ? { dispatch: [] as string[], reason: "GitHub is not starting jobs, so nothing new is started" }
    : chooseDispatches(queued, {
    maxRuns: input.maxRuns,
    running: input.runningRuns,
    pausedPipelines: breaker.tripped && !input.pausedPipelines.includes("hardening") ? [...input.pausedPipelines, "hardening"] : input.pausedPipelines,
    ...(input.setupFinished === undefined ? {} : { setupFinished: input.setupFinished }),
  });

  return {
    metrics: {
      window_days: input.windowDays,
      runs: inWindow.length,
      merged: merged.length,
      escalated: inWindow.filter((r) => r.escalated).length,
      ...(automation_rate === undefined ? {} : { automation_rate }),
      human_interactions_per_pr,
      revert_rate,
      // The shared sum, each run's charges dated by when it ended.
      spend_usd: spentIn(inWindow.map((r) => ({ at: r.ended_at, cost_usd: r.cost_usd })), daysWindow(input.now, input.windowDays)),
      cycle_time_p50_sec: percentile(cycleTimes, 50),
      cycle_time_p90_sec: percentile(cycleTimes, 90),
      by_pipeline: byPipeline,
      hardening_breaker: breaker,
    },
    openItems,
    recentItems,
    dispatch: dispatch.dispatch,
    dispatchReason: dispatch.reason,
  };
}

function round2(n: number): number { return Math.round(n * 100) / 100; }

/**
 * The spend the index should show.
 *
 * Finished run files stay the source when any run file exists. A rollup with
 * no run files used to write 0 even when budget.json had this month's charges.
 *
 * @param runFileSpend - spend summed from run files in the window
 * @param runFileCount - how many run files were on the data ref
 * @param budgetSpend - this month's total in budget.json
 */
export function indexSpend(runFileSpend: number, runFileCount: number, budgetSpend: number): number {
  if (runFileCount === 0 && budgetSpend > 0) return round2(budgetSpend);
  return round2(runFileSpend);
}

/**
 * This month's charges in a budget file. Another month, or a missing file, is 0.
 *
 * @param doc - budget.json, or null when it has not been written
 * @param now - the rollup's clock, ISO-8601
 */
export function budgetMonthSpend(
  doc: { readonly month?: string; readonly spent_usd?: Readonly<Record<string, number>> } | null,
  now: string,
): number {
  if (doc === null || doc.month !== now.slice(0, 7) || doc.spent_usd === undefined) return 0;
  return round2(Object.values(doc.spent_usd).reduce((a, b) => a + (typeof b === "number" ? b : 0), 0));
}
function round3(n: number): number { return Math.round(n * 1000) / 1000; }

/* ------------------------------------------------------------------- budget */

export interface BudgetState {
  readonly limitUsd: number;
  readonly limitMinutes: number | null;
  readonly shares: Readonly<Record<"product_work" | "gardening" | "review_and_benchmarks", number>>;
  readonly spentUsd: Readonly<Record<string, number>>;
  readonly spentMinutes: Readonly<Record<string, number>>;
  readonly productHardStopPct: number;
  /** When given, the pipelines that cannot start a run now, decided from the budget record. */
  readonly paused?: readonly Pipeline[];
}

const SHARE_OF: Readonly<Record<Pipeline, "product_work" | "gardening" | "review_and_benchmarks">> = {
  product_work: "product_work",
  conflict: "product_work",
  gardening: "gardening",
  hardening: "gardening",
  definition: "review_and_benchmarks",
  // Filed for a person, never run, so it spends nothing (fix 8).
  factory_health: "review_and_benchmarks",
};

/**
 * Each pipeline pauses when either of its shares is used. Product work may
 * also use what the others left unspent, up to the hard stop (doc 07).
 */
export function pausedPipelines(state: BudgetState): readonly Pipeline[] {
  if (state.paused !== undefined) return state.paused;
  const paused: Pipeline[] = [];
  const totalUsd = Object.values(state.spentUsd).reduce((a, b) => a + b, 0);
  const totalMin = Object.values(state.spentMinutes).reduce((a, b) => a + b, 0);

  for (const pipeline of Object.keys(SHARE_OF) as Pipeline[]) {
    const share = SHARE_OF[pipeline];
    const usdShare = (state.limitUsd * state.shares[share]) / 100;
    const spentUsd = state.spentUsd[share] ?? 0;

    const minShare = state.limitMinutes === null ? null : (state.limitMinutes * state.shares[share]) / 100;
    const spentMin = state.spentMinutes[share] ?? 0;

    if (share === "product_work") {
      // Product work may spend into the others' unspent shares, then stops at
      // the hard stop on either limit.
      const hardUsd = (state.limitUsd * state.productHardStopPct) / 100;
      const hardMin = state.limitMinutes === null ? null : (state.limitMinutes * state.productHardStopPct) / 100;
      if (totalUsd >= hardUsd) { paused.push(pipeline); continue; }
      if (hardMin !== null && totalMin >= hardMin) { paused.push(pipeline); continue; }
      continue;
    }

    if (spentUsd >= usdShare) { paused.push(pipeline); continue; }
    if (minShare !== null && spentMin >= minShare) { paused.push(pipeline); continue; }
  }
  return paused;
}
