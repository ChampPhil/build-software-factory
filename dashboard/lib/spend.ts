import { SHARE_OF, type ShareUse } from "./metrics";
import type { Pipeline, RunFile } from "./types";

/**
 * `budget.json` on the factory data ref (schema `budget/2`).
 *
 * This is the runner's own ledger of the month, including setup. It is not
 * the index, and it is not the per-step files.
 *
 * spent_usd: dollars charged this month, keyed by pipeline name, plus setup.
 */
export interface BudgetFile {
  readonly schema?: string;
  readonly month?: string;
  readonly spent_usd?: Readonly<Record<string, unknown>>;
  /** Holds for steps running now: the most each may still cost. */
  readonly inflight?: readonly { readonly role?: string; readonly agent_ceiling_usd?: number; readonly detection_ceiling_usd?: number }[];
}

/** What running steps hold against the budget, and how many there are. */
export function heldFromBudget(file: BudgetFile | null | undefined): { readonly usd: number; readonly steps: number } {
  const list: NonNullable<BudgetFile["inflight"]> = Array.isArray(file?.inflight) ? (file.inflight as NonNullable<BudgetFile["inflight"]>) : [];
  const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return { usd: Math.round(list.reduce((a: number, f) => a + n(f.agent_ceiling_usd) + n(f.detection_ceiling_usd), 0) * 100) / 100, steps: list.length };
}

/** One step record the runner writes at `steps/<run>/<role>-<attempt>.json`. */
export interface StepRecord {
  readonly role: string;
  readonly run_id: string;
  readonly attempt?: number;
  readonly at: string;
  readonly cost_usd: number;
  readonly duration_sec?: number;
  readonly billed_minutes?: number | null | undefined;
}

const monthOf = (iso: string): string => iso.slice(0, 7);

/** What the factory spent in a month: the sum of every step record, nothing else. */
export function spendFromSteps(steps: readonly StepRecord[], month: string): number {
  const total = steps.filter((s) => monthOf(s.at) === month).reduce((n, s) => n + (s.cost_usd ?? 0), 0);
  return Math.round(total * 100) / 100;
}

/** Billed Actions minutes for the month, counting only steps that were measured. */
export function minutesFromSteps(steps: readonly StepRecord[], month: string): number {
  return steps.filter((s) => monthOf(s.at) === month).reduce((n, s) => n + (s.billed_minutes ?? 0), 0);
}

/** A share's use is its spend divided by its slice of `monthly_usd` from budget.json. */
export function shareFraction(spentUsd: number, monthlyUsd: number, sharePercent: number): number {
  const allowance = (monthlyUsd * sharePercent) / 100;
  return allowance <= 0 ? 0 : spentUsd / allowance;
}

/**
 * The request-to-PR times of the runs that opened a pull request, in seconds, sorted.
 * Both the typical time and the slowest-one-in-ten come from this one list.
 */
