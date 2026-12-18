// Test fakes stand in for untyped JSON, workflow YAML and prototype methods.
/* eslint-disable @typescript-eslint/no-unsafe-return */
/**
 * Behaviour proofs for audit fixes 13 to 24. Real runner code; the fakes sit at
 * the network boundary (an in-memory GitHub, a stubbed model API) and at the
 * process boundary (a stub coding CLI started as a real child process).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import YAML from "yaml";
import type { ChatDoc, FactoryConfig, GuardrailList, PolicyConfig, SandboxRecipe, WorkItemDoc } from "@bsf/shared";
import { GitHub, GitHubError } from "../src/lib/github.js";
import { FactoryStore } from "../src/state/store.js";
import { runCheckPrClear } from "../src/commands/check-pr.js";
import { runScheduleJob } from "../src/commands/schedule.js";
import { SLOT_WAIT_NOTE } from "../src/work/dispatch.js";
import { uploadCorrection } from "../src/local/memex-sync.js";
import { claudeCodeDriver } from "../src/harness/drivers/claude-code.js";
import { copilotDriver } from "../src/harness/drivers/copilot.js";
import { antigravityDriver } from "../src/harness/drivers/antigravity.js";
import { opencodeDriver } from "../src/harness/drivers/opencode.js";
import { spawnJsonlHarness } from "../src/harness/common.js";
import { resolveHarness } from "../src/harness/index.js";
import type { HarnessDriver, HarnessRunOptions } from "../src/harness/types.js";
import { parseSandboxSecretsEnv, runShellCommand } from "../src/sandbox/supervisor.js";
import { runChiefOfStaff } from "../src/chat/chief-of-staff.js";
import { runWorkSupervisor } from "../src/work/work-loop.js";
import { ulid } from "../src/lib/ids.js";

const SUBSCRIPTION_TOKEN = "sk-ant-oat01-test-subscription-token-000000000000";

/* ---------------------------------- fakes --------------------------------- */

/** The parts of the GitHub API the factory's store and pipelines use, in memory. */
class FakeGitHub extends GitHub {
  private readonly blobs = new Map<string, string>();
  private readonly trees = new Map<string, Array<{ path: string; mode: string; type: string; sha: string }>>();
  private readonly commits = new Map<string, { tree: { sha: string } }>();
  readonly refs = new Map<string, string>();
  readonly checkRuns: Array<Record<string, unknown>> = [];
  readonly dispatches: unknown[] = [];
  private n = 0;

