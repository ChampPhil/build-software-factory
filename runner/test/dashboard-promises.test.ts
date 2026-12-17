import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLEAR_CHECK, POLICY_CHECK, type WorkItemDoc } from "@bsf/shared";
import { dropWorkItems } from "../src/work/drop.js";
import { renderDefinitionEditPrBody } from "../src/work/pr-body.js";
import type { GitHub } from "../src/lib/github.js";
import type { FactoryStore } from "../src/state/store.js";

const item = (over: Partial<WorkItemDoc>): WorkItemDoc => ({
  schema: "work-item/2", id: "wi-1", pipeline: "product_work", status: "running", title: "T", issue: null, pr: 7, branch: "factory/wi-1",
  spec_markdown: "", spec_version: 1, agreed_at: null, attempts: 1, spent_usd: 0, blocked_reason: "old", waiting: "old",
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", ...over,
});

function fakes(items: Record<string, WorkItemDoc>, runningRun: boolean) {
  const saved: WorkItemDoc[] = [];
  const calls: { method: string; path: string; body: unknown }[] = [];
  const store = {
    readWorkItem: async (id: string) => items[id] ?? null,
    readState: async () => ({ recent_runs: runningRun ? [{ id: "run-1", work_item: "wi-1", outcome: "running" }] : [] }),
    readRun: async () => ({ actions_run_id: 555 }),
    saveWorkAndRun: async (i: WorkItemDoc) => { saved.push(i); },
  } as unknown as FactoryStore;
  const gh = {
    repo: "o/r",
    send: async (method: string, path: string, body: unknown) => { calls.push({ method, path, body }); return {}; },
  } as unknown as GitHub;
  return { store, gh, saved, calls };
}

describe("dropping a request for real", () => {
  it("marks it dropped, stops the live run and closes the pull request with the reason", async () => {
    const f = fakes({ "wi-1": item({}) }, true);
    const out = await dropWorkItems({ gh: f.gh, store: f.store, ids: ["wi-1"], why: "Not needed", actor: "maya" });
    expect(out).toEqual([{ id: "wi-1", outcome: "dropped", stopped_run: true, closed_pr: 7 }]);
    expect(f.saved[0]).toMatchObject({ status: "dropped", waiting: null, blocked_reason: null });
    expect(f.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST repos/o/r/actions/runs/555/cancel",
      "POST repos/o/r/issues/7/comments",
      "PATCH repos/o/r/pulls/7",
    ]);
    expect(JSON.stringify(f.calls[1]!.body)).toContain("Not needed");
    expect(f.calls[2]!.body).toEqual({ state: "closed" });
  });

  it("leaves finished, already dropped and unknown requests alone", async () => {
    const f = fakes({ "wi-1": item({ status: "merged" }), "wi-2": item({ id: "wi-2", status: "dropped" }) }, false);
    const out = await dropWorkItems({ gh: f.gh, store: f.store, ids: ["wi-1", "wi-2", "wi-3"], why: "", actor: "maya" });
    expect(out.map((o) => o.outcome)).toEqual(["already_over", "already_over", "not_found"]);
    expect(f.saved).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it("still drops when the run cannot be stopped", async () => {
    const f = fakes({ "wi-1": item({ pr: null }) }, true);
    f.gh.send = async () => { throw new Error("no"); };
    const out = await dropWorkItems({ gh: f.gh, store: f.store, ids: ["wi-1"], why: "x", actor: "maya" });
    expect(out[0]).toMatchObject({ outcome: "dropped", stopped_run: false, closed_pr: null });
    expect(f.saved[0]!.status).toBe("dropped");
  });
});

describe("a settings PR does not claim it was merged before it was", () => {
  const input = { repo: "o/r", actor: "maya", summary: "Raise the cap", edits: [{ path: ".factory/definition/factory.yaml", content: "a: 1\n", previous_content: "a: 0\n" }], chatId: "c1" };
  it("says applied automatically only after the merge", () => {
    expect(renderDefinitionEditPrBody({ ...input, autoMerged: false })).not.toContain("Applied automatically");
    expect(renderDefinitionEditPrBody({ ...input, autoMerged: true })).toContain("Applied automatically");
  });
});

describe("the check names are one thing", () => {
  it("the check workflow has a job whose check name is the shared policy name", () => {
    const yml = readFileSync(join(__dirname, "../../templates/workflows/factory-check.yml"), "utf8");
    const job = new RegExp(`^  ${POLICY_CHECK}:\\s*\\r?\\n((?:    .*\\r?\\n|\\r?\\n)*)`, "m").exec(yml);
    expect(job).not.toBeNull();
    expect(job![1]).not.toMatch(/^    name:/m);
    expect(yml).toContain(CLEAR_CHECK);
  });
});
