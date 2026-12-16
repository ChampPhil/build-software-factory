// Test fakes stand in for untyped JSON, workflow YAML and prototype methods.
/* eslint-disable @typescript-eslint/no-implied-eval, @typescript-eslint/unbound-method */
/**
 * Behaviour proofs for audit fixes 1-12 that the existing suites do not already cover.
 * Fakes sit only at the network and process boundaries.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import YAML from "yaml";
import type { ChatDoc, InboxEnvelope, WorkItemDoc } from "@bsf/shared";
import { GitHub, GitHubError } from "../src/lib/github.js";
import { DataRefStore } from "../src/lib/dataref.js";
import { FactoryStore, loadPolicyConfig } from "../src/state/store.js";
import { runChiefOfStaff, validateDefinitionEdits } from "../src/chat/chief-of-staff.js";
import { runWorkSupervisor } from "../src/work/work-loop.js";
import { reapStaleLiveRefs } from "../src/live/live-publisher.js";
import { runProseGuardrails } from "../src/guardrails/engine.js";
import { copilotDriver } from "../src/harness/drivers/copilot.js";
import { antigravityDriver } from "../src/harness/drivers/antigravity.js";
import { opencodeDriver } from "../src/harness/drivers/opencode.js";
import type { HarnessDriver, ResolvedHarness } from "../src/harness/types.js";

// The memex binary is a real downloaded program: stand in for it at the process boundary.
vi.mock("../src/local/memex-bin.js", () => ({ ensureMemex: async () => "fake-memex" }));
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const execFileSync = ((file: string, args?: readonly string[], options?: object) => {
    if (file !== "fake-memex") return real.execFileSync(file, args as string[], { windowsHide: true, ...options });
    if (args?.includes("sessions")) return JSON.stringify([{ id: "s1", updated_at: "2020-01-01T00:00:00Z" }]);
    if (args?.includes("session")) {
      return JSON.stringify({ messages: [{ role: "user", content: "No, don't mock the database in tests.", timestamp: "2020-01-01T00:00:00Z" }] });
    }
    return "";
  }) as typeof real.execFileSync;
  return { ...real, execFileSync };
});

const REPO = "owner/fixture";

/* ------------------------------- in-memory GitHub ------------------------------ */

class MemoryGitHub extends GitHub {
  readonly blobs = new Map<string, string>();
  readonly trees = new Map<string, { path: string; mode: string; type: string; sha: string }[]>();
  readonly commits = new Map<string, { tree: { sha: string }; parents: { sha: string }[] }>();
  readonly refs = new Map<string, string>();
  readonly dispatches: unknown[] = [];
  /** Throw (or observe) before a request is served. */
  before: (method: string, path: string, body: Record<string, unknown>) => void | Promise<void> = () => undefined;
  private n = 0;

  constructor() {
    super({ repo: REPO, token: "t" });
  }

  private id(): string {
    return createHash("sha1").update(`o${this.n++}`).digest("hex");
  }

  override async accessToken(): Promise<string> {
    return "";
  }

  override async get<T>(path: string): Promise<T> {
    return (await this.serve("GET", path, {})) as T;
  }