  constructor() {
    super({ repo: "owner/fixture", token: "t" });
  }
  override async accessToken(): Promise<string> {
    return "";
  }
  private sha(): string {
    return createHash("sha1").update(String(++this.n)).digest("hex");
  }
  override async get<T>(path: string): Promise<T> {
    return this.handle("GET", path, {}) as T;
  }
  override async send<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    return this.handle(method, path, (body ?? {}) as Record<string, any>) as T;
  }

  handle(method: string, full: string, body: Record<string, any>): unknown {
    const path = full.replace(/^repos\/[^/]+\/[^/]+\//, "").split("?")[0]!;
    const missing = (): never => {
      throw new GitHubError(path, "HTTP 404");
    };
    if (path === "graphql") {
      if (String(body["query"]).includes("updateRefs")) {
        const none = "0".repeat(40);
        for (const u of body["variables"].updates) {
          if (!u.force && u.beforeOid !== (this.refs.get(u.name) ?? none)) return { errors: [{ message: "ref moved" }] };
          this.refs.set(u.name, u.afterOid);
        }
        return { data: {} };
      }
      return { data: { repository: { id: "R_1" } } };
    }
    if (path === "git/blobs") {
      const sha = this.sha();
      this.blobs.set(sha, body["encoding"] === "base64" ? body["content"] : Buffer.from(body["content"], "utf8").toString("base64"));
      return { sha };
    }
    if (path.startsWith("git/blobs/")) return { content: this.blobs.get(path.slice(10)) ?? missing(), encoding: "base64" };
    if (path === "git/trees") {
      const byPath = new Map((this.trees.get(body["base_tree"]) ?? []).map((e) => [e.path, e]));
      for (const e of body["tree"]) {
        if (e.sha === null) byPath.delete(e.path);
        else byPath.set(e.path, e);
      }
      const sha = this.sha();
      this.trees.set(sha, [...byPath.values()]);
      return { sha };
    }
    if (path.startsWith("git/trees/")) return { sha: path.slice(10), tree: this.trees.get(path.slice(10)) ?? missing(), truncated: false };
    if (path === "git/commits") {
      const sha = this.sha();
      this.commits.set(sha, { tree: { sha: body["tree"] } });
      return { sha };
    }
    if (path.startsWith("git/commits/")) return this.commits.get(path.slice(12)) ?? missing();
    if (path.startsWith("git/ref/")) return { object: { sha: this.refs.get(`refs/${path.slice(8)}`) ?? missing() } };
    if (path.startsWith("git/matching-refs/")) {
      const prefix = `refs/${path.slice(18)}`;
      return [...this.refs].filter(([r]) => r.startsWith(prefix)).map(([ref, sha]) => ({ ref, object: { sha } }));
    }
    if (path === "git/refs") {
      this.refs.set(body["ref"], body["sha"]);
      return {};
    }
    if (path.startsWith("git/refs/")) {
      const ref = `refs/${path.slice(9)}`;
      if (method === "DELETE") this.refs.delete(ref);
      else if (this.refs.has(ref)) this.refs.set(ref, body["sha"]);
      else missing();
      return {};
    }
    if (path === "check-runs") {
      this.checkRuns.push(body);
      return { id: this.checkRuns.length };
    }
    if (path.startsWith("check-runs/")) return {};
    if (path.endsWith("/dispatches")) {
      this.dispatches.push(body);
      return {};
    }
    return missing();
  }
}

/** A stand-in coding CLI. It logs each call and behaves as STUB_MODE says. */
const STUB_CLAUDE = `
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const prompt = Buffer.concat(chunks).toString("utf8");
const mode = process.env.STUB_MODE ?? "quiet";
const cwd = basename(process.cwd());
const role = prompt.includes("# Spec to Verify") ? "verifier" : prompt.includes("## Current Factory State Summary") ? "chief" : prompt.includes("repository prose rules") ? "prose" : "builder";
appendFileSync(process.env.STUB_LOG, JSON.stringify({ role, cwd, prompt }) + "\\n");
const done = (result) => { process.stdout.write(JSON.stringify({ type: "result", session_id: "sess_1", result }) + "\\n"); };
const out = process.env.BSF_OUT_DIR;
mkdirSync(out, { recursive: true });
if (role === "builder" && mode === "crash") { process.stderr.write("stub builder blew up"); process.exit(3); }
else if (role === "builder" && mode === "hang") { setTimeout(() => process.exit(0), 60000); }
else if (role === "builder" && mode === "break-b") {
  if (cwd === "tournament-B") {
    const gitDir = resolve(readFileSync(".git", "utf8").replace("gitdir:", "").trim());
    writeFileSync(join(gitDir, "index.lock"), "");
    writeFileSync("new.txt", "x");
  }
  done("built");
} else if (role === "verifier") {
  writeFileSync(join(out, "result.json"), JSON.stringify({ verdict: "pass", breakdown: "ok" }));
  done("ok");
} else if (role === "prose") {
  done(JSON.stringify({ violations: [{ id: "plain-code", pass: false }] }));
} else if (mode === "spend") {
  const res = await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY },
    body: JSON.stringify({ model: "claude-sonnet-5", messages: [{ role: "user", content: "hi" }] }),
  });
  await res.text();
  done("spent");
} else {
  done(role === "builder" ? "nothing to change" : "Noted.");
}
`;

/* --------------------------------- fixtures -------------------------------- */

