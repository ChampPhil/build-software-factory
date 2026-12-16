import type {
  IndexFile, LedgerFile, LiveFile, RunFile, DailyPoint, Pipeline,
  BaselinesFile, CoverageFile, ReviewFile,
} from "./types.js";

/**
 * What the dashboard displays, derived from the factory's own records.
 *
 * Kept apart from the components so the arithmetic can be tested: a tile that
 * silently reports 0% when it means "not measured yet" is worse than one that
 * says so, and that difference lives here rather than in the markup.
 */

/** A number the dashboard can show, or an honest absence. */
export type Measure =
  | { readonly known: true; readonly value: number }
  | { readonly known: false; readonly why: string };

export const unknown = (why: string): Measure => ({ known: false, why });
export const known = (value: number): Measure => ({ known: true, value });

export interface Headline {
  readonly autonomy: Measure;
  readonly cycleTimeP50: Measure;
  readonly cycleTimeP90: Measure;
  readonly costPerPr: Measure;
  readonly spendUsd: Measure;
  readonly budgetUsd: Measure;
  readonly actionsMinutes: Measure;
  readonly actionsMinutesLimit: Measure;
  readonly revertRate: Measure;
  readonly humanInteractionsPerPr: Measure;
}

/**
 * The headline row. Every tile distinguishes "zero" from "nothing to measure",
 * because a new factory legitimately has no merged PRs and an autonomy tile
 * reading 0% would be a lie about the same situation.
 */
export function headline(index: IndexFile | null): Headline {
  if (index === null) {
    const why = "No factory data yet.";
    return {
      autonomy: unknown(why), cycleTimeP50: unknown(why), cycleTimeP90: unknown(why),
      costPerPr: unknown(why), spendUsd: unknown(why), budgetUsd: unknown(why),
      actionsMinutes: unknown(why), actionsMinutesLimit: unknown(why), revertRate: unknown(why),
      humanInteractionsPerPr: unknown(why),
    };
  }
  const m = index.metrics;
  const merged = m.merged ?? 0;

  return {
    autonomy:
      merged === 0
        ? unknown("No merged pull requests yet.")
        : known(m.automation_rate ?? 0),
    cycleTimeP50:
      m.cycle_time_p50_sec === undefined || merged === 0
        ? unknown("Nothing has been merged yet.")
        : known(m.cycle_time_p50_sec),
    cycleTimeP90:
      m.cycle_time_p90_sec === undefined || merged === 0
        ? unknown("Nothing has been merged yet.")
        : known(m.cycle_time_p90_sec),
    costPerPr:
      merged === 0 || m.spend_usd === undefined
        ? unknown("No merged pull requests yet.")
        : known(Math.round((m.spend_usd / merged) * 100) / 100),
    // Null from the rollup means no merged PR in the window recorded a count.
    // Showing 0 would read as a factory nobody had to steer.
    humanInteractionsPerPr:
      m.human_interactions_per_pr === undefined || m.human_interactions_per_pr === null
        ? unknown(
            merged === 0
              ? "No merged pull requests yet."
              : "Not measured on the pull requests merged in this window.",
          )
        : known(m.human_interactions_per_pr),
    spendUsd: m.spend_usd === undefined ? unknown("Not recorded.") : known(m.spend_usd),
    budgetUsd: m.budget_usd === undefined ? unknown("No budget set.") : known(m.budget_usd),
    actionsMinutes:
      m.actions_minutes === undefined ? unknown("Not recorded.") : known(m.actions_minutes),
    actionsMinutesLimit:
      m.actions_minutes_limit === undefined || m.actions_minutes_limit === null
        ? unknown("Public repo: standard runners are free.")
        : known(m.actions_minutes_limit),
    revertRate:
      (m.merged ?? 0) === 0 ? unknown("No merged pull requests yet.") : known(m.revert_rate ?? 0),
  };
}

