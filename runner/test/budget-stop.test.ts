import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

// An in-memory data ref, as in run-lifecycle.test.ts.
const files = new Map<string, string>();
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    data = {
      read: async (p: string) => files.get(p) ?? null,
      readJson: async (p: string) => (files.has(p) ? (JSON.parse(files.get(p)!) as unknown) : null),
      list: async (prefix: string) => [...files.keys()].filter((k) => k.startsWith(prefix)),
    };
    async get<T>(p: string): Promise<T | null> {
      const t = files.get(p);
      return t === undefined ? null : (JSON.parse(t) as T);
    }
    async ledger(now: string) {
      return (await this.get(real.LEDGER)) ?? real.emptyLedger(now);
    }
    async put(changes: { path: string; content: string | null }[]) {
      for (const c of changes) {
        if (c.content === null) files.delete(c.path);
        else {
          const schema = real.schemaFor(c.path);
          if (schema !== null) (await import("../src/lib/schema.js")).assertValid(schema, JSON.parse(c.content));
          files.set(c.path, c.content);
        }
      }
      return "sha";
    }
  }
  return { ...real, FactoryStore };
});

const { finishRun, clearHeldChange, requireAgent, failStep, recordBudgetStop } = await import("../src/commands/run-lifecycle.js");
const { budgetStopFrom, budgetGateLine, withdrawPass, readBudgetStop } = await import("../src/lib/budget-stop.js");
const { activityFrom } = await import("../src/lib/stream-events.js");
const { statusComment } = await import("../src/commands/live.js");

// The forms a live run printed (Actions 47587850274, gh-aw v1.3.1, a $0.02 cap).
const HARNESS = "[claude-harness] 2026-12-06T00:32:45.612Z attempt 1: AWF API proxy rejected the request with HTTP 403 max-AI-credits (2.40078/2) — trusted budget-abort evidence";
const REFUSAL = "Failed to authenticate. API Error: 403 Maximum AI credits exceeded (2.400780 / 2).";
const RESULT = JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: 403, result: REFUSAL });
const SAID = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: REFUSAL }] } });
const ERRORS = JSON.stringify({ type: "agent.execution", data: { categories: ["authentication_failed", "max_ai_credits_exceeded"], errorCodes: [403] } });
const STOP = { spent_usd: 0.024008, cap_usd: 0.02 };

const WI = "wi_01M94BDMZJY5F4E2EH8TRFCHR6";
const RUN = "run_01M94C1MC86F5YX2T2V3GKJFTP";
const NOW = "2026-11-20T01:00:00Z";
const item = (status: string) => ({
  schema: "work-item/1", id: WI, created_at: "2026-11-20T00:00:00Z",
  source: { kind: "issue", ref: "#145", actor: "someone" }, trigger_class: "request", pipeline: "gardening",
  title: "Doc comments", body: "", priority: "normal", fingerprint: `sha256:${"a".repeat(64)}`,
  status, runs: [RUN], pr: null,
});

function fakeGh(gates: { conclusion: string; summary: string } | null = null) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const dispatched: string[] = [];
  const acts: string[] = [];
  const gh = {
    repo: "o/r",
    pull: async () => ({ number: 148, draft: true, node_id: "PR_x", head: { sha: "abc1234" }, labels: [] }),
    get: async (path: string) => {
      if (path.includes("/check-runs")) {
        return { check_runs: gates === null ? [] : [{ name: "factory/gates", status: "completed", conclusion: gates.conclusion, output: { title: "g", summary: gates.summary } }] };
      }
      if (path.includes("/jobs")) return { jobs: [{ name: "spec / agent", conclusion: "success" }] };
      if (path.includes("/comments")) return [];
      throw new Error(`unexpected GET ${path}`);
    },
    send: async (method: string, path: string, body: unknown) => {
      sent.push({ method, path, body });
      return {};
    },
    markReady: async () => void acts.push("ready"),
    markDraft: async () => void acts.push("draft"),
    dispatchWorkflow: async (w: string) => void dispatched.push(w),
  };
  const comments = (n: number) =>
    sent.filter((s) => s.method === "POST" && s.path === `repos/o/r/issues/${n}/comments`).map((s) => (s.body as { body: string }).body).join("\n");
  return { gh: gh as never, sent, dispatched, acts, comments };
}

const base = { workItem: WI, runId: RUN, attempt: 1, maxAttempts: 3, buildResult: "success", now: () => NOW, waitMs: 0, pollMs: 1, sleep: async () => undefined };
const seed = (status = "running") => {
  files.set(`work-items/${WI}.json`, JSON.stringify(item(status)));
  files.set(`live/${RUN}.json`, JSON.stringify({ actions_run: 47587850274, started_at: "2026-11-20T00:30:00Z" }));
};
const stored = (path: string) => JSON.parse(files.get(path)!) as Record<string, string>;

beforeEach(() => {
  files.clear();
});