  override async send<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    return (await this.serve(method, path, (body ?? {}) as Record<string, unknown>)) as T;
  }

  async serve(method: string, full: string, body: Record<string, unknown>): Promise<unknown> {
    const path = full.replace(/^\/?repos\/[^/]+\/[^/?]+\/?/, "").split("?")[0]!;
    await this.before(method, path, body);
    const missing = (): never => {
      throw new GitHubError(full, "HTTP 404: Not Found");
    };
    if (path === "graphql") {
      const query = body["query"] as string;
      const vars = body["variables"] as { updates?: { name: string; afterOid: string; beforeOid?: string }[] };
      if (query.includes("updateRefs")) {
        const none = "0".repeat(40);
        for (const u of vars.updates ?? []) {
          if (u.beforeOid !== undefined && u.beforeOid !== (this.refs.get(u.name) ?? none)) return { errors: [{ message: "ref moved" }] };
          if (u.afterOid === none) this.refs.delete(u.name);
          else this.refs.set(u.name, u.afterOid);
        }
        return { data: {} };
      }
      const repository: Record<string, unknown> = { id: "R_1" };
      for (const [, key, oid] of query.matchAll(/(b\d+):object\(oid:"([0-9a-f]+)"\)/g)) {
        const b = this.blobs.get(oid!);
        if (b !== undefined) repository[key!] = { text: Buffer.from(b, "base64").toString("utf8"), isTruncated: false, isBinary: false };
      }
      return { data: { repository } };
    }
    if (method === "POST" && path === "git/blobs") {
      const raw = (body["content"] ?? "") as string;
      const sha = this.id();
      this.blobs.set(sha, body["encoding"] === "base64" ? raw : Buffer.from(raw, "utf8").toString("base64"));
      return { sha };
    }
    if (path.startsWith("git/blobs/")) {
      const b = this.blobs.get(path.slice(10));
      return b === undefined ? missing() : { content: b, encoding: "base64" };
    }
    if (method === "POST" && path === "git/trees") {
      const entries = new Map((this.trees.get((body["base_tree"] ?? "") as string) ?? []).map((e) => [e.path, e]));
      for (const e of body["tree"] as { path: string; mode?: string; type?: string; sha?: string | null; content?: string }[]) {
        if (e.sha === null) {
          entries.delete(e.path);
          continue;
        }
        let sha = e.sha ?? "";
        if (!sha) {
          sha = this.id();
          this.blobs.set(sha, Buffer.from(e.content ?? "", "utf8").toString("base64"));
        }
        entries.set(e.path, { path: e.path, mode: e.mode ?? "100644", type: e.type ?? "blob", sha });
      }
      const sha = this.id();
      this.trees.set(sha, [...entries.values()]);
      return { sha, tree: [...entries.values()] };
    }
    if (path.startsWith("git/trees/")) {
      const t = this.trees.get(path.slice(10));
      return t ? { sha: path.slice(10), tree: t, truncated: false } : missing();
    }
    if (method === "POST" && path === "git/commits") {
      const sha = this.id();
      const c = { tree: { sha: String(body["tree"]) }, parents: ((body["parents"] as string[] | undefined) ?? []).map((s) => ({ sha: s })) };
      this.commits.set(sha, c);
      return { sha, ...c };
    }
    if (path.startsWith("git/commits/")) {
      const c = this.commits.get(path.slice(12));
      return c ? { sha: path.slice(12), ...c } : missing();
    }
    if (path.startsWith("git/ref/")) {
      const sha = this.refs.get(`refs/${path.slice(8)}`);
      return sha ? { ref: `refs/${path.slice(8)}`, object: { sha } } : missing();
    }
    if (path.startsWith("git/matching-refs/")) {
      const prefix = `refs/${path.slice(18)}`;
      return [...this.refs].filter(([r]) => r.startsWith(prefix)).map(([ref, sha]) => ({ ref, object: { sha } }));
    }
    if (method === "POST" && path === "git/refs") {
      this.refs.set(String(body["ref"]), String(body["sha"]));
      return {};
    }
    if (path.startsWith("git/refs/")) {
      const ref = `refs/${path.slice(9)}`;
      if (method === "DELETE") this.refs.delete(ref);
      else this.refs.set(ref, String(body["sha"]));
      return {};
    }
    if (method === "GET" && path === "") return { default_branch: "main" };
    if (method === "POST" && path === "issues") return { number: 5 };
    if (method === "POST" && path.startsWith("actions/workflows/")) {
      this.dispatches.push(body);
      return {};
    }
    if (method === "POST" && /^issues\/\d+\/comments$/.test(path)) return { id: 1 };
    return missing();
  }

  inbox(): string[] {
    return [...this.refs.keys()].filter((r) => r.startsWith("refs/factory/inbox/"));
  }
}

/* ----------------------------------- fixtures ---------------------------------- */

const root = resolve(process.cwd(), "..");
let dir: string;
const saved = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bsf-audit-a-"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** A factory definition copied from the shipped templates. */
function factoryRepo(): string {
  const repo = join(dir, "repo");
  mkdirSync(join(repo, ".factory", "definition"), { recursive: true });
  mkdirSync(join(repo, ".factory", "sandbox"), { recursive: true });
  for (const f of ["factory.yaml", "policy.yaml"]) {
    writeFileSync(join(repo, ".factory", "definition", f), readFileSync(join(root, "templates", "definition", f), "utf8"));
  }
  writeFileSync(
    join(repo, ".factory", "sandbox", "sandbox.json"),
    JSON.stringify({ schema: "sandbox/2", runs_on: "ubuntu-latest", setup: [], services: [], daemons: [], checks: [], env: [], egress: [], cache_inputs: [], caches: [] }),
  );
  return repo;
}

