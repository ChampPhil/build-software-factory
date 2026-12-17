import { describe, it, expect } from "vitest";
import type { RunDoc, StateDoc, WorkItemDoc } from "@bsf/shared";
import { indexFromState, ledgerFromState, reportsFromRun, workItemFromItem } from "../lib/from-state";
import { countEnvKeys } from "../lib/env-view";
import { sampleFactory } from "../lib/demo";
import { reportOfRun } from "../lib/evidence";
import { verdictOf } from "../lib/truth";
import type { RunFile } from "../lib/types";

const NOW = Date.parse("2026-06-10T12:00:00Z");
const gates = { static: "pass", formal: "pass", prose: "pass", verifier: "pass" } as const;
const item = (over: Partial<WorkItemDoc>): WorkItemDoc => ({
  schema: "work-item/2", id: "wi-1", pipeline: "product_work", status: "running", title: "T", issue: 5, pr: null, branch: null,
  spec_markdown: "spec", spec_version: 1, agreed_at: null, attempts: 1, spent_usd: 0, blocked_reason: null, waiting: null,
  created_at: "2026-06-09T00:00:00Z", updated_at: "2026-06-09T01:00:00Z", ...over,
});
const summary = (id: string, outcome: StateDoc["recent_runs"][number]["outcome"], daysAgo: number, sec: number, cost: number, pr: number | null = null) => ({
  id, work_item: "wi-1", pipeline: "product_work" as const, title: "T", pr, outcome, cost_usd: cost, duration_sec: sec,
  started_at: new Date(NOW - daysAgo * 86_400_000).toISOString(), ended_at: new Date(NOW - daysAgo * 86_400_000 + sec * 1000).toISOString(), gates,
});
const state = (over: Partial<StateDoc> = {}): StateDoc => ({
  schema: "state/1", updated_at: "2026-06-10T11:59:00Z", recent_chats: [], open_items: [item({}), item({ id: "wi-2", status: "escalated", blocked_reason: "stuck" })],
  recent_runs: [], merge_queue: [9], warm_chat: null,
  metrics: { runs_30d: 0, merged_30d: 0, merged_without_edits_30d: 0, total_cost_usd_30d: 0, avg_duration_sec_30d: 0 }, ...over,
});

describe("panels worked out from the records the factory really writes", () => {
  it("gives nothing before state.json is read", () => {
    expect(ledgerFromState(null)).toBeNull();
    expect(indexFromState(null, 50, new Date(NOW))).toBeNull();
  });

  it("builds the queue from open items and the merge queue, and merged work from passed runs", () => {
    const l = ledgerFromState(state({ recent_runs: [summary("r1", "passed", 1, 600, 1, 12), summary("r2", "failed", 1, 60, 1)] }))!;
    expect(l.open.map((o) => [o.work_item, o.status, o.source_ref])).toEqual([["wi-1", "running", "#5"], ["wi-2", "escalated", "#5"]]);
    expect(l.open[1]!.last_error).toBe("stuck");
    expect(l.recent).toEqual([expect.objectContaining({ work_item: "wi-1", status: "merged", pr: 12 })]);
    expect(l.merge_queue.map((m) => m.pr)).toEqual([9]);
  });

  it("works out the 30-day figures and leaves out the ones nothing records", () => {
    const idx = indexFromState(state({ recent_runs: [
      summary("a", "passed", 1, 100, 1.5), summary("b", "passed", 2, 300, 2.5), summary("c", "failed", 3, 50, 0.5), summary("old", "passed", 40, 10, 9),
    ] }), 50, new Date(NOW))!;
    expect(idx.metrics).toMatchObject({ runs: 3, merged: 2, escalated: 1, spend_usd: 4.5, budget_usd: 50 });
    expect(idx.metrics).not.toHaveProperty("revert_rate");
    expect(idx.metrics).not.toHaveProperty("automation_rate");
    expect(idx.daily).toHaveLength(3);
    expect(idx.metrics.by_pipeline?.["product_work"]).toMatchObject({ runs: 3, merged: 2 });
  });

  it("leaves the budget out when no monthly budget is set", () => {
    expect(indexFromState(state(), null, new Date(NOW))!.metrics).not.toHaveProperty("budget_usd");
  });

  it("reads a request from its item, and a blocked one carries the reason", () => {
    expect(workItemFromItem(item({})).blocked).toBeUndefined();
    const w = workItemFromItem(item({ status: "escalated", blocked_reason: "Needs a person" }));
    expect(w.blocked).toMatchObject({ reason: "Needs a person" });
    expect(w.status).toBe("escalated");
  });

  it("shows proof from the last attempt of a finished run", () => {
    const s = sampleFactory(NOW).data;
    const run = s["runs/run-0031.json"] as RunDoc;
    const reports = reportsFromRun(run);
    expect(reports.map((r) => r.role)).toContain("verifier");
    // A passing run keeps its PASS lines, which the pull request tab lists.
    expect(verdictOf(reports.find((r) => r.role === "verifier")!.report).passes).toContain("March exports to a file that opens in a spreadsheet");
    expect(reportsFromRun(null)).toEqual([]);
  });

  it("opens a run the runner really writes, which has no step list", () => {
    const run = sampleFactory(NOW).data["runs/run-0028.json"] as RunFile;
    expect(reportOfRun(run, "verifier", { role: "verifier", report: {} } as never)).toBe(false);
  });

  it("the demo factory writes only records the dashboard reads", () => {
    const keys = Object.keys(sampleFactory(NOW).data);
    for (const dead of ["index.json", "ledger.json", "audit.json", "standing-goals.json", "env/wait.json"]) expect(keys).not.toContain(dead);
    expect(keys).toContain("state.json");
    expect(keys).toContain("budget.json");
  });
});

describe("counting variables in an environment file", () => {
  it("counts each name once and never returns a value", () => {
    expect(countEnvKeys(["# note", "A=1", "export B=2", "A=3", "bad line", ""].join("\n"))).toBe(2);
    expect(countEnvKeys("")).toBe(0);
  });
});