describe("reading the proxy's budget refusal", () => {
  it("knows the harness line, the engine's result record and gh-aw's classification", () => {
    expect(budgetStopFrom({ stdio: `noise\n${HARNESS}\n` })).toEqual(STOP);
    expect(budgetStopFrom({ stdio: `${SAID}\n${RESULT}\n` })).toEqual(STOP);
    expect(budgetStopFrom({ errors: ERRORS })).toEqual({ spent_usd: null, cap_usd: null });
  });

  it("does not take words in a message, or a real sign-in failure, for a budget stop", () => {
    expect(budgetStopFrom({ stdio: SAID })).toBeNull();
    expect(budgetStopFrom({ stdio: JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: HARNESS }] } }) })).toBeNull();
    expect(budgetStopFrom({ stdio: JSON.stringify({ type: "result", is_error: true, api_error_status: 401, result: "Failed to authenticate. API Error: 401 invalid x-api-key" }) })).toBeNull();
  });

  it("takes the cap from the step's allowance when the logs give no numbers", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-capped-"));
    writeFileSync(join(dir, "agent-errors.jsonl"), ERRORS);
    vi.stubEnv("BSF_ALLOWANCE_CREDITS", "2");
    expect(readBudgetStop(dir)?.cap_usd).toBe(0.02);
    vi.unstubAllEnvs();
  });

  it("the status comment says it stopped on budget, not that it failed to authenticate", () => {
    const lines = activityFrom(`${SAID}\n${RESULT}\n`).map((l) => ({ ...l, at: NOW }));
    const text = statusComment({ role: "builder", workItem: WI, startedAt: NOW, lines, spentUsd: 0.02, capUsd: 0.02, attempt: 1, finished: "neutral", heartbeatAt: NOW }, {}, new Date(NOW));
    expect(text).toContain("Builder (stopped on budget)");
    expect(text).toContain("reached its cap of $0.02 (spent $0.024)");
    expect(text).not.toContain("authenticate");
  });

  it("withdraws a pass the stopped verifier wrote", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-verdict-"));
    writeFileSync(join(dir, "report.json"), JSON.stringify({ verdict: "pass" }));
    expect(withdrawPass(dir)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "report.json"), "utf8"))).toEqual({ verdict: "could_not_verify" });
  });
});

describe("a run with a step stopped on budget", () => {
  it("is not retried, and the issue says what it spent, the cap and what to change", async () => {
    seed();
    const f = fakeGh();
    await recordBudgetStop(f.gh, "47587850274", "builder", STOP, NOW);
    const r = await finishRun({ ...base, gh: f.gh, pr: null, buildResult: "failure" });
    expect(r.next).toBe("escalate");
    expect(f.dispatched).toEqual([]);
    expect(stored(`work-items/${WI}.json`)["status"]).toBe("escalated");
    expect(stored(`runs/${RUN}.json`)["summary"]).toMatch(/^Stopped on budget: the builder step spent \$0\.024 and reached its cap of \$0\.02/);
    for (const words of ["stopped on budget", "$0.024", "$0.02", "budget.monthly_usd", "budget.product_work_hard_stop_pct", "/retry"]) expect(f.comments(145)).toContain(words);
  });

  it("keeps the partial pull request as an unfinished draft, escalated, never ready or in review", async () => {
    seed();
    const f = fakeGh({ conclusion: "success", summary: "all passed" });
    await recordBudgetStop(f.gh, "47587850274", "builder", STOP, NOW);
    const r = await finishRun({ ...base, gh: f.gh, pr: 148 });
    expect(r.next).toBe("escalate");
    expect(f.acts).toEqual(["draft"]);
    expect(f.dispatched).toEqual([]);
    expect(stored(`work-items/${WI}.json`)["status"]).toBe("escalated");
    expect(stored(`runs/${RUN}.json`)["outcome"]).toBe("escalated");
    expect(f.comments(148)).toContain("unfinished");
    expect(f.comments(145)).toContain("unfinished");
    // Gates that pass on the half-done change must not clear it later.
    expect(await clearHeldChange({ gh: f.gh, pr: 148, now: () => NOW })).toContain("budget ran out");
    expect(f.acts).toEqual(["draft"]);
  });

  it("a verifier stopped on budget is not passed, re-run or sent back to the builder", async () => {
    seed("in_review");
    files.set(`handoff/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, pr: 148, attempt: 1, build_result: "success", steps: [] }));
    const f = fakeGh({ conclusion: "failure", summary: `agent: planned, failure\n${budgetGateLine(STOP)}` });
    const r = await finishRun({ ...base, gh: f.gh, pr: 148 });
    expect(r.next).toBe("escalate");
    expect(r.reason).toContain("the verifier step spent $0.024");
    expect(f.dispatched).toEqual([]);
    expect(stored(`work-items/${WI}.json`)["status"]).toBe("escalated");
    expect(f.comments(145)).toContain("stopped on budget");
  });

  it("a spec writer stopped on budget does not let the run go on to the build", async () => {
    const f = fakeGh();
    await recordBudgetStop(f.gh, "7", "spec", STOP, NOW);
    expect(await requireAgent({ gh: f.gh, runId: "7", step: "spec", now: NOW })).toBe(false);
    expect(stored("step-errors/7-spec.json")["kind"]).toBe("budget");
  });

  it("a failed triage stopped on budget is escalated at once, not queued again", async () => {
    seed();
    const f = fakeGh();
    await recordBudgetStop(f.gh, "47587850274", "triage", STOP, NOW);
    const r = await failStep({ gh: f.gh, workItem: WI, step: "triage", runId: "47587850274", now: NOW, complete: async () => null });
    expect(r.action).toBe("escalated");
    expect(f.comments(145)).toContain("budget.monthly_usd");
    expect(stored(`runs/${RUN}.json`)["summary"]).toContain("Stopped on budget");
    expect(f.sent.some((s) => s.path.endsWith("/labels"))).toBe(false);
  });
});