/** A stand-in coding tool: a real child process that behaves as CHIEF_STUB says. */
function stubClaude(behaviour: "answer" | "silent" | "leak"): void {
  const file = join(dir, "stub.mjs");
  writeFileSync(
    file,
    `for await (const c of process.stdin) void c;
const b = ${JSON.stringify(behaviour)};
if (b === "answer") console.log(JSON.stringify({ type: "result", session_id: "s", result: "Here you go." }));
if (b === "silent") process.stderr.write("could not open the config file\\n");
if (b === "leak") { process.stderr.write("bad key " + ${JSON.stringify("sk-ant-oat01-" + "z".repeat(30))} + "\\n"); process.exitCode = 3; }
`,
  );
  process.env["FACTORY_CLAUDE_BIN"] = file;
  process.env["FACTORY_HARNESS_AUTH"] = "sk-ant-oat01-" + "z".repeat(30);
}

async function putInbox(gh: GitHub, env: InboxEnvelope): Promise<void> {
  await new DataRefStore(gh, `refs/factory/inbox/${env.id}`).commit([{ path: "envelope.json", content: JSON.stringify(env) }], "inbox");
}

const turnEnvelope = (id: string, text: string, chat = "chat_audit"): InboxEnvelope => ({
  id, at: new Date().toISOString(), actor: "owner", kind: "chat_turn", chat_id: chat, text,
});
const SPEC = { version: 1, pipeline: "product_work" as const, title: "A change", spec_markdown: "Do it" };

const warm = (gh: GitHub, repoDir: string): Promise<void> =>
  runChiefOfStaff({ gh, repoDir, mode: "warm", actor: "owner", chatId: "warm_x", warmMsOverride: 1_500, pollMsOverride: 50 });

async function runCli(argv: string[], gh: MemoryGitHub, mocks: () => void = () => undefined): Promise<number> {
  vi.resetModules();
  mocks();
  const { GitHub: Fresh } = await import("../src/lib/github.js");
  vi.spyOn(Fresh.prototype, "get").mockImplementation((p: string) => gh.get(p));
  vi.spyOn(Fresh.prototype, "send").mockImplementation((m, p, b) => gh.send(m, p, b));
  const oldArgv = process.argv;
  process.argv = ["node", "bsf", ...argv];
  try {
    return await new Promise<number>((done) => {
      vi.spyOn(process, "exit").mockImplementation(((code?: number) => done(code ?? 0)) as never);
      void import("../src/cli.js");
    });
  } finally {
    process.argv = oldArgv;
  }
}

/* -------------------------------------------------------------------------- B1 */

describe("fix 1: no coding tool gets a prompt too big for one command-line argument", () => {
  const drivers: [HarnessDriver, string, string][] = [
    [copilotDriver, "copilot", "copilot"],
    [antigravityDriver, "agy", "antigravity"],
    [opencodeDriver, "opencode", "opencode"],
  ];
  it.each(drivers.map((d) => [d[1], d[0], d[2]] as const))("%s receives a short pointer to the prompt file", async (bin, driver, id) => {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const recorder = join(binDir, "record.cjs");
    writeFileSync(recorder, `require("fs").writeFileSync("argv.json", JSON.stringify(process.argv.slice(2)));`);
    if (process.platform === "win32") {
      writeFileSync(join(binDir, `${bin}.cmd`), `@"${process.execPath}" "%~dp0record.cjs" %*\r\n`);
    } else {
      writeFileSync(join(binDir, bin), `#!/bin/sh\nexec "${process.execPath}" "${recorder}" "$@"\n`);
      chmodSync(join(binDir, bin), 0o755);
    }
    process.env["PATH"] = `${binDir}${delimiter}${process.env["PATH"] ?? ""}`;
    const prompt = "A".repeat(200 * 1024);
    const resolved = { driver: id, auth: "api_key", provider: "openai", billingMode: "api", authSecret: "k-test-value", label: id, config: { driver: id, auth: "api_key" } } as unknown as ResolvedHarness;
    const res = await driver.runSession(resolved, {
      role: "builder", model: "m", prompt, workspaceDir: dir, homeDir: join(dir, "home"), outDir: join(dir, "out"), budgetUsd: 1, timeoutMs: 20_000,
    });
    expect(res.exitCode).toBe(0);
    const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf8")) as string[];
    expect(Math.max(...argv.map((a) => a.length))).toBeLessThan(32_768);
    expect(argv.join(" ")).toContain("prompt.md");
    expect(readFileSync(join(dir, "out", "prompt.md"), "utf8")).toContain(prompt);
  }, 30_000);
});