let root: string;
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
const ENV_KEYS = ["FACTORY_HARNESS_AUTH", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "FACTORY_CLAUDE_BIN", "FACTORY_APP_ID", "FACTORY_APP_PRIVATE_KEY", "FACTORY_SANDBOX_ENV", "GITHUB_REPOSITORY", "STUB_MODE", "STUB_LOG", "SETUP_MARK", "PROBE_OUT", "PATH"];
let savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "bsf-audit-b-"));
  writeFileSync(join(root, "stub-claude.mjs"), STUB_CLAUDE);
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) if (k !== "PATH") delete process.env[k];
  const dir = mkdtempSync(join(root, "case-"));
  process.env["FACTORY_CLAUDE_BIN"] = join(root, "stub-claude.mjs");
  process.env["FACTORY_HARNESS_AUTH"] = SUBSCRIPTION_TOKEN;
  process.env["STUB_LOG"] = join(dir, "calls.jsonl");
  process.env["SETUP_MARK"] = join(dir, "setup-mark");
});
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const calls = (): Array<{ role: string; cwd: string; prompt: string }> =>
  existsSync(process.env["STUB_LOG"]!) ? readFileSync(process.env["STUB_LOG"]!, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];

function fixtureRepo(overrides: { maxAttempts?: number; auth?: "subscription" | "api_key" } = {}): string {
  const repoDir = mkdtempSync(join(root, "repo-"));
  for (const d of ["src", ".factory/definition", ".factory/sandbox", ".factory/guardrails"]) mkdirSync(join(repoDir, d), { recursive: true });
  writeFileSync(join(repoDir, "src", "main.txt"), "one\n");
  const cfg: FactoryConfig = {
    schema: "factory/3",
    harness: { driver: "claude-code", auth: overrides.auth ?? "subscription" },
    models: { chief_of_staff: "sonnet", builder: "sonnet", verifier: "sonnet", prose: "sonnet" },
    budget: { monthly_usd: 10, per_item_usd: 5, product_work_hard_stop_pct: 100, monthly_actions_minutes: 1000 },
    pipelines: {
      product_work: { auto_merge: false },
      gardening: { auto_merge: false, schedule: "0 3 * * 1" },
      hardening: { auto_merge: false, schedule: "0 4 * * 1" },
      definition: { auto_merge: false },
      conflict: { auto_merge: false },
    },
    limits: { chat_thread_usd: 5, chat_warm_minutes: 1, max_attempts: overrides.maxAttempts ?? 1, max_revisions: 1, step_time_budget_sec: 60, concurrency: { max_runs: 1 }, files_per_tidy_pr: 5, hardening_review_hours: 24 },
    sandbox: { amendments_auto_merge: false },
    data: { location: "same_repo", sessions: "never" },
  };
  writeFileSync(join(repoDir, ".factory/definition/factory.yaml"), YAML.stringify(cfg));
  const policy: PolicyConfig = {
    schema: "policy/1",
    trust: { associations: ["OWNER"], accept_label: "factory:accept" },
    paths: { definition: [".factory/definition/**", ".factory/prompts/**", ".factory/sandbox/sandbox.json", ".factory/sandbox/**"], guardrails: [".factory/guardrails/**"], protected: [".github/workflows/**"] },
    pipelines: {
      product_work: { may_change: ["code", "tests"] },
      gardening: { may_change: ["code", "tests"] },
      hardening: { may_change: ["guardrails:tighten", "tests"] },
      definition: { may_change: ["definition", "guardrails"], requires: "trusted_human_approval" },
      conflict: { may_change: ["code", "tests"] },
    },
  };
  writeFileSync(join(repoDir, ".factory/definition/policy.yaml"), YAML.stringify(policy));
  const recipe: SandboxRecipe = {
    schema: "sandbox/2", runs_on: "ubuntu-latest",
    setup: [`node -e "require('fs').appendFileSync(process.env.SETUP_MARK,'x')"`],
    services: [], daemons: [], checks: [], env: [], egress: [], cache_inputs: [], caches: [],
  };
  writeFileSync(join(repoDir, ".factory/sandbox/sandbox.json"), JSON.stringify(recipe));
  const guardrails: GuardrailList = {
    schema: "guardrails/2",
    guardrails: [{ id: "plain-code", kind: "prose", title: "Keep it plain", status: "active", paths: ["src/**"], why: "Readability", rule: "Keep it plain." }],
  };
  writeFileSync(join(repoDir, ".factory/guardrails/guardrails.yaml"), YAML.stringify(guardrails));
  git(repoDir, "init", "-q", "-b", "main");
  git(repoDir, "config", "user.name", "Test");
  git(repoDir, "config", "user.email", "test@example.com");
  git(repoDir, "add", "-A");
  git(repoDir, "commit", "-q", "-m", "initial");
  return repoDir;
}

