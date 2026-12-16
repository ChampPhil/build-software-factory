import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatDoc, SandboxRecipe, WorkItemDoc } from "@bsf/shared";
import { BootError } from "../src/sandbox/boot.js";
import { SandboxSupervisor } from "../src/sandbox/supervisor.js";
import { compareRecipes } from "../src/sandbox/recipe-diff.js";
import { runSandboxRepair, type RepairInput, type RepairMachine } from "../src/sandbox/repair.js";
import { decodeFailureMarker, encodeFailureMarker, startSandboxRepair } from "../src/sandbox/repair-run.js";
import { sandboxFilesTouched } from "../src/commands/schedule.js";
import type { HarnessRunOptions, HarnessRunOutput } from "../src/harness/types.js";

const recipe = (over: Partial<SandboxRecipe> = {}): SandboxRecipe => ({
  schema: "sandbox/2", runs_on: "ubuntu-latest", setup: ["install deps"],
  services: [{ name: "db", image: "db:1", ready: "check-db", timeout_sec: 60 }],
  daemons: [{ name: "app", start: "run-app", ready: "check-app", timeout_sec: 90 }],
  checks: [{ name: "unit", command: "run-tests" }],
  env: [{ name: "TOKEN", secret: "TOKEN", why: "test login" }],
  egress: ["example.org"], cache_inputs: ["lock.file"], caches: [], ...over,
});

const NODE = `"${process.execPath}"`;

describe("boot steps carry which step failed and the real redacted output", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bsf-boot-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("names the seed step and hides secret values", async () => {
    const sup = new SandboxSupervisor(dir, recipe({
      setup: [], services: [], daemons: [], seed: `${NODE} -e "console.error('login failed for ' + process.env.TOKEN); process.exit(2)"`,
    }), { TOKEN: "super-secret-value-123" });
    const err = await sup.startDaemons(dir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BootError);
    expect((err as BootError).stage).toBe("seed");
    expect((err as BootError).detail).toContain("login failed for [redacted]");
    expect((err as BootError).detail).not.toContain("super-secret-value-123");
  });

  it("tells an app that stopped on its own from one that never answered", async () => {
    const exits = new SandboxSupervisor(dir, recipe({
      setup: [], services: [], env: [],
      daemons: [{ name: "app", start: `${NODE} -e "console.log('boom');process.exit(3)"`, ready: `${NODE} -e "process.exit(1)"`, timeout_sec: 10 }],
    }));
    const err = await exits.startDaemons(dir).catch((e: unknown) => e);
    await exits.stopAll();
    expect((err as BootError).stage).toBe("app_start");
    expect((err as BootError).subject).toBe("app");
    expect((err as BootError).detail).toContain("boom");
  }, 30_000);
});

describe("comparing a repaired recipe with the old one", () => {
  it("lets a plain fix through", () => {
    const c = compareRecipes(recipe(), recipe({ setup: ["install deps --fixed"], daemons: [{ name: "app", start: "run-app --port 4000", ready: "check-app", timeout_sec: 120 }] }));
    expect(c.needsPerson).toBe(false);
  });
  it("flags removed services, daemons, checks and seed", () => {
    const c = compareRecipes(recipe({ seed: "seed" }), recipe({ services: [], daemons: [], checks: [] }));
    expect(c.removed.join(" ")).toMatch(/db/);
    expect(c.removed.join(" ")).toMatch(/app/);
    expect(c.removed.join(" ")).toMatch(/unit/);
    expect(c.removed.join(" ")).toMatch(/starting data/);
    expect(c.needsPerson).toBe(true);
  });
  it("flags changed readiness tests and shorter waits", () => {
    const c = compareRecipes(recipe(), recipe({
      services: [{ name: "db", image: "db:1", ready: "true", timeout_sec: 20 }],
      daemons: [{ name: "app", start: "run-app", ready: "check-app" }],
    }));
    expect(c.weakened.length).toBe(2); // the db probe and the db wait; the app default wait equals the old 90s
  });
  it("flags a setup step taken out and a changed check", () => {
    const c = compareRecipes(recipe(), recipe({ setup: [], checks: [{ name: "unit", command: "true" }] }));
    expect(c.removed.join(" ")).toMatch(/setup step/);
    expect(c.weakened.join(" ")).toMatch(/unit/);
  });
  it("flags new hosts, new secrets, new value references, new download places and a new machine", () => {
    const c = compareRecipes(recipe(), recipe({
      egress: ["example.org", "evil.test"],
      env: [{ name: "TOKEN", secret: "TOKEN", why: "x" }, { name: "KEY", secret: "OTHER", why: "x" }],
      services: [{ name: "db", image: "registry.evil.test/db:1", ready: "check-db", timeout_sec: 60, env: { A: "${OTHER}" } }],
      runs_on: "big-machine",
    }));
    const all = c.widened.join(" | ");
    expect(all).toMatch(/evil\.test/);
    expect(all).toMatch(/OTHER/);
    expect(all).toMatch(/registry\.evil\.test/);
    expect(all).toMatch(/kind of computer/);
  });
});