/* ----------------------------------------------------------------------- B2/B3 */

describe("fix 3: nothing is left stuck", () => {
  it("removes only live refs that went quiet long ago", async () => {
    const gh = new MemoryGitHub();
    for (const [id, age] of [["run_old", 4 * 3_600_000], ["run_new", 60_000]] as const) {
      await new DataRefStore(gh, `refs/factory/live/${id}`).commit(
        [{ path: "status.json", content: JSON.stringify({ updated_at: new Date(Date.now() - age).toISOString() }) }],
        "live",
      );
    }
    expect(await reapStaleLiveRefs(gh)).toBe(1);
    expect(gh.refs.has("refs/factory/live/run_old")).toBe(false);
    expect(gh.refs.has("refs/factory/live/run_new")).toBe(true);
  });

  it("a run refused before it starts (budget used up) is not left queued and says why", async () => {
    const gh = new MemoryGitHub();
    const store = new FactoryStore(gh);
    const at = new Date().toISOString();
    await store.saveChat({ schema: "chat/1", id: "chat_budget", title: "t", created_at: at, updated_at: at, spent_usd: 0, turns: [] });
    const item: WorkItemDoc = {
      schema: "work-item/2", id: "wi_01M9ZJ0JHPFWZKCKK7P6SSWRR0", pipeline: "product_work", status: "queued", title: "Too costly",
      chat_id: "chat_budget", issue: null, pr: null, branch: null, spec_markdown: "x", spec_version: 1,
      agreed_at: at, attempts: 0, spent_usd: 10_000, blocked_reason: null, waiting: null, created_at: at, updated_at: at,
    };
    await store.saveWorkAndRun(item);
    await expect(runWorkSupervisor({ gh, repoDir: factoryRepo(), workItemId: item.id })).rejects.toThrow(/Budget cap/);
    const after = (await store.readState()).open_items.find((i) => i.id === item.id);
    expect(after?.status).toBe("escalated");
    expect(after?.blocked_reason).toContain("Budget cap");
    expect((await store.readChat("chat_budget"))?.turns.at(-1)?.text).toContain("Budget cap");
  });
});

/* -------------------------------------------------------------------------- B4 */

describe("fix 4: a failing prose reviewer is a failed gate, not a crash", () => {
  it.each([
    ["answers with an error status", async () => new Response("overloaded", { status: 500 })],
    ["cannot be reached", async () => Promise.reject(new Error("connection reset"))],
  ])("when the model service %s", async (_name, fetchImpl) => {
    writeFileSync(join(dir, "a.txt"), "hello");
    const res = await runProseGuardrails({
      repoDir: dir, changedFiles: ["a.txt"], model: "m", apiKey: "k", fetchImpl: fetchImpl,
      list: { schema: "guardrails/2", guardrails: [{ id: "p", kind: "prose", title: "P", status: "active", paths: ["**"], why: "w", rule: "r" }] },
    });
    expect(res.ok).toBe(false);
    expect(res.failures[0]?.id).toBe("prose-error");
  });
});

/* -------------------------------------------------------------------------- B5 */

interface Workflow {
  jobs: Record<string, { if?: string; secrets?: unknown; steps: { uses?: string; with?: { ref?: string }; env?: Record<string, string>; run?: string }[] }>;
}
const workflow = (name: string): Workflow => YAML.parse(readFileSync(join(root, "templates", "workflows", name), "utf8")) as Workflow;
/** The workflow conditions used here are also valid JavaScript. */
const holds = (expr: string, github: object, inputs: object = {}): boolean =>
  Boolean(new Function("github", "inputs", `return (${expr.replace(/==/g, "===").replace(/!===?/g, "!==")});`)(github, inputs));