/**
 * Month-to-date spend projected to month end, straight-line from the days
 * elapsed. Deliberately simple: a cleverer projection would imply a
 * confidence the data does not support.
 */
export function projectToMonthEnd(spentSoFar: number, now: Date): Measure {
  const day = now.getUTCDate();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  if (day < 3) return unknown("Too early in the month to project.");
  return known(Math.round((spentSoFar / day) * daysInMonth * 100) / 100);
}

/**
 * Budget use against the monthly cap, and against the higher cap product
 * work (and fixing a merge conflict, the same urgent kind of work) may spend
 * into, since that is work a person is waiting on. There is no longer a
 * three-way split of the budget: every pipeline draws on the same pool, and
 * only urgent work gets the grace above it.
 */
export interface BudgetUse {
  readonly label: "everything" | "urgent work's grace";
  readonly spentUsd: number;
  readonly allowanceUsd: number;
  readonly fraction: number;
  readonly paused: boolean;
}

const URGENT_PIPELINES: ReadonlySet<Pipeline> = new Set(["product_work", "conflict"]);

export function budgetUse(
  index: IndexFile | null,
  monthlyUsd: number,
  productHardStopPct: number,
  /** What was actually spent in total, from the step records. When given, it replaces the index's per-pipeline total. */
  spentOverride?: number,
): readonly BudgetUse[] {
  const byPipeline = index?.metrics.by_pipeline ?? {};
  let total = 0;
  let totalPaused = false;
  let urgentPaused = false;
  for (const [pipeline, metrics] of Object.entries(byPipeline)) {
    total += metrics.spend_usd ?? 0;
    if (metrics.paused === true) {
      if (URGENT_PIPELINES.has(pipeline as Pipeline)) urgentPaused = true;
      else totalPaused = true;
    }
  }
  if (spentOverride !== undefined) total = spentOverride;
  const spent = Math.round(total * 100) / 100;
  const cap = Math.round(monthlyUsd * 100) / 100;
  const hardStop = Math.round((monthlyUsd * productHardStopPct) / 100 * 100) / 100;
  return [
    { label: "everything", spentUsd: spent, allowanceUsd: cap, fraction: cap === 0 ? 0 : Math.min(2, spent / cap), paused: totalPaused },
    { label: "urgent work's grace", spentUsd: spent, allowanceUsd: hardStop, fraction: hardStop === 0 ? 0 : Math.min(2, spent / hardStop), paused: urgentPaused },
  ];
}

/* ------------------------------------------------------------- the live board */

export const STATIONS = [
  "Queued", "Triage", "Spec", "Build", "Gates", "Draft PR", "Merge queue",
] as const;
export type Station = (typeof STATIONS)[number];

export interface BoardCard {
  readonly workItem: string;
  readonly pipeline: Pipeline;
  readonly station: Station;
  readonly step?: string;
  readonly attempt?: number;
  readonly of?: number;
  readonly startedAt?: string;
  readonly costUsd?: number;
  readonly pr?: number | null;
  readonly escalated: boolean;
}

/**
 * Places each in-flight work item at a station.
 *
 * The live files are the truth for anything running, because they are written
 * at each step change; the ledger covers what is queued or waiting, which has
 * no live file. Where both describe the same item, live wins.
 */
export function board(
  ledger: LedgerFile | null,
  live: readonly LiveFile[],
): readonly BoardCard[] {
  const cards = new Map<string, BoardCard>();

  for (const item of ledger?.open ?? []) {
    cards.set(item.work_item, {
      workItem: item.work_item,
      pipeline: item.pipeline,
      station: stationForStatus(item.status),
      ...(item.created_at === undefined ? {} : { startedAt: item.created_at }),
      pr: item.pr ?? null,
      escalated: item.status === "escalated",
    });
  }

  for (const l of live) {
    const existing = cards.get(l.work_item);
    cards.set(l.work_item, {
      workItem: l.work_item,
      pipeline: l.pipeline,
      station: stationForStep(l.step),
      step: l.step,
      ...(l.attempt === undefined ? {} : { attempt: l.attempt }),
      ...(l.of === undefined ? {} : { of: l.of }),
      startedAt: l.started_at,
      ...(l.cost_usd_so_far === undefined ? {} : { costUsd: l.cost_usd_so_far }),
      pr: existing?.pr ?? null,
      escalated: existing?.escalated ?? false,
    });
  }

  return [...cards.values()];
}

