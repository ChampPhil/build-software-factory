import { describe, expect, it } from "vitest";
import { daysWindow, spentIn } from "@bsf/shared";
import { runRollup, type RunSummary } from "../src/commands/rollup.js";
import { spendFromSteps } from "../../dashboard/lib/spend.js";

/** Fix 2: every number about money is one sum over a stated window, so two pages can only differ by the window. */
describe("the rollup and the Spend page add up money the same way", () => {
  const now = "2026-12-20T12:00:00Z";
  const runs: RunSummary[] = [
    { id: "1", pipeline: "product_work", actor_kind: "agent", started_at: "2026-12-10T10:00:00Z", ended_at: "2026-12-10T11:00:00Z", outcome: "merged", cost_usd: 1.38, escalated: false, pr: 3 },
    { id: "2", pipeline: "gardening", actor_kind: "agent", started_at: "2026-12-18T10:00:00Z", ended_at: "2026-12-18T10:30:00Z", outcome: "rejected", cost_usd: 0.61, escalated: false, pr: 4 },
    // Outside a 30-day window, and outside December.
    { id: "3", pipeline: "product_work", actor_kind: "agent", started_at: "2026-11-01T10:00:00Z", ended_at: "2026-11-01T11:00:00Z", outcome: "merged", cost_usd: 4.6, escalated: false, pr: 2 },
  ];
  // The same charges as the step records the Spend page reads, one per run.
  const steps = runs.map((r) => ({ role: "builder", run_id: r.id, at: r.ended_at, cost_usd: r.cost_usd }));

  it("gives the same total for the same charges in the same window", () => {
    const rollup = runRollup({ now, runs, workItems: [], mergeQueue: [], runningRuns: 0, maxRuns: 5, pausedPipelines: [], windowDays: 30 });
    expect(rollup.metrics.spend_usd).toBe(spentIn(steps, daysWindow(now, 30)));
    expect(rollup.metrics.spend_usd).toBe(1.99);
    expect(spendFromSteps(steps, "2026-12")).toBe(1.99);
  });
});