function workItem(extra: Partial<WorkItemDoc> = {}): WorkItemDoc {
  const now = new Date().toISOString();
  return {
    schema: "work-item/2", id: `wi_${ulid()}`, pipeline: "product_work", status: "queued", title: "Fixture change",
    issue: null, pr: null, branch: null, spec_markdown: "Change a thing.", spec_version: 1, agreed_at: now,
    attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now, ...extra,
  };
}

async function seed(gh: FakeGitHub, item: WorkItemDoc): Promise<FactoryStore> {
  const store = new FactoryStore(gh);
  await store.saveWorkAndRun(item);
  return store;
}

const emptyChat = (id: string, turns: ChatDoc["turns"] = []): ChatDoc => {
  const at = new Date().toISOString();
  return { schema: "chat/1", id, title: "t", issue: null, created_at: at, updated_at: at, spent_usd: 0, turns };
};

/** Runs the real command line entry point in this process, with its GitHub calls answered by the fake. */
async function runCli(args: readonly string[], gh: FakeGitHub): Promise<{ code: number; out: string; err: string }> {
  vi.resetModules();
  const fresh = await import("../src/lib/github.js");
  vi.spyOn(fresh.GitHub.prototype, "get").mockImplementation((async (p: string) => gh.handle("GET", p, {})));
  vi.spyOn(fresh.GitHub.prototype, "send").mockImplementation((async (m: string, p: string, b: unknown) => gh.handle(m, p, (b ?? {}) as never)));
  vi.spyOn(fresh.GitHub.prototype, "accessToken").mockResolvedValue("");
  let out = "";
  let err = "";
  vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => ((out += s), true)) as never);
  vi.spyOn(process.stderr, "write").mockImplementation(((s: string) => ((err += s), true)) as never);
  const argv = process.argv;
  process.argv = ["node", "bsf", ...args];
  try {
    const code = await new Promise<number>((done) => {
      vi.spyOn(process, "exit").mockImplementation(((c: number) => done(c)) as never);
      void import("../src/cli.js");
    });
    return { code, out, err };
  } finally {
    process.argv = argv;
  }
}

/* ---------------------------------- proofs --------------------------------- */