/* ---------------------------------------------------------------- the repair */

class FakeStore {
  items = new Map<string, WorkItemDoc>();
  chats = new Map<string, ChatDoc>();
  open: WorkItemDoc[] = [];
  async readState() { return { open_items: this.open } as never; }
  async readWorkItem(id: string) { return this.items.get(id) ?? null; }
  async saveWorkAndRun(item: WorkItemDoc) { this.items.set(item.id, item); this.open = [item, ...this.open.filter((i) => i.id !== item.id)]; }
  async readChat(id: string) { return this.chats.get(id) ?? null; }
  async saveChat(chat: ChatDoc) { this.chats.set(chat.id, chat); }
}

function makeItem(over: Partial<WorkItemDoc> = {}): WorkItemDoc {
  const now = new Date().toISOString();
  return {
    schema: "work-item/2", id: "wi_ORIGINAL", pipeline: "product_work", status: "running", title: "Add a thing", chat_id: "chat1",
    issue: null, pr: null, branch: null, spec_markdown: "do it", spec_version: 1, agreed_at: now, attempts: 0, spent_usd: 0,
    blocked_reason: null, waiting: null, created_at: now, updated_at: now, ...over,
  };
}

describe("the repair run", () => {
  let root: string;
  let work: string;
  let baseSha: string;
  let store: FakeStore;
  let sent: { method: string; path: string; body: Record<string, unknown> }[];
  let merges: boolean;

  const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const gh = {
    repo: "o/r",
    accessToken: async () => undefined,
    send: async (method: string, path: string, body?: unknown) => {
      sent.push({ method, path, body: (body ?? {}) as Record<string, unknown> });
      if (method === "PUT" && !merges) throw new Error("not allowed");
      return { number: 7 } as never;
    },
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "bsf-repair-"));
    const origin = join(root, "origin.git");
    mkdirSync(origin);
    git(origin, "init", "--bare", "-b", "main");
    work = join(root, "work");
    git(root, "clone", origin, "work");
    git(work, "checkout", "-b", "main");
    mkdirSync(join(work, ".factory", "sandbox"), { recursive: true });
    writeFileSync(join(work, ".factory", "sandbox", "sandbox.json"), JSON.stringify(recipe(), null, 2));
    writeFileSync(join(work, "README.md"), "hi");
    git(work, "add", "-A");
    git(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init");
    git(work, "push", "origin", "main");
    baseSha = git(work, "rev-parse", "HEAD");
    store = new FakeStore();
    store.items.set("wi_ORIGINAL", makeItem());
    store.chats.set("chat1", { schema: "chat/1", id: "chat1", title: "t", created_at: "", updated_at: "", spent_usd: 0, turns: [] });
    sent = [];
    merges = true;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  type AgentStep = (o: HarnessRunOptions) => { readonly report?: string; readonly owner?: string } | void;
  const agent = (steps: AgentStep[], seen: HarnessRunOptions[] = []) => async (o: HarnessRunOptions): Promise<HarnessRunOutput> => {
    seen.push(o);
    const step = steps[Math.min(seen.length - 1, steps.length - 1)]!;
    const r = step(o) ?? {};
    writeFileSync(join(o.outDir, "result.json"), JSON.stringify({ complete: true, report: r.report ?? "fixed it", owner_setup_needed: r.owner ?? null }));
    return { exitCode: 0, sessionId: "sess1", finalText: "", stderr: "", timedOut: false, spentUsd: 0.1, deliveredSteers: [], trajectory: [], trajectoryGz: Buffer.alloc(0) };
  };
  const writeRecipe = (r: SandboxRecipe) => writeFileSync(join(work, ".factory", "sandbox", "sandbox.json"), JSON.stringify(r, null, 2));
  const machine = (outcomes: (BootError | null)[]): ((dir: string) => RepairMachine) => {
    let n = 0;
    return () => ({ boot: async () => { const o = outcomes[Math.min(n++, outcomes.length - 1)]; if (o) throw o; }, stop: async () => undefined });
  };
  const input = (over: Partial<RepairInput>): RepairInput => ({
    gh, store: store, repoDir: work, baseBranch: "main", baseSha,
    failure: { stage: "setup", detail: "npm: not found" }, original: { itemId: "wi_ORIGINAL", mode: "standard" },
    config: { limits: { max_attempts: 3, step_time_budget_sec: 3600 }, budget: { per_item_usd: 20 }, models: { builder: "m" } } as never,
    policy: { paths: { definition: [".factory/definition/**"], guardrails: [".factory/guardrails/**"], protected: [".github/**", ".factory/definition/**"] } }, sandboxSecrets: {}, forbiddenSecrets: [], allowanceUsd: 20, metered: true,
    scratchRoot: join(root, "scratch"), runAgent: agent([() => writeRecipe(recipe({ setup: ["install deps --fixed"] }))]),
    makeMachine: machine([null]), ...over,
  });
  const chatText = (): string => store.chats.get("chat1")!.turns.map((t) => t.text).join("\n");

  it("fixes, merges by itself, and starts the original work again in the same chat", async () => {
    const out = await runSandboxRepair(input({}));
    expect(out.kind).toBe("fixed");
    expect(sent.some((s) => s.method === "PUT" && s.path.endsWith("/pulls/7/merge"))).toBe(true);
    const dispatch = sent.find((s) => s.path.endsWith("/workflows/factory-work.yml/dispatches"))!;
    expect(dispatch.body["inputs"]).toMatchObject({ work_item: "wi_ORIGINAL", mode: "standard" });
    expect(store.items.get("wi_ORIGINAL")!.status).toBe("queued");
    expect(chatText()).toContain("I fixed the sandbox and merged the change (PR #7). Now restarting your request.");
    const pr = sent.find((s) => s.method === "POST" && s.path.endsWith("/pulls"))!;
    expect(String(pr.body["body"])).toContain("What broke");
    expect(git(work, "log", "-1", "--format=%s")).toContain("fix the sandbox");
  });

  it("refuses a try that makes a test easier to pass, feeds the reason back, and merges the next honest try", async () => {
    const seen: HarnessRunOptions[] = [];
    const out = await runSandboxRepair(input({
      runAgent: agent([
        () => writeRecipe(recipe({ daemons: [{ name: "app", start: "run-app", ready: "true", timeout_sec: 90 }] })),
        () => writeRecipe(recipe({ setup: ["install deps --fixed"] })),
      ], seen),
    }));
    expect(out.kind).toBe("fixed");
    expect(seen).toHaveLength(2);
    expect(seen[1]!.prompt).toContain("made easier to pass");
    expect(sent.filter((s) => s.method === "PUT")).toHaveLength(1);
    expect(store.items.get("wi_ORIGINAL")!.status).toBe("queued");
  });

  it("never asks a person: three refused tries end with one plain message and no pull request", async () => {
    const out = await runSandboxRepair(input({ runAgent: agent([() => writeRecipe(recipe({ services: [] }))]) }));
    expect(out.kind).toBe("gave_up");
    expect(sent.some((s) => s.path.endsWith("/pulls"))).toBe(false);
    expect(chatText()).toMatch(/I tried 3 fixes.*One thing to do/);
  });

  it("lets the agent fix the app's own files, not only the recipe", async () => {
    const out = await runSandboxRepair(input({
      runAgent: agent([() => { writeFileSync(join(work, "package.json"), "{}"); }]),
    }));
    expect(out.kind).toBe("fixed");
    expect(git(work, "show", "--stat", "HEAD")).toContain("package.json");
  });

  it("throws away a try that touches the files that guard the factory, then resumes the same session", async () => {
    const seen: HarnessRunOptions[] = [];
    const out = await runSandboxRepair(input({
      runAgent: agent([
        () => { mkdirSync(join(work, ".github"), { recursive: true }); writeFileSync(join(work, ".github", "x.yml"), "changed"); },
        () => writeRecipe(recipe({ setup: ["install deps --fixed"] })),
      ], seen),
    }));
    expect(out.kind).toBe("fixed");
    expect(seen).toHaveLength(2);
    expect(seen[1]!.resumeSessionId).toBe("sess1");
    expect(seen[1]!.prompt).toContain("may never be changed");
    expect(git(work, "show", "--name-only", "--format=", "HEAD")).not.toContain(".github");
  });

  it("feeds the new failed step back, and gives up after three tries with one plain message", async () => {
    const seen: HarnessRunOptions[] = [];
    const out = await runSandboxRepair(input({
      runAgent: agent([(o) => writeRecipe(recipe({ setup: [`try ${o.prompt.length}`] }))], seen),
      makeMachine: machine([new BootError("app_ready", "port 9 refused", "app")]),
    }));
    expect(out.kind).toBe("gave_up");
    expect(seen).toHaveLength(3);
    expect(seen[1]!.prompt).toContain("port 9 refused");
    expect(sent.some((s) => s.method === "POST" && s.path.endsWith("/pulls"))).toBe(false);
    const item = store.items.get("wi_ORIGINAL")!;
    expect(item.status).toBe("escalated");
    expect(chatText()).toMatch(/could not get the sandbox to start: the app never answered \(app\)\..*port 9 refused.*I tried 3 fixes.*One thing to do/);
    expect(item.repair).toEqual({ state: "gave_up", attempt: 3, of: 3 });
  });

  it("stops at once and asks one question when the agent says only the owner can fix it", async () => {
    const seen: HarnessRunOptions[] = [];
    const out = await runSandboxRepair(input({ runAgent: agent([() => ({ owner: "Save a test value for DB_PASSWORD." })], seen) }));
    expect(out.kind).toBe("gave_up");
    expect(seen).toHaveLength(1);
    expect(store.items.get("wi_ORIGINAL")!.status).toBe("blocked");
    expect(chatText()).toContain("Save a test value for DB_PASSWORD");
  });

  it("says each step in one plain sentence, naming the files, the change and the try", async () => {
    const said: string[] = [];
    await runSandboxRepair(input({ onStage: (t) => said.push(t), runAgent: agent([() => { writeRecipe(recipe({ setup: ["install deps --fixed"] })); return { report: "The install command was wrong. More detail here." }; }]) }));
    expect(said).toEqual([
      "Reading why the sandbox failed, try 1 of 3",
      "Changed .factory/sandbox/sandbox.json: The install command was wrong.",
      "Starting the sandbox again to check the fix, try 1 of 3",
      "Fixed. Merging the change",
      "Fixed: merged the change (PR #7)",
      "Restarting your request",
    ]);
    expect(store.items.get("wi_ORIGINAL")).toMatchObject({ status: "queued", repair: { state: "fixed", attempt: 1, of: 3 } });
    const pr = sent.find((s) => s.method === "POST" && s.path.endsWith("/pulls"))!;
    expect(pr.body["title"]).toBe("Fix the sandbox: a setup step failed");
    expect(String(pr.body["body"])).toContain("How it was checked");
  });

  it("keeps secrets out of the steps, and turns the request red only when GitHub refuses the merge", async () => {
    const secret = "sk_test_abcdefghijklmnop1234";
    const said: string[] = [];
    merges = false;
    const out = await runSandboxRepair(input({
      onStage: (t) => said.push(t), forbiddenSecrets: [secret],
      runAgent: agent([() => { writeRecipe(recipe({ setup: ["ok"] })); return { report: `Used ${secret} to check.` }; }]),
    }));
    expect(out.kind).toBe("gave_up");
    expect(said.join("\n") + chatText()).not.toContain(secret);
    expect(store.items.get("wi_ORIGINAL")).toMatchObject({ status: "escalated", repair: { state: "gave_up" } });
    expect(chatText()).toContain("merge PR #7");
  });

  it("never writes a secret into the change", async () => {
    const out = await runSandboxRepair(input({
      forbiddenSecrets: ["sk_test_abcdefghijklmnop1234"],
      runAgent: agent([() => writeRecipe(recipe({ setup: ["echo sk_test_abcdefghijklmnop1234"] })), () => writeRecipe(recipe({ setup: ["ok"] }))]),
    }));
    expect(out.kind).toBe("fixed");
    expect(git(work, "show", "HEAD")).not.toContain("sk_test_abcdefghijklmnop1234");
  });
});