function stationForStatus(status: string): Station {
  switch (status) {
    case "queued":
    case "waiting_trust":
    case "needs_info":
      return "Queued";
    case "in_review":
      return "Draft PR";
    case "queued_to_merge":
      return "Merge queue";
    case "escalated":
      return "Draft PR";
    default:
      return "Build";
  }
}

function stationForStep(step: LiveFile["step"]): Station {
  switch (step) {
    case "starting":
    case "sandbox":
      return "Queued";
    case "triage":
    case "talk":
    case "brainstorm":
      return "Triage";
    case "spec": return "Spec";
    case "build":
    case "builder":
    case "hardener":
      return "Build";
    case "check":
    case "gate":
    case "verifier":
    case "briefer":
    case "scorer":
      return "Gates";
    case "merge": return "Merge queue";
  }
}

export function groupByStation(cards: readonly BoardCard[]): Readonly<Record<Station, readonly BoardCard[]>> {
  const out = Object.fromEntries(STATIONS.map((s) => [s, [] as BoardCard[]])) as Record<Station, BoardCard[]>;
  for (const c of cards) out[c.station].push(c);
  for (const s of STATIONS) {
    out[s].sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  }
  return out;
}

/* ------------------------------------------------------------- the ratchet */

export interface RatchetBar {
  readonly rule: string;
  readonly atSetup: number;
  readonly now: number;
  /** 0 at setup, 1 when the rule is clear. */
  readonly progress: number;
  readonly retired: boolean;
  readonly files: number;
}

/**
 * Cleanup progress per baselined rule. `atSetup` comes from the recorded
 * count, `now` from the live one, so a bar that has not moved is visible as
 * exactly that rather than as an absent bar.
 */
export function ratchetBars(
  setup: BaselinesFile | null,
  current: BaselinesFile | null,
): readonly RatchetBar[] {
  const setupRules = setup?.rules ?? {};
  const nowRules = current?.rules ?? {};
  const rules = new Set([...Object.keys(setupRules), ...Object.keys(nowRules)]);

  const bars: RatchetBar[] = [];
  for (const rule of rules) {
    const atSetup = setupRules[rule]?.count ?? 0;
    const nowEntry = nowRules[rule];
    const now = nowEntry?.count ?? 0;
    const retired = nowEntry?.retired === true || (atSetup > 0 && now === 0);
    bars.push({
      rule,
      atSetup,
      now,
      progress: atSetup === 0 ? 1 : Math.max(0, Math.min(1, (atSetup - now) / atSetup)),
      retired,
      files: Object.keys(nowEntry?.by_file ?? {}).length,
    });
  }
  // Most still to do first: that is the order someone wants to act on.
  return bars.sort((a, b) => b.now - a.now || a.rule.localeCompare(b.rule));
}

/**
 * The coverage gauge: where the floor sits, where the high mark sits, and
 * where coverage is now. The point of showing all three is that the floor only
 * ever rises, which is invisible from a single percentage.
 */
export interface CoverageGauge {
  readonly floor: number;
  readonly high: number;
  readonly diffMin: number;
  readonly skips: number;
  readonly skipCap: number;
  readonly headroom: number;
}

export function coverageGauge(coverage: CoverageFile | null): CoverageGauge | null {
  if (coverage === null) return null;
  return {
    floor: coverage.floor_pct,
    high: coverage.high_pct,
    diffMin: coverage.diff_min_pct,
    skips: coverage.skips.count,
    skipCap: coverage.skips.cap,
    headroom: Math.round((coverage.high_pct - coverage.floor_pct) * 10) / 10,
  };
}