describe("fix 13: subscription spend is reported, labelled, and never treated as money", () => {
  it("returns the metered estimate from a finished subscription session", async () => {
    process.env["STUB_MODE"] = "spend";
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (async (url: unknown, init?: RequestInit) => {
      if (!String(url).startsWith("https://api.anthropic.com")) return realFetch(url as string, init);
      return new Response(JSON.stringify({ model: "claude-sonnet-5", content: [], usage: { input_tokens: 100_000, output_tokens: 10_000 } }), { headers: { "content-type": "application/json" } });
    }));
    const dir = mkdtempSync(join(root, "drv-"));
    const res = await claudeCodeDriver.runSession(resolveHarness({ harness: { driver: "claude-code", auth: "subscription" } }), {
      role: "builder", model: "sonnet", prompt: "go", workspaceDir: dir, homeDir: join(dir, "home"), outDir: join(dir, "out"), budgetUsd: 1,
    });
    expect(res.finalText).toBe("spent");
    expect(res.spentUsd).toBeGreaterThan(0);
  }, 30_000);

  it("does not stop a subscription run on a dollar cap, and still stops an API-key run", async () => {
    const gh = new FakeGitHub();
    const item = workItem({ spent_usd: 500 });
    const store = await seed(gh, item);
    await store.recordSpend(1_000);
    const run = await runWorkSupervisor({ gh, repoDir: fixtureRepo(), workItemId: item.id });
    expect(run.outcome).toBe("passed");

    process.env["FACTORY_HARNESS_AUTH"] = "sk-ant-api03-test-key-000000000000000000";
    await expect(runWorkSupervisor({ gh, repoDir: fixtureRepo({ auth: "api_key" }), workItemId: item.id })).rejects.toThrow(/Budget cap reached/);
  }, 60_000);

  it("labels past run cost as included when telling the coding tool about it", async () => {
    const gh = new FakeGitHub();
    const store = new FactoryStore(gh);
    await store.saveChat(emptyChat("chat_cost1", [{
      id: "t_1", role: "assistant", actor: "factory-pipeline", at: new Date().toISOString(), text: "Finished.",
      pipeline_result: { work_item_id: `wi_${ulid()}`, run_id: `run_${ulid()}`, pipeline: "product_work", title: "x", outcome: "passed", pr: 1, gates: { static: "pass", formal: "skip", prose: "skip", verifier: "pass" }, cost_usd: 1.23, duration_sec: 1, summary: "done" },
    }]));
    await runChiefOfStaff({ gh, repoDir: fixtureRepo(), mode: "turn", chatId: "chat_cost1", actor: "owner", messageText: "what did that cost?" });
    const prompt = calls().find((c) => c.role === "chief")!.prompt;
    expect(prompt).toContain("Included (~$1.23 est.)");
    expect(prompt).not.toContain(", $1.23:");
  }, 30_000);
});

// Fix 14 (review feedback reaches the revision run) is proven by test/e2e-pipeline.test.ts, Scenario 10.

describe("fix 15: the clear check is posted under the required name", () => {
  it("posts Factory-Clear", async () => {
    const gh = new FakeGitHub();
    const store = new FactoryStore(gh);
    const now = new Date().toISOString();
    const gates = { static: "pass", formal: "skip", prose: "skip", verifier: "pass" } as const;
    await store.saveWorkAndRun(workItem({ pr: 5, status: "pr_open" }), {
      schema: "run/2", id: `run_${ulid()}`, work_item: `wi_${ulid()}`, pipeline: "product_work", mode: "standard", pr: 5, issue: null,
      head_sha: "abc1234567", actions_run_id: null, started_at: now, ended_at: now, duration_sec: 1, cost_usd: 0,
      outcome: "passed", gates, attempts: [], sandbox_edits: [],
    });
    const res = await runCheckPrClear({ gh, repoDir: root, prNumber: 5, headSha: "abc1234567" });
    expect(res.fastPath).toBe(true);
    expect(gh.checkRuns.map((c) => c["name"])).toEqual(["Factory-Clear"]);
  });
});

describe("fix 16: run-prose works with whichever harness is connected", () => {
  it("runs on a subscription login with no API key", async () => {
    const res = await runCli(["guardrails", "run-prose", "--repo-path", fixtureRepo(), "--files", "src/main.txt"], new FakeGitHub());
    expect(res.err).toContain("FAIL plain-code");
    expect(res.code).toBe(1);
  }, 30_000);
});

describe("a scheduled tick starts held requests when a crashed run no longer holds its slot", () => {
  it("frees the slot of a long-dead run and starts the held request", async () => {
    const gh = new FakeGitHub();
    const store = new FactoryStore(gh);
    const repoDir = fixtureRepo();
    const long = new Date(Date.now() - 5 * 3_600_000).toISOString();
    const base = { schema: "work-item/2" as const, pipeline: "product_work" as const, issue: null, pr: null, branch: null, spec_markdown: "x", spec_version: 1, agreed_at: null, attempts: 0, spent_usd: 0, blocked_reason: null };
    // A run that crashed: still "running" hours later. Every slot in the fixture is taken by one like it.
    const max = (await import("../src/state/store.js")).loadFactoryConfig(repoDir).limits.concurrency.max_runs;
    for (let i = 0; i < max; i++) {
      await store.saveWorkAndRun({ ...base, id: `wi_${ulid()}`, status: "running", title: "Crashed", waiting: null, created_at: long, updated_at: long });
    }
    const now = new Date().toISOString();
    const heldId = `wi_${ulid()}`;
    await store.saveWorkAndRun({ ...base, id: heldId, status: "queued", title: "Held", waiting: SLOT_WAIT_NOTE, dispatch_mode: "standard", created_at: now, updated_at: now });
    const r = await runScheduleJob({ gh, repoDir, job: "upgrade", defaultBranch: "main" });
    expect(r.status).toBeTruthy();
    expect(gh.dispatches).toHaveLength(1);
    expect((gh.dispatches[0] as { inputs: { work_item: string } }).inputs.work_item).toBe(heldId);
    expect((await store.readWorkItem(heldId))?.waiting).toBeNull();
  });
});