describe("starting a repair from a work run or the daily check", () => {
  it("round-trips the failure through the work item text", () => {
    const text = `intro\n${encodeFailureMarker({ stage: "service_download", subject: "db", detail: "denied", original: { itemId: "wi_X", mode: "tournament" } })}`;
    expect(decodeFailureMarker(text)).toEqual({ stage: "service_download", subject: "db", detail: "denied", original: { itemId: "wi_X", mode: "tournament" } });
  });

  it("creates one repair item, parks the original, and starts the repair workflow; a second failure waits", async () => {
    const store = new FakeStore();
    store.items.set("wi_ORIGINAL", makeItem());
    store.chats.set("chat1", { schema: "chat/1", id: "chat1", title: "t", created_at: "", updated_at: "", spent_usd: 0, turns: [] });
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const gh = { repo: "o/r", send: async (_m: string, path: string, body?: unknown) => { sent.push({ path, body: body as Record<string, unknown> }); return {} as never; } };
    const failure = { stage: "setup" as const, detail: "boom" };
    const first = await startSandboxRepair({ gh: gh as never, store: store, defaultBranch: "main", failure, original: { itemId: "wi_ORIGINAL", mode: "standard" } });
    expect(first.started).toBe(true);
    expect(sent[0]!.body["inputs"]).toMatchObject({ mode: "sandbox-repair" });
    const waiting = "Your app's sandbox didn't start: a setup step failed. The factory is fixing the sandbox now, try 1 of 3.";
    expect(store.items.get("wi_ORIGINAL")).toMatchObject({ status: "queued", waiting, repair: { state: "fixing", attempt: 1, of: 3 } });
    expect(store.chats.get("chat1")!.turns.map((t) => t.text)).toEqual([waiting]);
    const second = await startSandboxRepair({ gh: gh as never, store: store, defaultBranch: "main", failure, original: { itemId: "wi_ORIGINAL", mode: "standard" } });
    expect(second.started).toBe(false);
    expect(sent).toHaveLength(1);
    expect(store.items.get("wi_ORIGINAL")!.status).toBe("blocked");
  });
});

describe("noticing a push that changes the test machine", () => {
  it("is true for the recipe or a cache input and false for other files", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-touch-"));
    const g = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
    g("init", "-b", "main");
    mkdirSync(join(root, ".factory", "sandbox"), { recursive: true });
    writeFileSync(join(root, ".factory", "sandbox", "sandbox.json"), JSON.stringify(recipe()));
    writeFileSync(join(root, "a.txt"), "1");
    g("add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "1");
    const first = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    writeFileSync(join(root, "a.txt"), "2");
    g("add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "2");
    expect(sandboxFilesTouched(root, first)).toBe("false");
    const second = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    writeFileSync(join(root, "lock.file"), "x");
    g("add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "3");
    expect(sandboxFilesTouched(root, second)).toBe("true");
    expect(sandboxFilesTouched(root, undefined)).toBe("true");
    rmSync(root, { recursive: true, force: true });
  });
});
