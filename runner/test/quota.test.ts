import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { GitHub, GitHubError } from "../src/lib/github.js";
import { dailyRoleLimitUsd, reserve, settle, type BudgetLimits } from "../src/commands/budget.js";
import { runMergeCommand } from "../src/commands/merge-run.js";
import { pullOfActionsRun, reapStaleRuns } from "../src/commands/run-lifecycle.js";

const SPENT = "gh: API rate limit exceeded for installation ID 1. (HTTP 403)";

describe("an error while asking whether setup finished", () => {
  const client = (contents: () => unknown): GitHub => {
    const gh = new GitHub({ repo: "o/r" });
    gh.get = (async (path: string) => (path === "repos/o/r" ? { default_branch: "main" } : contents())) as GitHub["get"];
    return gh;
  };

  it("is thrown, never read as not finished", async () => {
    const gh = client(() => {
      throw new GitHubError("contents", SPENT);
    });
    await expect(gh.setupFinished()).rejects.toThrow(/rate limit/);
  });

  it("says no only when GitHub says the manifest is not there", async () => {
    const missing = client(() => {
      throw new GitHubError("contents", "gh: Not Found (HTTP 404)");
    });
    await expect(missing.setupFinished()).resolves.toBe(false);
    await expect(client(() => ({ content: "" })).setupFinished()).resolves.toBe(true);
  });
});

describe("a rollup that starts with the hour spent", () => {
  const client = (remaining: number, waits: number[]): GitHub => {
    const gh = new GitHub({ repo: "o/r", sleep: async (ms) => void waits.push(ms) });
    gh.get = (async () => ({ resources: { core: { remaining, reset: Math.floor(Date.now() / 1000) + 1200 } } })) as GitHub["get"];
    return gh;
  };

  it("waits for the reset", async () => {
    const waits: number[] = [];
    await client(0, waits).waitForQuota();
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(1_100_000);
    expect(waits[0]).toBeLessThan(1_300_000);
  });

  it("does not wait while there is room", async () => {
    const waits: number[] = [];
    await client(3000, waits).waitForQuota();
    expect(waits).toEqual([]);
  });
});

describe("a role's daily limit, held by the factory", () => {
  const limits: BudgetLimits = { monthlyUsd: 1000, shares: { product_work: 60, gardening: 25, review_and_benchmarks: 15 }, productHardStopPct: 90, dailyRoleUsd: 2 };
  const ask = (key: string, role = "verifier") => ({ key, pipeline: "product_work", role, model: "claude-haiku-5-5", detectionCapCredits: 50 });
  const at = "2026-12-05T10:00:00Z";

  it("reads gh-aw's setting, and never reads nonsense as no limit", () => {
    expect(dailyRoleLimitUsd("5000")).toBe(50);
    expect(dailyRoleLimitUsd("1M")).toBe(10_000);
    expect(dailyRoleLimitUsd("-1")).toBeUndefined();
    expect(dailyRoleLimitUsd("lots")).toBe(50);
  });

  it("never allows a step more than the day has left, and refuses once it is used", () => {
    const first = reserve(null, ask("a"), limits, at);
    expect(first.ok && first.holdUsd).toBeLessThanOrEqual(2);
    if (!first.ok) return;
    const done = settle(first.doc, { key: "a", agentUsd: 1.9, detectionUsd: 0.1 }, at).doc;
    const second = reserve(done, ask("b"), limits, "2026-12-05T20:00:00Z");
    expect(second.ok).toBe(false);
    expect(second.reason).toContain("limit for 24 hours");
    expect(reserve(done, ask("c", "briefer"), limits, at).ok).toBe(true);
    expect(reserve(done, ask("d"), limits, "2026-12-06T10:00:01Z").ok).toBe(true);
  });

  it("replaces gh-aw's own check in every role that holds a budget", () => {
    const dir = new URL("../../templates/workflows/", import.meta.url);
    for (const f of readdirSync(dir).filter((n) => /^factory-role-.*\.md$/.test(n))) {
      const md = readFileSync(new URL(f, dir), "utf8");
      expect(md, f).toContain("max-daily-ai-credits: -1");
      expect(md, f).toContain("BSF_MAX_DAILY_AI_CREDITS: ${{ vars.GH_AW_DEFAULT_MAX_DAILY_AI_CREDITS || '5000' }}");
      const lock = readFileSync(new URL(`../../templates/compiled/${f.replace(/md$/, "lock.yml")}`, import.meta.url), "utf8");
      expect(lock, f).not.toContain("check_daily_aic_workflow_guardrail");
      // Claude Code's footer link survives gh-aw's URL allowlist; secret redaction stays.
      expect(lock, f).toMatch(/GH_AW_ALLOWED_DOMAINS: "[^"]*\bclaude\.com\b/);
      expect(lock, f).toContain("redact_secrets.cjs");
    }
  });
});