describe("fix 17: hardening is not queued twice for the same signals", () => {
  const harden = (gh: FakeGitHub, repoDir: string) => runScheduleJob({ gh, repoDir, job: "harden", defaultBranch: "main" });
  const finish = async (store: FactoryStore, id: string) => store.saveWorkAndRun({ ...(await store.readWorkItem(id))!, status: "merged" });
  const correction = (key: string, at: string) => ({ key, title: key, text: `rule ${key}`, at, by: "owner" });

  it("skips while one is active, then ignores signals already used", async () => {
    const gh = new FakeGitHub();
    const store = new FactoryStore(gh);
    const repoDir = fixtureRepo();
    await uploadCorrection(store, correction("first-signal", new Date().toISOString()));
    const first = await harden(gh, repoDir);
    expect(first.workItemId).toBeTruthy();
    await uploadCorrection(store, correction("second-signal", new Date().toISOString()));
    expect((await harden(gh, repoDir)).status).toContain("already active");

    await finish(store, first.workItemId!);
    const second = await harden(gh, repoDir);
    const spec = (await store.readWorkItem(second.workItemId!))!.spec_markdown;
    expect(spec).toContain("second-signal");
    expect(spec).not.toContain("first-signal");
    await finish(store, second.workItemId!);
    expect((await harden(gh, repoDir)).status).toContain("no new hardening signals");
    expect(gh.dispatches).toHaveLength(2);
  });

  it("still sees a correction that was said before the last pass but uploaded after it", async () => {
    const gh = new FakeGitHub();
    const store = new FactoryStore(gh);
    const repoDir = fixtureRepo();
    const saidEarlier = new Date(Date.now() - 60 * 60_000).toISOString();
    await uploadCorrection(store, correction("on-time", new Date().toISOString()));
    await finish(store, (await harden(gh, repoDir)).workItemId!);
    await new Promise((r) => setTimeout(r, 5));
    await uploadCorrection(store, correction("synced-late", saidEarlier));
    const next = await harden(gh, repoDir);
    expect(next.status).toContain("dispatched");
    expect((await store.readWorkItem(next.workItemId!))!.spec_markdown).toContain("synced-late");
  });
});

describe("fix 18: missing sign-in leaves the item blocked, not queued", () => {
  it("bsf work marks it blocked and tells the chat", async () => {
    delete process.env["FACTORY_HARNESS_AUTH"];
    const gh = new FakeGitHub();
    const item = workItem({ chat_id: "chat_auth1" });
    const store = await seed(gh, item);
    await store.saveChat(emptyChat("chat_auth1"));
    const res = await runCli(["work", "--repo", gh.repo, "--repo-path", fixtureRepo(), "--work-item", item.id], gh);
    expect(res.code).toBe(1);
    const after = await new FactoryStore(gh).readWorkItem(item.id);
    expect(after?.status).toBe("blocked");
    expect(after?.blocked_reason).toContain("no login for the coding tool");
    expect((await new FactoryStore(gh).readChat("chat_auth1"))?.turns.at(-1)?.text).toContain("needs your help");
  }, 30_000);
});

