import { describe, expect, it } from "vitest";
import { budgetRunsOutDay, cycleStats, runFigures, totalFromBudget, uncountedBudgetKeys, spendFromBudget, budgetFraction } from "../lib/spend";
import { budgetUse } from "../lib/metrics";
import { visibleRuns } from "../lib/run-list";
import type { IndexFile } from "../lib/types";

/** The month's real ledger from the v3 feedback (section 9.3). */
const REAL = { product_work: 10.46, hardening: 7.79, setup: 0.54, gardening: 0.12, review: 0.09 };

describe("the budget-use bars read every pipeline key", () => {
  it("adds every pipeline key into one total, the one-time setup charge aside (real numbers)", () => {
    expect(totalFromBudget(REAL)).toBe(18.46);
  });

  it("shows the bar as nearly used, not 1%, against the monthly budget", () => {
    const index = { metrics: { budget_usd: 35, by_pipeline: {} } } as unknown as IndexFile;
    const bars = budgetUse(index, 35, 110, totalFromBudget(REAL));
    const everything = bars.find((b) => b.label === "everything")!;
    expect(everything.spentUsd).toBe(18.46);
    expect(everything.fraction).toBeCloseTo(18.46 / 35, 4);
  });

  it("every key carrying money is a known pipeline or is the named setup charge", () => {
    expect(uncountedBudgetKeys(REAL)).toEqual([]);
    const total = totalFromBudget(REAL)!;
    expect(Math.round((total + REAL.setup) * 100) / 100).toBe(spendFromBudget(REAL));
    // A key nobody maps is reported rather than silently dropped.
    expect(uncountedBudgetKeys({ ...REAL, mystery: 2 })).toEqual(["mystery"]);
  });

  it("budget fraction still divides by the cap it is a percentage of", () => {
    expect(budgetFraction(18.46, 35, 110)).toBeCloseTo(18.46 / 38.5, 3);
  });
});

const run = (id: string, outcome: string, cost: number, start: string, end: string, pr: number | null = 1) => ({
  id, work_item: `wi-${id}`, pipeline: "product_work" as const, outcome, started_at: start, ended_at: end, cost_usd: cost, pr, duration_sec: (Date.parse(end) - Date.parse(start)) / 1000,
});

describe("cycle time", () => {
  it("computes the median and the 90th percentile together, and p90 is never below the median", () => {
    const mk = (secs: number[]) => secs.map((s, i) => run(`r${i}`, "merged", 1, "2026-12-01T00:00:00Z", new Date(Date.parse("2026-12-01T00:00:00Z") + s * 1000).toISOString()));
    for (const secs of [[1], [1, 1], [5, 1, 1, 1, 1], [32 * 60, 1, 1], [10, 20, 30, 40, 5000], [3, 3, 3, 3]]) {
      const c = cycleStats(mk(secs))!;
      expect(c.p90Sec).toBeGreaterThanOrEqual(c.medianSec);
    }
    expect(cycleStats(mk([10, 20, 30, 40, 100]))).toEqual({ medianSec: 30, p90Sec: 76, runs: 5 });
    expect(cycleStats([])).toBeNull();
  });
});

describe("one fixture, the same figure on Spend, Runs and Requests", () => {
  const files = [
    run("a", "merged", 3.1, "2026-12-01T00:00:00Z", "2026-12-01T00:30:00Z", 10),
    run("b", "failed", 2.4, "2026-12-02T00:00:00Z", "2026-12-02T00:10:00Z", null),
    run("c", "failed", 0.86, "2026-12-02T01:00:00Z", "2026-12-02T01:05:00Z", null),
    run("d", "draft_pr", 1.5, "2026-12-03T00:00:00Z", "2026-12-03T01:00:00Z", 11),
  ];

  it("run count, merged count and cost are the same wherever they are shown", () => {
    const fig = runFigures(files);
    const rows = visibleRuns({ live: [], files, open: [] });
    // Runs page: the "All" chip and each filter chip.
    expect(rows.length).toBe(fig.count);
    expect(rows.filter((r) => r.outcome === "merged").length).toBe(fig.merged);
    expect(rows.filter((r) => ["failed", "cancelled", "stalled"].includes(r.outcome)).length).toBe(fig.failed);
    // Spend page's "most expensive runs" and the Runs rows show the run's own cost.
    expect(Math.round(rows.reduce((n, r) => n + r.cost, 0) * 100) / 100).toBe(fig.costUsd);
    expect(fig.lostToFailedUsd).toBe(3.26);
  });
});

describe("when the budget runs out", () => {
  it("names the day at the current pace", () => {
    // $18.27 since setup over 6 days is $3.045/day; $18.81 spent of $35 leaves $16.19, about 5.3 days.
    expect(budgetRunsOutDay(18.27, 18.81, 35, 6, 31)).toBe(12);
    expect(budgetRunsOutDay(1, 1, 35, 6, 31)).toBeNull();
    expect(budgetRunsOutDay(40, 40, 35, 6, 31)).toBe(6);
  });
});