function prSeconds(runs: readonly Pick<RunFile, "started_at" | "ended_at" | "pr">[]): number[] {
  return runs
    .filter((r) => r.pr !== null && r.pr !== undefined)
    .map((r) => (Date.parse(r.ended_at) - Date.parse(r.started_at)) / 1000)
    .filter((n) => Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
}

/** Linear-interpolated percentile (0..1) of a sorted list; the median is 0.5. */
function percentile(sorted: readonly number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/**
 * The typical request-to-PR time and the 90th percentile, computed together from
 * the same runs, so the 90th is never below the median. Null when no run opened a PR.
 */
export function cycleStats(runs: readonly Pick<RunFile, "started_at" | "ended_at" | "pr">[]): { readonly medianSec: number; readonly p90Sec: number; readonly runs: number } | null {
  const secs = prSeconds(runs);
  if (secs.length === 0) return null;
  const medianSec = percentile(secs, 0.5);
  return { medianSec, p90Sec: Math.max(medianSec, percentile(secs, 0.9)), runs: secs.length };
}

/** Median seconds from start to end over the runs that opened a pull request. */
export function medianRequestToPr(runs: readonly Pick<RunFile, "started_at" | "ended_at" | "pr">[]): number | null {
  return cycleStats(runs)?.medianSec ?? null;
}

const FAILED = new Set(["failed", "cancelled", "stalled"]);

/**
 * Figures about a set of run files, computed once so every page that shows
 * the same thing (Spend, Runs, Requests) reads the same number.
 */
export function runFigures(runs: readonly Pick<RunFile, "outcome" | "cost_usd">[]): {
  readonly count: number;
  readonly merged: number;
  readonly failed: number;
  readonly costUsd: number;
  readonly lostToFailedUsd: number;
} {
  const failed = runs.filter((r) => FAILED.has(r.outcome));
  return {
    count: runs.length,
    merged: runs.filter((r) => r.outcome === "merged").length,
    failed: failed.length,
    costUsd: cents(runs.reduce((n, r) => n + (r.cost_usd ?? 0), 0)),
    lostToFailedUsd: cents(failed.reduce((n, r) => n + (r.cost_usd ?? 0), 0)),
  };
}

/** The failed attempts, costliest first: the runs money was lost on, for the pace's "main reason" and its links. */
export function failedAttempts<R extends Pick<RunFile, "id" | "outcome" | "cost_usd">>(runs: readonly R[], limit = 3): { readonly top: readonly R[]; readonly count: number; readonly lostUsd: number } {
  const failed = runs.filter((r) => FAILED.has(r.outcome) && (r.cost_usd ?? 0) > 0).sort((a, b) => b.cost_usd - a.cost_usd);
  return { top: failed.slice(0, limit), count: failed.length, lostUsd: cents(failed.reduce((n, r) => n + r.cost_usd, 0)) };
}

/**
 * What each hardening run bought, next to what it cost: a merged change, a pull request opened, or
 * nothing ("no change merged"), so a person can see what the money produced.
 */
export function hardeningOutcomes(runs: readonly Pick<RunFile, "id" | "work_item" | "pipeline" | "outcome" | "cost_usd" | "pr">[]): readonly { readonly id: string; readonly workItem: string; readonly costUsd: number; readonly outcome: string }[] {
  return runs
    .filter((r) => r.pipeline === "hardening")
    .map((r) => ({
      id: r.id,
      workItem: r.work_item,
      costUsd: r.cost_usd ?? 0,
      outcome:
        r.outcome === "merged"
          ? r.pr != null ? `merged in #${r.pr}` : "merged"
          : r.outcome === "draft_pr"
            ? r.pr != null ? `opened #${r.pr}, not merged` : "opened a pull request, not merged"
            : r.outcome === "escalated"
              ? "handed to you, no change merged"
              : FAILED.has(r.outcome)
                ? "failed, no change merged"
                : r.outcome === "no_action"
                  ? "found nothing to change"
                  : "no change merged",
    }));
}

/**
 * The sentence under the budget bar. Over budget it says when the budget runs out and what happens
 * then; under budget it says where the month ends.
 *
 * overBudget: the projection passes the budget. runsOutDay: day of the month it runs out, or null if unknown.
 * projected: the projected month-end spend, already formatted as money.
 */
export function paceSentence(overBudget: boolean, runsOutDay: number | null, projected: string): string {
  if (!overBudget) return `At this pace the month ends near ${projected}.`;
  return `At this pace the budget runs out${runsOutDay !== null ? ` around day ${runsOutDay}` : ""}, and runs stop until the next month.`;
}

/**
 * The day of the month the budget runs out at the current pace, or null when
 * it will not run out this month (or the pace is not known).
 *
 * basis: spend the pace is measured from (excluding one-time setup).
 * spent: everything charged so far.
 */
export function budgetRunsOutDay(basis: number, spent: number, budget: number, dayOfMonth: number, daysInMonth: number): number | null {
  if (budget <= 0 || dayOfMonth < 1) return null;
  if (spent >= budget) return dayOfMonth;
  const perDay = basis / dayOfMonth;
  if (perDay <= 0) return null;
  const day = Math.ceil(dayOfMonth + (budget - spent) / perDay);
  return day > daysInMonth ? null : day;
}

/** The outcome a person sees: "Opened PR #N" when the run opened one, never "Failed". */
export function outcomeLabel(run: Pick<RunFile, "outcome" | "pr">, fallback: string): string {
  if (run.pr !== null && run.pr !== undefined) return `Opened PR #${run.pr}`;
  return fallback;
}

/**
 * What each share of the budget spent this month, from the step records: every
 * step is charged to the share of the pipeline its run belongs to. A step whose
 * run is not known (older than the runs read) is left out rather than guessed.
 */
export function spentByShare(
  steps: readonly StepRecord[],
  pipelineOfRun: Readonly<Record<string, Pipeline>>,
  month: string,
): Record<ShareUse["share"], number> {
  const out: Record<ShareUse["share"], number> = { product_work: 0, gardening: 0, review_and_benchmarks: 0 };
  for (const s of steps) {
    if (monthOf(s.at) !== month) continue;
    const pipeline = pipelineOfRun[s.run_id];
    if (pipeline === undefined) continue;
    const share = SHARE_OF[pipeline];
    if (share === undefined) continue;
    out[share] += s.cost_usd ?? 0;
  }
  for (const k of Object.keys(out) as ShareUse["share"][]) out[k] = Math.round(out[k] * 100) / 100;
  return out;
}

/**
 * Which share a `budget.json` spend key counts against. This is the runner's
 * `shareOf` (runner/src/commands/budget.ts); a test asserts the two agree.
 * Setup and any other key count only against the total.
 */
export function shareOfKey(key: string): ShareUse["share"] | null {
  switch (key) {
    case "product_work":
    case "conflict":
      return "product_work";
    case "gardening":
    case "hardening":
      return "gardening";
    case "review":
    case "definition":
    case "review_and_benchmarks":
      return "review_and_benchmarks";
    default:
      return null;
  }
}

/** Keys in `spent_usd` that carry money but are in no share bar and are not the named one-time setup. */
export function uncountedBudgetKeys(spent: Readonly<Record<string, unknown>> | null | undefined): string[] {
  return Object.entries(spent ?? {})
    .filter(([k, v]) => typeof v === "number" && Number.isFinite(v) && v > 0 && shareOfKey(k) === null && k !== "setup")
    .map(([k]) => k);
}

/**
 * The one-time setup charge, in dollars rounded to cents.
 *
 * This is the `setup` key only. A later sandbox update is a different key
 * (`sandbox_upkeep`) and stays out of this number, so the one-time row does
 * not grow every time a journey is added. A missing or non-numeric key is
 * zero, which the page treats as "there is no setup charge to name."
 *
 * spent: the `spent_usd` object from budget.json, or null when the file has none.
 */
export function oneTimeSetupUsd(spent: Readonly<Record<string, unknown>> | null | undefined): number {
  const value = spent?.["setup"];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return cents(value);
}

/**
 * What the factory spent after the one-time setup charge.
 *
 * The pace line uses this. Setup is a single charge, so projecting the
 * month from the headline would treat it as a burn rate. Never negative:
 * a setup figure larger than the total (a partial read) contributes nothing
 * further.
 *
 * total: the headline total, in dollars.
 * setup: the one-time setup charge, in dollars.
 */
export function spendAsideFromSetup(total: number, setup: number): number {
  if (!Number.isFinite(total) || !Number.isFinite(setup)) return 0;
  return cents(Math.max(0, total - setup));
}

const cents = (n: number): number => Math.round(n * 100) / 100;

/**
 * The month's spend from `budget.json`, in dollars rounded to cents.
 *
 * Every finite amount in `spent_usd` counts, including setup, which is not
 * one of the three share bars. A missing file or a file with no finite
 * amounts returns null, so the page can fall back instead of painting a
 * made-up zero.
 *
 * spent: the `spent_usd` object from budget.json, or null when the file has none.
 */
export function spendFromBudget(spent: Readonly<Record<string, unknown>> | null | undefined): number | null {
  if (spent == null) return null;
  let total = 0;
  let any = false;
  // Skip NaN, Infinity, and non-numbers. They are not charges.
  for (const value of Object.values(spent)) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    total += value;
    any = true;
  }
  return any ? cents(total) : null;
}

/**
 * The three share bars, taken from `budget.json` when those keys exist.
 *
 * `product_work`, `gardening`, and `review_and_benchmarks` are copied when
 * at least one of them is a finite amount. A key that is missing stays at
 * zero. Setup and other pipeline names are not share bars. Undefined when
 * none of the three keys has a finite amount, so step records may fill in.
 *
 * spent: the `spent_usd` object from budget.json, or null when the file has none.
 */
export function sharesFromBudget(
  spent: Readonly<Record<string, unknown>> | null | undefined,
): Record<ShareUse["share"], number> | undefined {
  if (spent == null) return undefined;
  const out: Record<ShareUse["share"], number> = { product_work: 0, gardening: 0, review_and_benchmarks: 0 };
  let any = false;
  for (const [key, value] of Object.entries(spent)) {
    const share = shareOfKey(key);
    if (share === null || typeof value !== "number" || !Number.isFinite(value)) continue;
    out[share] += value;
    any = true;
  }
  if (!any) return undefined;
  for (const k of Object.keys(out) as ShareUse["share"][]) out[k] = cents(out[k]);
  return out;
}

/** Where the Spend page's big number came from. */
export type SpendSource = "budget" | "steps" | "index";

export interface SpendChoice {
  readonly amount: number;
  readonly source: SpendSource;
}

/**
 * The number the Spend page shows for this month.
 *
 * `budget.json` wins whenever it has a finite total, because that file
 * includes setup and does not depend on `recent_runs`. Step records are
 * shown only when the budget file has no amounts and the index named some
 * runs. An empty recent-runs list never contributes a zero.
 *
 * budgetSpent: the cent-rounded total from budget.json, or null when that file has no amounts.
 * stepSpent: the cent-rounded total of this month's step records, or null when there are none.
 * recentRunIds: run ids from the index. Empty means step files were not a real sample.
 * indexSpent: the spend figure on index.json, used when neither record above is available.
 */
export function headlineSpend(input: {
  readonly budgetSpent: number | null;
  readonly stepSpent: number | null;
  readonly recentRunIds: readonly string[];
  readonly indexSpent: number;
}): SpendChoice {
  if (input.budgetSpent !== null && Number.isFinite(input.budgetSpent)) {
    return { amount: input.budgetSpent, source: "budget" };
  }
  // Step files are fetched only for recent_runs. An empty list must not
  // report zero while budget.json, or the index, has the real figure.
  if (input.recentRunIds.length > 0 && input.stepSpent !== null && Number.isFinite(input.stepSpent)) {
    return { amount: input.stepSpent, source: "steps" };
  }
  const index = Number.isFinite(input.indexSpent) ? input.indexSpent : 0;
  return { amount: index, source: "index" };
}