describe("fix 19: harness processes are safe to start and to feed", () => {
  const INJECTION = 'say "hi" & echo pwned> pwned.txt | more\nsecond line %PATH% (x) ^y';

  /** Puts a command with this name first on PATH; it records the arguments it was given. */
  function shim(name: string): string {
    const bin = mkdtempSync(join(root, "bin-"));
    const probe = join(bin, "probe.mjs");
    writeFileSync(probe, `import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.PROBE_OUT, JSON.stringify(process.argv.slice(2)));\n`);
    if (process.platform === "win32") {
      writeFileSync(join(bin, `${name}.cmd`), `@"${process.execPath}" "${probe}" %*\r\n`);
    } else {
      writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${probe}" "$@"\n`);
      chmodSync(join(bin, name), 0o755);
    }
    process.env["PATH"] = `${bin}${delimiter}${process.env["PATH"]}`;
    process.env["PROBE_OUT"] = join(bin, "argv.json");
    return bin;
  }
  const runOpts = (dir: string): HarnessRunOptions => ({
    role: "builder", model: "m", prompt: INJECTION, workspaceDir: dir, homeDir: join(dir, "home"), outDir: join(dir, "out"), budgetUsd: 1, timeoutMs: 20_000,
  });

  it("passes awkward arguments through unchanged and runs nothing from them", async () => {
    shim("bsfprobe");
    const dir = mkdtempSync(join(root, "ws-"));
    const args = ["a & echo x> pwned.txt", "two words", "(p|q) <r> ^s", 'quo"te'];
    const res = await spawnJsonlHarness({ bin: "bsfprobe", args, cwd: dir, env: { ...(process.env as Record<string, string>) }, runOpts: runOpts(dir), secrets: [] });
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(process.env["PROBE_OUT"]!, "utf8"))).toEqual(args);
    expect(existsSync(join(dir, "pwned.txt"))).toBe(false);
  }, 30_000);

  const drivers: ReadonlyArray<[HarnessDriver, string]> = [[copilotDriver, "copilot"], [antigravityDriver, "agy"], [opencodeDriver, "opencode"]];
  it.each(drivers)("%#: an argv-only tool gets a short safe argument for a huge multiline prompt", async (driver, name) => {
    shim(name);
    const dir = mkdtempSync(join(root, "ws-"));
    const huge = `${INJECTION}\n${"y".repeat(200_000)}`;
    // An API-key run only starts on a model the factory can price, so the tool is given an OpenAI provider and model.
    const resolved = resolveHarness({ harness: { driver: driver.id, auth: "api_key", provider: "openai" } }, {}, "test-key-000000");
    const res = await driver.runSession(resolved, { ...runOpts(dir), prompt: huge, model: "gpt-4.1" });
    expect(res.exitCode).toBe(0);
    const argv = JSON.parse(readFileSync(process.env["PROBE_OUT"]!, "utf8")) as string[];
    expect(Math.max(...argv.map((a) => a.length))).toBeLessThan(2_000);
    expect(readFileSync(join(dir, "out", "prompt.md"), "utf8")).toBe(huge);
    expect(existsSync(join(dir, "pwned.txt"))).toBe(false);
  }, 30_000);

  it("survives a tool that exits before reading its input", async () => {
    const dir = mkdtempSync(join(root, "ws-"));
    const res = await spawnJsonlHarness({
      bin: process.execPath, args: ["-e", "process.exit(7)"], cwd: dir, env: { ...(process.env as Record<string, string>) },
      runOpts: runOpts(dir), secrets: [], stdinText: "z".repeat(16 * 1024 * 1024),
    });
    expect(res.exitCode).toBe(7);
    await new Promise((r) => setTimeout(r, 200));
  }, 30_000);
});

