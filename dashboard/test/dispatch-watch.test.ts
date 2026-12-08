import { describe, it, expect } from "vitest";
import { outcomeWords, watchDispatch, type Dispatched } from "../lib/dispatch-watch";
import { runAction } from "../lib/optimistic";
import { blockWords, heldByRepo, ACCOUNT_SETTINGS } from "../lib/blocked";
import { needsFrom } from "../lib/view";

const SENT: Dispatched = { workflow: "factory-drop.yml", sentAt: Date.parse("2026-12-07T10:00:00Z"), what: "Drop request wi_1" };
const BILLING = "The job was not started because recent account payments have failed or your spending limit needs to be increased.";
const run = (status: string, conclusion: string | null) => ({ id: 47811631551, status, conclusion, created_at: "2026-12-07T10:00:03Z", html_url: "https://github.com/o/r/actions/runs/47811631551" });

function api(finish: { status: string; conclusion: string | null }, jobs: unknown[]) {
  return {
    repo: "o/r",
    get: async (path: string) => {
      if (path.includes("/workflows/")) return { workflow_runs: [run("queued", null)] };
      if (path.endsWith("/jobs?per_page=100")) return { jobs };
      if (path.includes("/annotations")) return [{ message: BILLING }];
      return run(finish.status, finish.conclusion);
    },
  } as never;
}
const fast = { pollMs: 1, timeoutMs: 1000, sleep: async () => undefined };

describe("a button watches the run it started", () => {
  it("says done when the run succeeds", async () => {
    const o = await watchDispatch(api({ status: "completed", conclusion: "success" }, []), SENT, fast);
    expect(o.state).toBe("done");
    expect(outcomeWords(SENT.what, o)).toBe("Drop request wi_1: done.");
  });

  it("says which request failed and why: a step that started and failed", async () => {
    const jobs = [{ name: "drop", conclusion: "failure", steps: [{ name: "Close the pull request", conclusion: "failure" }], runner_id: 2, runner_name: "GitHub Actions 2" }];
    const o = await watchDispatch(api({ status: "completed", conclusion: "failure" }, jobs), SENT, fast);
    expect(outcomeWords(SENT.what, o)).toBe('Drop request wi_1 failed. The "Close the pull request" step of drop failed.');
  });

  it("quotes GitHub when a job never started, and never blames the code", async () => {
    const jobs = [{ name: "drop", conclusion: "failure", steps: [], runner_id: 0, runner_name: "", check_run_url: "https://api.github.com/repos/o/r/check-runs/77" }];
    const o = await watchDispatch(api({ status: "completed", conclusion: "failure" }, jobs), SENT, fast);
    expect(o.reason).toContain(BILLING);
    expect(o.reason).toContain("GitHub did not start a job");
  });

  it("says it is not known when no run shows up in time", async () => {
    const none = { repo: "o/r", get: async () => ({ workflow_runs: [] }) } as never;
    const o = await watchDispatch(none, SENT, { ...fast, timeoutMs: 5 });
    expect(o.state).toBe("unknown");
    expect(outcomeWords(SENT.what, o)).toContain("sent");
  });

  it("act() hands the dispatch to the watcher once the click is sent", async () => {
    const seen: string[] = [];
    const deps = { say: (t: string) => void seen.push(t), refresh: () => undefined, hold: () => undefined, release: () => undefined, watch: (d: Dispatched) => void seen.push(`watch ${d.what}`) };
    await runAction(async () => SENT, "Sent.", deps, undefined, String);
    expect(seen).toContain("watch Drop request wi_1");
  });
});

describe("a block that covers the repo", () => {
  const repo = { reason: "GitHub won't start jobs: the account's payment failed", action: "Fix it in Settings, Billing", who: "account" as const, since: "2026-12-07T10:00:00Z", run: "1" };
  const ledger = {
    schema: "ledger/1", updated_at: "x", merge_queue: [],
    open: [
      { work_item: "wi_a", pipeline: "gardening", status: "queued", priority: "normal", created_at: "x" },
      { work_item: "wi_b", pipeline: "gardening", status: "running", priority: "normal", created_at: "x" },
    ],
  } as never;
  const base = { ledger, pulls: [], issues: [], candidates: [] };

  it("lists every request waiting to start under Waiting on you, as held by the account", () => {
    const needs = needsFrom({ ...base, repoBlock: repo });
    const held = needs.filter((n) => n.kind === "blocked");
    expect(held).toHaveLength(1);
    const w = blockWords(heldByRepo(repo));
    expect(w.tag).toBe("Waiting on the account owner");
    expect(w.href).toBe(ACCOUNT_SETTINGS);
    expect(w.status.toLowerCase()).not.toContain("sandbox");
  });

  it("lists nothing when the block is gone", () => {
    expect(needsFrom({ ...base, repoBlock: null }).filter((n) => n.kind === "blocked")).toHaveLength(0);
  });
});
