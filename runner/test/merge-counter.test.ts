import { describe, it, expect } from "vitest";
import { runRollup, type RunSummary } from "../src/commands/rollup.js";

const run = (id: string, o: Partial<RunSummary>): RunSummary => ({
  id, pipeline: "product_work", actor_kind: "agent", started_at: "2026-12-06T10:00:00Z", ended_at: "2026-12-06T11:00:00Z",
  outcome: "merged", cost_usd: 1, escalated: false, pr: 1, ...o,
});
const input = (runs: RunSummary[]) => ({ now: "2026-12-06T12:00:00Z", runs, workItems: [], mergeQueue: [], runningRuns: 0, maxRuns: 5, pausedPipelines: [], windowDays: 30 });

describe("merged counts every merge, and 'no edits' is measured at the merge (FEEDBACK_V3 11.2)", () => {
  it("counts a hardening merge made by hand and a product merge made by auto-merge", () => {
    const r = runRollup(input([
      run("a", { pipeline: "hardening", human_interactions: { total: 0, human_commits: 0, change_requests: 0 } }),
      run("b", { human_interactions: { total: 3, human_commits: 1, change_requests: 0 } }),
    ]));
    expect(r.metrics.merged).toBe(2);
    expect(r.metrics.automation_rate).toBe(0.5);
  });
  it("does not read an unmeasured merge as a clean one", () => {
    const r = runRollup(input([run("a", {})]));
    expect(r.metrics.merged).toBe(1);
    expect(r.metrics.automation_rate).toBe(0);
  });
});