describe("fix 5: an issue message reaches the Chief of Staff", () => {
  const jobs = workflow("factory-chat.yml").jobs;
  const ran = (event: string, sender: string, mode?: string): string[] =>
    Object.entries(jobs)
      .filter(([, j]) => holds(j.if!, { event_name: event, event: { sender: { type: sender } } }, mode ? { mode } : {}))
      .map(([n]) => n);

  it("runs one short job for a person, none for a bot, and the waiting daemon only when asked", () => {
    expect(ran("issues", "User")).toEqual(["fast-event"]);
    expect(ran("issue_comment", "User")).toEqual(["fast-event"]);
    expect(ran("issue_comment", "Bot")).toEqual([]);
    expect(ran("workflow_dispatch", "User", "turn")).toEqual(["fast-event"]);
    expect(ran("workflow_dispatch", "User", "warm")).toEqual(["warm-daemon"]);
  });

  it("never puts the message text into a shell script", () => {
    const scripts = Object.values(jobs).flatMap((j) => j.steps.map((s) => s.run ?? "")).join("\n");
    expect(scripts).not.toMatch(/github\.event\.(comment\.body|issue\.body|issue\.title)/);
  });

  it("the command line reads the comment from the event and passes it on as the message", async () => {
    const repo = factoryRepo();
    const eventFile = join(dir, "event.json");
    const text = 'Add a "dark mode"; $(rm -rf /) `id`';
    writeFileSync(eventFile, JSON.stringify({ action: "created", issue: { title: "t" }, comment: { body: text, author_association: "OWNER", user: { type: "User" } } }));
    process.env["GITHUB_EVENT_NAME"] = "issue_comment";
    process.env["GITHUB_EVENT_PATH"] = eventFile;
    const seen: { messageText?: string; issueNumber?: number; mode?: string }[] = [];
    const code = await runCli(
      ["chat", "--mode", "turn", "--chat-id", "chat_issue_7", "--issue", "7", "--repo", REPO, "--repo-path", repo],
      new MemoryGitHub(),
      () => vi.doMock("../src/chat/chief-of-staff.js", () => ({ runChiefOfStaff: async (o: (typeof seen)[number]) => void seen.push(o) })),
    );
    vi.doUnmock("../src/chat/chief-of-staff.js");
    expect(code).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ mode: "turn", issueNumber: 7, messageText: text });
  }, 30_000);
});

/* -------------------------------------------------------------------------- B6 */

describe("fix 6: local-hook --sync uploads corrections and only then marks them sent", () => {
  function consent(): string {
    const repo = join(dir, "work");
    mkdirSync(repo, { recursive: true });
    const home = join(dir, "home");
    mkdirSync(join(home, ".config", "bsf"), { recursive: true });
    writeFileSync(join(home, ".config", "bsf", "local-hook.json"), JSON.stringify({ consents: [{ repo: REPO, repoPath: repo, allowPublic: false, withChecks: false, installedAt: "2020-01-01T00:00:00Z" }] }));
    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;
    return repo;
  }
  const sync = (repo: string, gh: MemoryGitHub): Promise<number> =>
    runCli(["local-hook", "--sync", "--force", "--repo", REPO, "--repo-path", repo], gh);

  it("writes the correction to the factory's shared record", async () => {
    const repo = consent();
    const gh = new MemoryGitHub();
    expect(await sync(repo, gh)).toBe(0);
    const said = await new FactoryStore(gh).data.readJson<{ records: { text: string }[] }>("hooks/said.json");
    expect(said?.records.map((r) => r.text).join()).toContain("mock the database");
  }, 30_000);

  it("sends it again on the next sync when the upload failed", async () => {
    const repo = consent();
    const gh = new MemoryGitHub();
    gh.before = (method) => {
      if (method !== "GET") throw new GitHubError("x", "HTTP 503");
    };
    await sync(repo, gh);
    gh.before = () => undefined;
    await sync(repo, gh);
    const said = await new FactoryStore(gh).data.readJson<{ records: unknown[] }>("hooks/said.json");
    expect(said?.records).toHaveLength(1);
  }, 30_000);
});

/* -------------------------------------------------------------------------- B7 */

