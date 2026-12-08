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
    expect(r.metrics.automation_rate).toBeUndefined();
  });
  it("does not count a run marked merged while its work item is still in review (a run an older runner closed by mistake)", () => {
    const item = (id: string, status: string) => ({ id, pipeline: "product_work", status, priority: "normal", created_at: "2026-12-01T00:00:00Z" }) as never;
    const r = runRollup({
      ...input([run("a", { work_item: "wi_a" }), run("b", { work_item: "wi_b" })]),
      workItems: [item("wi_a", "in_review"), item("wi_b", "merged")],
    });
    expect(r.metrics.merged).toBe(1);
  });
});

import { hardeningBreaker } from "../src/commands/rollup.js";
describe("the hardening circuit breaker (FEEDBACK_V3 8.3)", () => {
  const h = (n: number, outcome: string) => run(`h${n}`, { pipeline: "hardening", outcome, ended_at: `2026-12-0${n}T10:00:00Z` });
  it("trips after three finished runs in a row with nothing merged, as in the owner's data (0 of 10)", () => {
    const runs = [1, 2, 3, 4, 5, 6].map((n) => h(n, "escalated"));
    expect(hardeningBreaker(runs)).toEqual({ tripped: true, streak: 6, limit: 3 });
  });
  it("a merge resets it, and running runs do not count", () => {
    const runs = [1, 2, 3, 4].map((n) => h(n, "escalated"));
    expect(hardeningBreaker([h(5, "merged"), ...runs]).tripped).toBe(false);
    expect(hardeningBreaker([...runs, h(6, "running")]).streak).toBe(4);
  });
  it("stops the rollup dispatching a queued hardening item once tripped", () => {
    const runs = [1, 2, 3, 4, 5].map((n) => h(n, "escalated"));
    const r = runRollup({ ...input(runs), workItems: [{ id: "wi_x", pipeline: "hardening", status: "queued", priority: "normal", created_at: "2026-12-01T00:00:00Z" } as never] });
    expect(r.dispatch).toEqual([]);
  });
});

describe("a blocked request is not dispatched by the rollup", () => {
  it("leaves a queued item with a block alone", () => {
    const base = { id: "wi_x", pipeline: "product_work", status: "queued", priority: "normal", created_at: "2026-12-01T00:00:00Z" };
    const held = runRollup({ ...input([]), workItems: [{ ...base, blocked: { kind: "settings", reason: "r", action: "a", since: "2026-12-06T06:00:00Z" } } as never] });
    expect(held.dispatch).toEqual([]);
    expect(runRollup({ ...input([]), workItems: [base as never] }).dispatch).toEqual(["wi_x"]);
  });
});
