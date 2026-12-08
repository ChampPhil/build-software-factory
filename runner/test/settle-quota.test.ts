import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { staleHolds, type SweepDeps } from "../src/commands/budget-sweep.js";
import { settle, type BudgetDoc } from "../src/commands/budget.js";
import { runConflictsCommand } from "../src/commands/conflicts.js";
import { DataRefStore, DATA_REF } from "../src/lib/dataref.js";
import { GitHub } from "../src/lib/github.js";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" }).trim();

describe("the data ref read over git, which the rate limit does not count", () => {
  it("reads every file without one API request, and sees the next write", async () => {
    const repo = mkdtempSync(join(tmpdir(), "bsf-remote-"));
    git(repo, "init", "--quiet");
    const write = (name: string, text: string): string => {
      writeFileSync(join(repo, name), text);
      git(repo, "add", name);
      git(repo, "commit", "--quiet", "-m", name);
      git(repo, "update-ref", DATA_REF, "HEAD");
      return git(repo, "rev-parse", "HEAD");
    };
    const gh = new GitHub({ repo: "o/r", gitRemote: repo });
    const asked: string[] = [];
    gh.get = (async (path: string) => {
      asked.push(path);
      throw new Error("no API read expected");
    });
    const store = new DataRefStore(gh);
    expect(await store.head()).toBeNull();
    const first = write("a.json", '{"n":1}\n');
    expect(await store.head()).toBe(first);
    await store.preload(["a"]);
    expect(await store.read("a.json")).toBe('{"n":1}\n');
    write("b.json", '{"n":"é"}\n');
    expect(await store.list()).toEqual(["a.json", "b.json"]);
    expect(await store.read("b.json")).toBe('{"n":"é"}\n');
    expect(asked).toEqual([]);
  }, 30_000);

  it("falls back to the API when git cannot be used", async () => {
    const gh = new GitHub({ repo: "o/r", gitRemote: join(tmpdir(), "bsf-no-such-remote") });
    gh.get = (async () => ({ object: { sha: "c1" } })) as unknown as GitHub["get"];
    expect(await new DataRefStore(gh).head()).toBe("c1");
    expect(gh.gitData()).toBeNull();
  }, 30_000);
});

describe("a hold whose settle could not be written", () => {
  const NOW = "2026-12-05T20:00:00Z";
  const KEY = "47553191479-1-spec";
  const doc: BudgetDoc = {
    schema: "budget/2", month: "2026-12", spent_usd: {}, settled: [], updated_at: NOW,
    inflight: [{ key: KEY, pipeline: "hardening", role: "spec", model: "claude-sonnet-5-5", agent_ceiling_usd: 8.29, detection_ceiling_usd: 0.5, started_at: "2026-12-05T18:29:00Z" }],
  };
  const dirWith = (name: string, body: unknown): string => {
    const d = mkdtempSync(join(tmpdir(), "bsf-a-"));
    writeFileSync(join(d, name), JSON.stringify(body));
    return d;
  };
  const measure = dirWith("measure.json", { schema: "budget-measure/1", key: KEY, model: "claude-sonnet-5-5", pipeline: "hardening", agent_usd: 0.8798, detection_artifact: "det", tokens: { in: 10, out: 5 } });
  const detection = dirWith("detection_usage.json", { ai_credits: 3 });
  const deps = (artifact: SweepDeps["artifact"], status = "in_progress"): SweepDeps => ({
    runStatus: async () => ({ status, updated_at: NOW }), artifact, log: () => {},
  });

  it("is settled from its measure by a later sweep, even while the run is still going", async () => {
    const [v] = await staleHolds(doc, NOW, 4 * 3600, deps(async (_r, n) => (n === "det" ? detection : measure)));
    expect(v).toMatchObject({ agentUsd: 0.8798, detectionUsd: 0.03, model: "claude-sonnet-5-5", tokens: { in: 10, out: 5 } });
    expect(settle(doc, v!, NOW).chargedUsd).toBeCloseTo(0.9098, 4);
  });

  it("waits while the step's detection has not reported yet", async () => {
    expect(await staleHolds(doc, NOW, 4 * 3600, deps(async (_r, n) => (n === "det" ? null : measure)))).toEqual([]);
  });

  it("is never charged its allowance because the measure could not be read, however old", async () => {
    const limited = deps(async () => {
      throw new Error("gh: API rate limit exceeded for installation ID 1.");
    }, "completed");
    expect(await staleHolds(doc, "2026-12-06T20:00:00Z", 4 * 3600, limited)).toEqual([]);
  });
});