describe("fix 20: a timed-out command takes its child processes with it", () => {
  it("kills a grandchild that ignores the polite signal", async () => {
    const dir = mkdtempSync(join(root, "sh-"));
    writeFileSync(join(dir, "leaf.mjs"), `import { writeFileSync } from "node:fs";\nprocess.on("SIGTERM", () => {});\nwriteFileSync("leaf.pid", String(process.pid));\nsetTimeout(() => {}, 40000);\n`);
    writeFileSync(join(dir, "mid.mjs"), `import { spawn } from "node:child_process";\nspawn(process.execPath, ["leaf.mjs"], { stdio: "inherit", windowsHide: true });\nsetTimeout(() => {}, 40000);\n`);
    const started = Date.now();
    const res = await runShellCommand(`node mid.mjs && echo done`, { cwd: dir, timeoutMs: 3_000 });
    expect(res.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(20_000);
    const pid = Number(readFileSync(join(dir, "leaf.pid"), "utf8"));
    const alive = (): boolean => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
    expect(alive()).toBe(false);
  }, 30_000);
});

describe("fix 21: unreadable sandbox secrets give a plain message without leaking them", () => {
  it("throws plain English for broken JSON", () => {
    let message = "";
    try { parseSandboxSecretsEnv('{"KEY": "super-secret-value",}'); } catch (e) { message = (e as Error).message; }
    expect(message).toMatch(/look like JSON but cannot be read/);
    expect(message).not.toContain("super-secret-value");
    expect(parseSandboxSecretsEnv("A=1\n# c\nB='two'")).toEqual({ A: "1", B: "two" });
  });
});

describe("fix 22: setup always runs where the checks run", () => {
  it("runs setup before the checks", async () => {
    const gh = new FakeGitHub();
    const item = workItem();
    await seed(gh, item);
    const run = await runWorkSupervisor({ gh, repoDir: fixtureRepo(), workItemId: item.id });
    expect(run.outcome).toBe("passed");
    expect(readFileSync(process.env["SETUP_MARK"]!, "utf8")).toBe("x");
  }, 30_000);
});

describe("fix 23: a failing tournament candidate leaves no worktrees behind", () => {
  it("removes both after one candidate throws", async () => {
    process.env["STUB_MODE"] = "break-b";
    const gh = new FakeGitHub();
    const item = workItem({ candidates: 2 });
    await seed(gh, item);
    const repoDir = fixtureRepo();
    await expect(runWorkSupervisor({ gh, repoDir, workItemId: item.id })).rejects.toThrow(/index\.lock/);
    expect(git(repoDir, "worktree", "list").split("\n")).toHaveLength(1);
  }, 30_000);
});

describe("fix 24: a builder that crashed or timed out with no change is not sent on to the gates", () => {
  async function run(mode: string, opts: Parameters<typeof fixtureRepo>[0], extra: Partial<WorkItemDoc> = {}) {
    process.env["STUB_MODE"] = mode;
    const gh = new FakeGitHub();
    const item = workItem(extra);
    await seed(gh, item);
    return runWorkSupervisor({ gh, repoDir: fixtureRepo(opts), workItemId: item.id });
  }

  it("records a crash, retries, and never verifies unchanged code", async () => {
    const res = await run("crash", { maxAttempts: 2 });
    expect(res.outcome).toBe("failed");
    expect(res.attempts).toHaveLength(2);
    expect(res.attempts[0]?.verifier_breakdown).toContain("exited with code 3");
    expect(res.attempts[0]?.verifier_breakdown).toContain("stub builder blew up");
    expect(calls().filter((c) => c.role === "verifier")).toHaveLength(0);
  }, 30_000);

  it("records a timeout", async () => {
    // The shortest step budget the config allows is a minute; shorten it at the driver so the test is quick.
    const real = claudeCodeDriver.runSession.bind(claudeCodeDriver);
    vi.spyOn(claudeCodeDriver, "runSession").mockImplementation((r, o) => real(r, { ...o, timeoutMs: 2_000 }));
    const res = await run("hang", {});
    expect(res.outcome).toBe("failed");
    expect(res.attempts[0]?.verifier_breakdown).toContain("timed out");
    expect(calls().filter((c) => c.role === "verifier")).toHaveLength(0);
  }, 30_000);

  it("applies the same rule to both tournament candidates", async () => {
    const res = await run("crash", {}, { candidates: 2 });
    expect(res.outcome).toBe("failed");
    expect(res.attempts[0]?.verifier_breakdown).toContain("exited with code 3");
    expect(calls().filter((c) => c.role === "verifier")).toHaveLength(0);
  }, 30_000);
});