/* ----------------------------------------------------------------- run detail */

export interface TimelineRow {
  readonly label: string;
  readonly kind: "step" | "gate";
  readonly result: "pass" | "fail" | "skipped" | "ok" | "error" | "timeout" | "refused" | "unknown";
  readonly attempt?: number;
  readonly durationSec?: number;
  readonly costUsd?: number;
  readonly model?: string;
}

/** One row per step and gate attempt, in the order they happened. */
export function timeline(run: RunFile): readonly TimelineRow[] {
  const rows: TimelineRow[] = [];
  for (const s of run.steps) {
    rows.push({
      label: s.role,
      kind: "step",
      result: s.exit ?? "unknown",
      ...(s.attempt === undefined ? {} : { attempt: s.attempt }),
      ...(s.duration_sec === undefined ? {} : { durationSec: s.duration_sec }),
      ...(s.cost_usd === undefined ? {} : { costUsd: s.cost_usd }),
      ...(recordedModel(s.model) === null ? {} : { model: s.model as string }),
    });
  }
  for (const g of run.gates) {
    rows.push({
      label: g.gate === "static" ? "Gate 1 · static" : g.gate === "agent" ? "Gate 2 · agent verification" : "Gate 2 · verification",
      kind: "gate",
      result: g.result,
      attempt: g.attempt,
    });
  }
  return rows;
}

/**
 * One line of the "What it cost" table.
 *
 * Each measured field is `null` when the factory never recorded it for that
 * step. A missing figure is not a zero: showing "0 in, 0 out" for a step that
 * cost five dollars would say something that did not happen.
 *
 * label: the step and its try, for example "builder · attempt 2".
 * model: the model that ran the step, or null when it was not recorded.
 * tokensIn: tokens sent to the model, or null when not recorded.
 * tokensOut: tokens the model wrote, or null when not recorded.
 * cached: tokens read from the prompt cache; 0 when none were recorded.
 * costUsd: dollars charged for the step, or null when not recorded.
 */
export interface CostRow {
  readonly label: string;
  readonly model: string | null;
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  readonly cached: number;
  readonly costUsd: number | null;
}

/**
 * The model a step ran on, or null when the record only holds a stand-in.
 *
 * Older run records were written with the word "unknown" where the model
 * should be. That is a placeholder, not a model.
 *
 * model: the `model` field of a recorded step.
 */
export function recordedModel(model: string | undefined): string | null {
  if (model === undefined) return null;
  const m = model.trim();
  return m === "" || m === "—" || m.toLowerCase() === "unknown" ? null : m;
}

/**
 * The token counts of a step, or null when they were never measured.
 *
 * Older run records wrote `{ in: 0, out: 0 }` for a step whose tokens nobody
 * counted. A step that was charged money cannot have used no tokens, so a zero
 * pair next to a real cost is treated as "not recorded".
 *
 * step: the recorded step, with its tokens and cost.
 */
export function recordedTokens(step: { readonly tokens?: { readonly in: number; readonly out: number }; readonly cost_usd?: number }): { in: number; out: number } | null {
  const t = step.tokens;
  if (t === undefined) return null;
  if (t.in === 0 && t.out === 0 && (step.cost_usd ?? 0) > 0) return null;
  return { in: t.in, out: t.out };
}

/**
 * The cost table's rows and the run's own total.
 *
 * Fields the factory did not record are `null` in the row, never a made-up
 * zero or placeholder.
 *
 * run: the run record whose steps are listed.
 */