describe("bsf budget measure and settle", () => {
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, GITHUB_REPOSITORY: "" } });
  const dir = mkdtempSync(join(tmpdir(), "bsf-measure-"));
  const measured = (outcome: string): unknown => {
    const out = join(dir, `${outcome || "none"}.json`);
    run(["budget", "measure", "--key", "1-1-build", "--model", "claude-sonnet-5-5", "--detection-artifact", "d", "--agent-outcome", outcome, "--session", dir, "--out", out]);
    return (JSON.parse(readFileSync(out, "utf8")) as { agent_usd: unknown }).agent_usd;
  };

  it.skipIf(!existsSync(cli) || existsSync("/tmp/gh-aw/sandbox/firewall/logs/api-proxy-logs/token-usage.jsonl"))("measures zero for an agent step that never ran, and nothing for one that ran unmetered", () => {
    expect(measured("skipped")).toBe(0);
    expect(measured("failure")).toBeNull();
  }, 30_000);

  it.skipIf(!existsSync(cli))("keeps the hold when the measure did not arrive, rather than charging the allowance", () => {
    const r = run(["budget", "settle", "--key", "1-1-build", "--measured", join(dir, "absent.json")]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/the hold stays/);
  }, 30_000);
});

/** A data ref and the few other endpoints a conflict scan reads, in memory. */
function factory(items: { id: string; pr: number; status: string }[]) {
  const files = new Map<string, string>([
    ["ledger.json", JSON.stringify({ schema: "ledger/1", updated_at: "2026-12-05T18:00:00Z", recent: [], merge_queue: [], open: items.map((i) => ({ work_item: i.id, pipeline: "product_work", status: i.status, pr: i.pr })) })],
  ]);
  // The item's own record, which the one dispatcher reads before it sends a run.
  for (const i of items) {
    files.set(`work-items/${i.id}.json`, JSON.stringify({
      schema: "work-item/1", id: i.id, created_at: "2026-12-05T17:00:00Z", source: { kind: "issue", ref: "#9", actor: "someone" },
      trigger_class: "request", pipeline: "product_work", title: "t", body: "", priority: "normal",
      fingerprint: `sha256:${"a".repeat(64)}`, status: i.status, runs: [], pr: i.pr,
    }));
  }
  const blobs = new Map<string, string>();
  let version = 0;
  let pending: { path: string; sha: string }[] = [];
  const running: string[] = [];
  const dispatched: string[] = [];
  const gh = {
    repo: "o/r",
    pull: async () => ({ mergeable: false, head: { sha: "h" } }),
    defaultBranch: async () => "main",
    dispatchWorkflow: async (_w: string, _r: unknown, inputs: Record<string, string>) => void dispatched.push(inputs["work_item"]!),
    get: async (path: string) => {
      if (path.includes("/git/ref/")) return { object: { sha: `c${version}` } };
      if (path.includes("/git/commits/")) return { tree: { sha: `t${version}` } };
      if (path.includes("/git/trees/")) return { sha: `t${version}`, tree: [...files.keys()].map((p) => ({ path: p, type: "blob", sha: `${version}:${p}` })) };
      if (path.includes("/git/blobs/")) return { content: files.get(path.slice(path.indexOf(":") + 1)), encoding: "utf-8" };
      if (path.includes("factory-run.yml/runs?status=pending")) return { workflow_runs: running.map((w, i) => ({ id: i + 1, display_title: `factory-run ${w} (attempt 1)` })) };
      return { workflow_runs: [] };
    },
    send: async (_m: string, path: string, body: { content?: string; tree?: { path: string; sha: string }[] }) => {
      if (path.endsWith("/git/blobs")) {
        const sha = `b${blobs.size}`;
        blobs.set(sha, Buffer.from(body.content!, "base64").toString("utf8"));
        return { sha };
      }
      if (path.endsWith("/git/trees")) pending = body.tree!;
      if (path === "graphql") {
        const q = (body as { query?: string }).query ?? "";
        if (!q.includes("updateRefs(")) return { data: { repository: { id: "R" } } };
        for (const e of pending) files.set(e.path, blobs.get(e.sha)!);
        version++;
        return { data: { updateRefs: { clientMutationId: null } } };
      }
      return { sha: "new" };
    },
  } as unknown as GitHub;
  return { gh, running, dispatched };
}

describe("a conflict scan does not feed itself", () => {
  const A = "wi_01M8YDVC0364J3NPN9YJSMJH7B";
  const B = "wi_01M90D1MPHW0VN7CRE8548K1GR";
  const scan = (gh: GitHub, now: string, main = "m1") => runConflictsCommand({ gh, now, main, waitMs: 0 });

  it("starts nothing while a rebuild is queued: each dispatch replaced it, whose cancellation scanned again", async () => {
    const f = factory([{ id: A, pr: 20, status: "in_review" }, { id: B, pr: 37, status: "in_review" }]);
    f.running.push(A);
    const r = await scan(f.gh, "2026-12-05T18:23:00Z");
    expect(f.dispatched).toEqual([]);
    expect(r.queued).toEqual([B]);
  });

  it("passes over an item no rebuild can claim, and one already tried on this main", async () => {
    const f = factory([{ id: A, pr: 20, status: "running" }, { id: B, pr: 37, status: "in_review" }]);
    await scan(f.gh, "2026-12-05T18:23:00Z");
    expect(f.dispatched).toEqual([B]);
    await scan(f.gh, "2026-12-05T18:24:00Z");
    expect(f.dispatched).toEqual([B]);
    await scan(f.gh, "2026-12-05T18:25:00Z", "m2");
    await scan(f.gh, "2026-12-05T19:30:00Z", "m2");
    expect(f.dispatched).toEqual([B, B, B]);
  });
});