describe("fix 7: a fork's code never runs next to the factory's secrets", () => {
  const jobs = workflow("factory-check.yml").jobs;
  const event = (from: string) => ({
    event_name: "pull_request_target",
    repository: REPO,
    ref: "refs/heads/main",
    event: { action: "opened", pull_request: { head: { repo: { full_name: from } } }, review: {}, check_suite: {} },
  });
  const ran = (from: string): string[] => Object.entries(jobs).filter(([, j]) => holds(j.if!, event(from))).map(([n]) => n);
  const runsPrCode = (name: string): boolean => jobs[name]!.steps.some((s) => s.with?.ref?.includes("pull_request.head"));

  it("checks a branch of this repository, and only reports on a fork", () => {
    expect(ran(REPO)).toContain("clear");
    expect(ran(REPO)).not.toContain("clear-fork");
    expect(ran("stranger/fixture")).toContain("clear-fork");
    expect(ran("stranger/fixture")).not.toContain("clear");
    for (const name of ran("stranger/fixture")) expect(runsPrCode(name)).toBe(false);
  });

  it("the fork note checks out nothing and holds only the built-in token", () => {
    const steps = jobs["clear-fork"]!.steps;
    expect(steps.some((s) => s.uses)).toBe(false);
    expect(JSON.stringify(steps).match(/secrets\.\w+/g)).toEqual(["secrets.GITHUB_TOKEN"]);
    expect(steps[0]!.run).toContain("name=Factory-Clear");
  });
});

/* ---------------------------------------------------------------------- B8-B11 */

describe("fix 8: one bad message does not stop the waiting daemon", () => {
  it("reports it in the chat and still handles the next one", async () => {
    const gh = new MemoryGitHub();
    await putInbox(gh, {
      id: "a_bad", at: new Date(1).toISOString(), actor: "owner", kind: "apply_definition_edit", chat_id: "chat_audit",
      edit: { id: "def_1", summary: "Change app code", edits: [{ path: "src/app.js", content: "x" }] },
    });
    await putInbox(gh, { id: "b_good", at: new Date(2).toISOString(), actor: "owner", kind: "approve", chat_id: "chat_audit", spec: SPEC });
    await warm(gh, factoryRepo());
    const store = new FactoryStore(gh);
    expect((await store.readState()).open_items.map((i) => i.title)).toEqual(["A change"]);
    expect((await store.readChat("chat_audit"))?.turns.some((t) => t.text.includes("Definition edit rejected"))).toBe(true);
    expect(gh.inbox()).toEqual([]);
  }, 20_000);

  it("says so in the chat when an approved run could not be started", async () => {
    const gh = new MemoryGitHub();
    gh.before = (_m, path) => {
      if (path.startsWith("actions/workflows/")) throw new GitHubError(path, "HTTP 403: Actions are turned off");
    };
    await putInbox(gh, { id: "a_go", at: new Date().toISOString(), actor: "owner", kind: "approve", chat_id: "chat_audit", spec: SPEC });
    await warm(gh, factoryRepo());
    const store = new FactoryStore(gh);
    expect((await store.readChat("chat_audit"))?.turns.some((t) => t.text.includes("Actions are turned off"))).toBe(true);
    expect((await store.readState()).open_items).toHaveLength(1);
    expect(gh.inbox()).toEqual([]);
  }, 20_000);
});

describe("fix 9: the waiting daemon keeps saying it is alive", () => {
  it("refreshes its heartbeat every 30 seconds with nothing to do", async () => {
    const repo = factoryRepo();
    const gh = new MemoryGitHub();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const beats: string[] = [];
    const real = FactoryStore.prototype.setWarmChat;
    vi.spyOn(FactoryStore.prototype, "setWarmChat").mockImplementation(async function (this: FactoryStore, doc) {
      if (doc) beats.push(doc.heartbeat_at);
      return real.call(this, doc);
    });
    const run = runChiefOfStaff({ gh, repoDir: repo, mode: "warm", actor: "owner", warmMsOverride: 100_000 });
    await vi.advanceTimersByTimeAsync(110_000);
    await run;
    expect(beats.length).toBeGreaterThanOrEqual(4);
    const gaps = beats.slice(1).map((b, i) => Date.parse(b) - Date.parse(beats[i]!));
    expect(Math.max(...gaps)).toBeLessThan(60_000);
  }, 20_000);
});