describe("the merge queue's requests", () => {
  it("asks a draft nothing, and a change whose gates have not passed only for its checks", async () => {
    const asked: string[] = [];
    const pull = (number: number, draft: boolean) => ({ number, draft, labels: [], head: { sha: `sha${number}`, repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, user: { login: "bot" }, author_association: "NONE" });
    const gh = new GitHub({ repo: "o/r", gitRemote: undefined as never });
    gh.get = (async (path: string) => {
      asked.push(path);
      if (path.includes("/pulls?state=open")) return [pull(1, true), pull(2, true), pull(3, false)];
      if (path.includes("/check-runs")) return { check_runs: [] };
      if (path.includes("/git/ref/")) throw new GitHubError(path, "gh: Not Found (HTTP 404)");
      throw new Error(`unexpected ${path}`);
    }) as GitHub["get"];
    await runMergeCommand({ gh, now: "2026-12-05T10:00:00Z", policy: { trust: { associations: [] } } as never, nativeQueue: false, autoMerge: {} });
    expect(asked.filter((p) => !p.includes("/git/"))).toEqual(["repos/o/r/pulls?state=open&per_page=100", "repos/o/r/commits/sha3/check-runs?per_page=100"]);
  });
});

describe("a live run GitHub could not be asked about", () => {
  it("finds the pull request an Actions run opened, from the factory's own branches only", async () => {
    const body = "x\n<!-- gh-aw-agentic-workflow: Builder, engine: claude, id: 47572295864, workflow_id: factory-role-builder, run: u -->";
    const p = (number: number, ref: string, type = "Bot", text = body) => ({ number, body: text, user: { type }, head: { ref, repo: { full_name: "o/r" } } });
    const gh = { repo: "o/r", get: async () => [p(1, "factory/a", "User"), p(2, "feature/b"), p(129, "factory/feat/x")] } as never;
    await expect(pullOfActionsRun(gh, 47572295864)).resolves.toBe(129);
    await expect(pullOfActionsRun(gh, 4757229586)).resolves.toBeNull();
  });

  it("is not reaped", async () => {
    const files: Record<string, string> = { "live/run_1.json": JSON.stringify({ run: "run_1", work_item: "wi_1", started_at: "2026-12-05T10:00:00Z", actions_run: 7 }) };
    const gh = new GitHub({ repo: "o/r" });
    gh.get = (async (path: string) => {
      if (path.includes("/actions/runs/")) throw new GitHubError(path, SPENT);
      if (path.includes("/git/ref/")) return { object: { sha: "c" } };
      if (path.includes("/git/commits/")) return { sha: "c", tree: { sha: "t" } };
      if (path.includes("/git/trees/")) return { sha: "t", tree: Object.keys(files).map((f) => ({ path: f, type: "blob", sha: f, mode: "100644" })) };
      if (path.includes("/git/blobs/")) return { encoding: "utf-8", content: files[decodeURIComponent(path.split("/git/blobs/")[1]!)] };
      if (path.includes("ledger")) throw new GitHubError(path, "gh: Not Found (HTTP 404)");
      throw new Error(`unexpected ${path}`);
    }) as GitHub["get"];
    await expect(reapStaleRuns(gh, "2026-12-05T11:00:00Z")).resolves.toEqual({ reaped: [] });
  });
});