export function costBreakdown(run: RunFile): { rows: readonly CostRow[]; total: number } {
  const steps = (Array.isArray(run.steps) ? run.steps : []) as RunFile["steps"];
  const attempts = (Array.isArray(run.attempts) ? run.attempts : []) as NonNullable<RunFile["attempts"]>;
  if (steps.length === 0 && attempts.length > 0) {
    const rows: CostRow[] = attempts.map((a) => ({
      label: a.candidate ? `attempt ${a.attempt} (${a.candidate})` : `attempt ${a.attempt}`,
      model: null,
      tokensIn: null,
      tokensOut: null,
      cached: 0,
      costUsd: a.cost_usd,
    }));
    return { rows, total: run.cost_usd };
  }
  const rows: CostRow[] = steps.map((s) => {
    const tokens = recordedTokens(s);
    return {
      label: s.attempt === undefined ? s.role : `${s.role} · attempt ${s.attempt}`,
      model: recordedModel(s.model),
      tokensIn: tokens === null ? null : tokens.in,
      tokensOut: tokens === null ? null : tokens.out,
      cached: s.tokens?.cached ?? 0,
      costUsd: s.cost_usd ?? null,
    };
  });
  // The run's own total is authoritative; the steps may not add up to it if a
  // step's cost was never recorded, and hiding that would be worse.
  return { rows, total: run.cost_usd };
}

/** True when the steps do not add up to the run's recorded total. */
export function costMismatch(run: RunFile): number | null {
  const steps = (Array.isArray(run.steps) ? run.steps : []) as RunFile["steps"];
  if (steps.length === 0) {
    const attempts = (Array.isArray(run.attempts) ? run.attempts : []) as NonNullable<RunFile["attempts"]>;
    if (attempts.length === 0) return null;
    const summed = attempts.reduce((a, s) => a + (s.cost_usd ?? 0), 0);
    const diff = Math.round((run.cost_usd - summed) * 100) / 100;
    return Math.abs(diff) < 0.01 ? null : diff;
  }
  const summed = steps.reduce((a, s) => a + (s.cost_usd ?? 0), 0);
  const diff = Math.round((run.cost_usd - summed) * 100) / 100;
  return Math.abs(diff) < 0.01 ? null : diff;
}

/* ------------------------------------------------------------------ charts */

export interface SeriesPoint {
  readonly date: string;
  readonly value: number;
}

export function series(daily: readonly DailyPoint[] | undefined, key: keyof DailyPoint): readonly SeriesPoint[] {
  return (daily ?? [])
    .map((d) => ({ date: d.date, value: typeof d[key] === "number" ? (d[key]) : 0 }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/* ------------------------------------------------------------- formatting */

export function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
}

export function formatUsd(value: number | undefined): string {
  if (value === undefined) return "—";
  return value < 10 ? `$${value.toFixed(2)}` : `$${Math.round(value).toLocaleString("en-US")}`;
}

export function formatPct(fraction: number | undefined, digits = 0): string {
  if (fraction === undefined) return "—";
  return `${(fraction * 100).toFixed(digits)}%`;
}

export function elapsedSince(iso: string | undefined, now: Date = new Date()): string {
  if (iso === undefined) return "—";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "—";
  return formatDuration(Math.max(0, (now.getTime() - then) / 1000));
}

/* ------------------------------------------------------------- improvement */

/** Pass rate per criterion across a review's scores, for the scorer cards. */
export function scorerCards(
  review: ReviewFile,
): readonly { readonly criterion: string; readonly passRate: number; readonly runs: number }[] {
  const byCriterion = new Map<string, { pass: number; total: number }>();
  for (const s of review.scores) {
    const entry = byCriterion.get(s.criterion) ?? { pass: 0, total: 0 };
    entry.total += 1;
    // The scorers answer 1-5 and the review routes anything at or below 2, so
    // that is the line a card has to draw.
    if (s.score > 2) entry.pass += 1;
    byCriterion.set(s.criterion, entry);
  }
  return [...byCriterion.entries()]
    .map(([criterion, e]) => ({ criterion, passRate: e.pass / e.total, runs: e.total }))
    .sort((a, b) => a.passRate - b.passRate);
}