describe("fix 10: a message leaves the inbox only after it is safe", () => {
  it("the typed text is already in the chat when the inbox message is deleted", async () => {
    stubClaude("answer");
    const gh = new MemoryGitHub();
    const store = new FactoryStore(gh);
    let savedAtDelete: boolean | undefined;
    gh.before = async (method, path) => {
      if (method === "DELETE" && path.includes("factory/inbox/")) {
        savedAtDelete = Boolean((await store.readChat("chat_audit"))?.turns.some((t) => t.text === "Remember this"));
      }
    };
    await putInbox(gh, turnEnvelope("m1", "Remember this"));
    await runChiefOfStaff({ gh, repoDir: factoryRepo(), mode: "turn", chatId: "chat_audit", inboxId: "m1", actor: "owner" });
    expect(savedAtDelete).toBe(true);
    expect(gh.inbox()).toEqual([]);
  }, 20_000);

  it("keeps the message and tries again when saving it fails", async () => {
    stubClaude("answer");
    const gh = new MemoryGitHub();
    await putInbox(gh, turnEnvelope("m2", "Do not lose me"));
    let failing = true;
    let keptAfterFailure = false;
    gh.before = (method, path, body) => {
      if (failing && method === "POST" && path === "git/trees" && JSON.stringify(body).includes("chats/chat_audit")) {
        failing = false;
        keptAfterFailure = gh.inbox().length === 1;
        throw new GitHubError(path, "HTTP 500");
      }
    };
    await warm(gh, factoryRepo());
    const chat: ChatDoc | null = await new FactoryStore(gh).readChat("chat_audit");
    expect(keptAfterFailure).toBe(true);
    expect(chat?.turns.map((t) => t.text)).toEqual(["Do not lose me", "Here you go."]);
    expect(gh.inbox()).toEqual([]);
  }, 20_000);

  it("a typed /approve is acted on once and removed", async () => {
    const gh = new MemoryGitHub();
    const store = new FactoryStore(gh);
    const at = new Date().toISOString();
    await store.saveChat({
      schema: "chat/1", id: "chat_audit", title: "t", created_at: at, updated_at: at, spent_usd: 0,
      turns: [{ id: "t_1", role: "assistant", actor: "chief-of-staff", at, text: "Plan", proposed_spec: SPEC }],
    });
    await putInbox(gh, turnEnvelope("m3", "/approve"));
    await warm(gh, factoryRepo());
    expect((await store.readState()).open_items).toHaveLength(1);
    expect(gh.dispatches).toHaveLength(1);
    expect(gh.inbox()).toEqual([]);
  }, 20_000);
});

describe("fix 11: a coding tool failure is shown, never hidden", () => {
  const ask = async (): Promise<string> => {
    const gh = new MemoryGitHub();
    await runChiefOfStaff({ gh, repoDir: factoryRepo(), mode: "turn", chatId: "chat_audit", messageText: "Status?", actor: "owner" });
    return (await new FactoryStore(gh).readChat("chat_audit"))!.turns.at(-1)!.text;
  };

  it("shows the error when the tool ends cleanly but says nothing", async () => {
    stubClaude("silent");
    const text = await ask();
    expect(text).not.toContain("I checked the repository");
    expect(text).toContain("could not open the config file");
  }, 20_000);

  it("shows the error text without the secret in it", async () => {
    stubClaude("leak");
    const text = await ask();
    expect(text).toContain("exited with code 3");
    expect(text).not.toContain("z".repeat(30));
  }, 20_000);
});

/* ------------------------------------------------------------------------- B12 */

describe("fix 12: the sandbox file is checked at its real path", () => {
  const check = (content: string): boolean => {
    const repo = factoryRepo();
    const policy = loadPolicyConfig(repo);
    return validateDefinitionEdits({
      repoDir: repo,
      policy: { ...policy, paths: { ...policy.paths, definition: [".factory/definition/**", ".factory/sandbox/sandbox.json"], protected: [] } },
      secrets: [],
      edits: [{ path: ".factory/sandbox/sandbox.json", content }],
    }).ok;
  };
  it("rejects a broken sandbox file and accepts a good one", () => {
    expect(check('{"schema":"sandbox/2","setup":"oops"}')).toBe(false);
    expect(check("not json")).toBe(false);
    expect(check(readFileSync(join(factoryRepo(), ".factory", "sandbox", "sandbox.json"), "utf8"))).toBe(true);
  });
});
