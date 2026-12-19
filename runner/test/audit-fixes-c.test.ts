// Test fakes stand in for untyped JSON, workflow YAML and prototype methods.
/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-implied-eval */
/**
 * Behaviour tests for audit fixes 25-34. Real code runs; only the process and network
 * boundaries (docker, gh, the data store, the model) are faked, and only while a test
 * sets the matching hook.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";

 
const hooks = vi.hoisted(() => ({
  exec: null as null | ((file: string, args: readonly string[], opts: any) => unknown),
  store: null as null | Record<string, any>,
  harness: null as null | ((opts: any) => any),
  proxy: null as null | ((opts: any) => any),
  agent: null as null | ((opts: any) => any),
  presenter: null as null | ((opts: any) => any),
}));

vi.mock("node:child_process", async (orig) => {
  const real = await orig<typeof import("node:child_process")>();
  const execFileSync = (file: string, args?: any, opts?: any): any => {
    const faked = hooks.exec?.(file, args ?? [], opts);
    return faked === undefined ? real.execFileSync(file, args, opts) : faked;
  };
  return { ...real, default: { ...real, execFileSync }, execFileSync };
});
vi.mock("../src/state/store.js", async (orig) => {
  const real = await orig<typeof import("../src/state/store.js")>();
  class FactoryStore extends real.FactoryStore {
    constructor(gh: any) {
      super(gh);
      if (hooks.store) return hooks.store as any;
    }
  }
  return { ...real, FactoryStore };
});
vi.mock("../src/harness/index.js", async (orig) => {
  const real = await orig<typeof import("../src/harness/index.js")>();
  return { ...real, runHarnessSession: async (r: any, o: any) => (hooks.harness ? hooks.harness(o) : real.runHarnessSession(r, o)) };
});
vi.mock("../src/proxy/anthropic-proxy.js", async (orig) => {
  const real = await orig<typeof import("../src/proxy/anthropic-proxy.js")>();
  return { ...real, startAnthropicProxy: async (o: any) => (hooks.proxy ? hooks.proxy(o) : real.startAnthropicProxy(o)) };
});
vi.mock("../src/isolate/agent-runner.js", async (orig) => {
  const real = await orig<typeof import("../src/isolate/agent-runner.js")>();
  return { ...real, runAgentSession: async (o: any) => (hooks.agent ? hooks.agent(o) : real.runAgentSession(o)) };
});
vi.mock("../src/work/pr-presenter.js", async (orig) => {
  const real = await orig<typeof import("../src/work/pr-presenter.js")>();
  return { ...real, runPrPresenter: async (o: any) => (hooks.presenter ? hooks.presenter(o) : real.runPrPresenter(o)) };
});

const REPO_ROOT = resolve(__dirname, "..", "..");
const temps: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "bsf-audit-c-"));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const k of Object.keys(hooks) as (keyof typeof hooks)[]) hooks[k] = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

/** A checkout with just enough factory definition for the runner to load it. */
function factoryRepo(models?: Record<string, string>): string {
  const dir = temp();
  const assets = join(REPO_ROOT, "cli", "assets");
  for (const [from, to] of [["definition", "definition"], ["guardrails", "guardrails"]] as const) {
    mkdirSync(join(dir, ".factory", to), { recursive: true });
    for (const f of readdirSync(join(assets, from))) copyFileSync(join(assets, from, f), join(dir, ".factory", to, f));
  }
  if (models) {
    const file = join(dir, ".factory", "definition", "factory.yaml");
    const cfg = YAML.parse(readFileSync(file, "utf8"));
    cfg.models = { ...cfg.models, ...models };
    writeFileSync(file, YAML.stringify(cfg));
  }
  mkdirSync(join(dir, ".factory", "sandbox"), { recursive: true });
  writeFileSync(
    join(dir, ".factory", "sandbox", "sandbox.json"),
    JSON.stringify({ schema: "sandbox/2", runs_on: "ubuntu-latest", setup: [], services: [], daemons: [], checks: [], env: [], egress: [], cache_inputs: [], caches: [] }),
  );
  return dir;
}

/** Run the real CLI entry point in this process and return its exit code and output. */
async function runCli(args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const argv = process.argv;
  vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => ((out += s), true)) as any);
  vi.spyOn(process.stderr, "write").mockImplementation(((s: string) => ((err += s), true)) as any);
  let done!: (code: number) => void;
  const exited = new Promise<number>((r) => (done = r));
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => done(code ?? 0)) as any);
  process.argv = ["node", "bsf", ...args];
  try {
    vi.resetModules();
    await import("../src/cli.js");
    const code = await exited;
    return { code, out, err };
  } finally {
    process.argv = argv;
    vi.restoreAllMocks();
  }
}

/* -------------------------------------------------------------------------- */

describe("B25: secret patterns in a diff", () => {
  it.each([
    ["OpenAI", `sk-proj-${"a1B2".repeat(8)}`],
    ["Google", `AIza${"a".repeat(35)}`],
    ["Slack", `xoxb-${"1234567890".repeat(2)}`],
    ["AWS", `AKIA${"ABCD1234EFGH5678"}`],
  ])("flags a %s key with no known secret values", async (name, key) => {
    const { scanDiffForSecrets } = await import("../src/guardrails/engine.js");
    const hits = scanDiffForSecrets(`+const k = "${key}";`, []);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain(name);
    expect(hits[0]).not.toContain(key);
  });
});

describe("B26: every workflow job that runs the coding tool caches it and puts it on PATH", () => {
  const dir = join(REPO_ROOT, "templates", "workflows");
  const needsHarness = /\bbsf\s+(?:chat\b|harness\s+test|check-pr\s+clear\b|work\b(?![\s\\]+--mark-aborted))/;

  it("restores both install folders and exports them before the first use", () => {
    const covered: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".yml"))) {
      const wf = YAML.parse(readFileSync(join(dir, file), "utf8"));
      for (const [job, def] of Object.entries<any>(wf.jobs)) {
        const steps: any[] = def.steps ?? [];
        const use = steps.findIndex((s) => needsHarness.test(s.run ?? ""));
        if (use < 0) continue;
        const id = `${file}:${job}`;
        covered.push(id);
        const cache = steps.findIndex((s) => String(s.uses ?? "").startsWith("actions/cache@"));
        expect(cache, id).toBeGreaterThanOrEqual(0);
        expect(cache, id).toBeLessThan(use);
        expect(String(steps[cache].with.path).trim().split(/\s+/), id).toEqual(["~/.npm-global", "~/.local/bin"]);
        const before = steps.slice(cache + 1, use + 1).map((s) => String(s.run ?? "")).join("\n");
        for (const folder of [".npm-global/bin", ".local/bin"]) {
          expect(before, id).toContain(`echo "$HOME/${folder}" >> "$GITHUB_PATH"`);
        }
        expect(before, id).toContain("bsf harness ensure");
      }
    }
    expect(covered).toEqual(expect.arrayContaining([
      "factory-work.yml:work", "factory-check.yml:clear", "factory-check.yml:setup-proof",
      "factory-chat.yml:fast-event", "factory-chat.yml:warm-daemon",
    ]));
  });
});

describe("B27: an upgrade never overwrites the owner's configuration", () => {
  const userFiles = [
    ".factory/definition/factory.yaml",
    ".factory/definition/policy.yaml",
    ".factory/guardrails/guardrails.yaml",
    ".factory/sandbox/sandbox.json",
  ];

  it("keeps it with --force, and replaces what the factory ships only with --reset-config", () => {
    const repo = temp();
    execFileSync("git", ["init", "-q", repo], { stdio: "ignore", windowsHide: true });
    const install = (...extra: string[]): string =>
      execFileSync(process.execPath, [join(REPO_ROOT, "cli", "scripts", "install-factory.mjs"), "--into", repo, "--no-branch", ...extra], {
        encoding: "utf8", windowsHide: true,
      });
    install();
    mkdirSync(join(repo, ".factory", "sandbox"), { recursive: true });
    for (const f of userFiles) writeFileSync(join(repo, f), `# mine ${f}\n`);
    const read = (f: string): string => readFileSync(join(repo, f), "utf8");

    const forced = install("--force");
    for (const f of userFiles) expect(read(f), f).toBe(`# mine ${f}\n`);
    expect(forced).toContain("pass --reset-config to replace them");

    install("--reset-config");
    for (const f of userFiles.slice(0, 3)) expect(read(f), f).not.toContain("# mine");
    // The factory ships no sandbox recipe, so there is nothing it could replace it with.
    expect(read(userFiles[3]!)).toContain("# mine");
  }, 90_000);

  it("writes the packaged agent note into the agent files, and an upgrade replaces an older note", () => {
    const repo = temp();
    execFileSync("git", ["init", "-q", repo], { stdio: "ignore", windowsHide: true });
    const older = "<!-- software factory: begin. Older words after begin. -->\nold note\n<!-- software factory: end -->";
    writeFileSync(join(repo, "AGENTS.md"), `# Mine\n\nmy own line\n\n${older}\n`);
    writeFileSync(join(repo, "CLAUDE.md"), "# Claude notes\n");
    const install = (): void =>
      void execFileSync(process.execPath, [join(REPO_ROOT, "cli", "scripts", "install-factory.mjs"), "--into", repo, "--no-branch"], {
        stdio: "ignore", windowsHide: true,
      });
    const note = readFileSync(join(REPO_ROOT, "templates", "agent-block", "always-read-block.md"), "utf8").trim();
    install();
    install();
    for (const f of ["AGENTS.md", "CLAUDE.md"]) {
      const text = readFileSync(join(repo, f), "utf8");
      expect(text, f).toContain(note);
      expect(text.match(/software factory: begin/g)?.length, f).toBe(1);
    }
    const agents = readFileSync(join(repo, "AGENTS.md"), "utf8");
    expect(agents).toContain("my own line");
    expect(agents).not.toContain("old note");
  }, 90_000);
});

describe("B28: the chat prompt keeps only recent history", () => {
  async function promptFor(turns: readonly string[]): Promise<string> {
    const { runChiefOfStaff } = await import("../src/chat/chief-of-staff.js");
    const at = new Date().toISOString();
    let chat: any = {
      schema: "chat/1", id: "chat_hist", title: "t", issue: null, created_at: at, updated_at: at, spent_usd: 0,
      turns: turns.map((text, i) => ({ id: `t_${i}`, role: "user", actor: "owner", at, text })),
    };
    hooks.store = {
      readChat: async () => chat,
      saveChat: async (c: any) => void (chat = c),
      readState: async () => ({ metrics: {}, open_items: [], recent_runs: [] }),
      recordSpend: async () => ({}),
      uploadMediaFiles: async () => undefined,
      media: { read: async () => null },
    };
    let prompt = "";
    hooks.harness = (o) => {
      prompt = o.prompt;
      return { exitCode: 0, sessionId: null, finalText: "ok", stderr: "", timedOut: false, spentUsd: 0 };
    };
    const gh: any = { repo: "owner/repo", send: async () => ({ sha: "0".repeat(40) }), get: async () => [] };
    await runChiefOfStaff({ gh, repoDir: factoryRepo(), mode: "turn", chatId: "chat_hist", actor: "owner", messageText: "newest message", anthropicApiKey: "sk-ant-test-key-000000" });
    return prompt.slice(prompt.indexOf("## Conversation"));
  }

  it("keeps the last 24 turns and says how many were left out", async () => {
    const history = await promptFor(Array.from({ length: 100 }, (_, i) => `<turn-${i}>`));
    expect(history).toContain("newest message");
    expect(history).toContain("<turn-77>");
    expect(history).not.toContain("<turn-76>");
    expect(history).toContain("77 earlier turn(s) omitted");
  });

  it("stays within 64 KB when the recent turns are large", async () => {
    const history = await promptFor(Array.from({ length: 10 }, (_, i) => `<turn-${i}>${"x".repeat(20_000)}`));
    expect(Buffer.byteLength(history, "utf8")).toBeLessThan(66_000);
    expect(history).toContain("newest message");
    expect(history).toContain("<turn-9>");
    expect(history).not.toContain("<turn-6>");
    expect(history).toContain("7 earlier turn(s) omitted");
  });
});

describe("B29: a Docker service gets the values its recipe names", () => {
  const secret = "sandbox-secret-value-123";
  async function start(fail: boolean): Promise<{ args: readonly string[]; env: Record<string, string> }> {
    const { SandboxSupervisor } = await import("../src/sandbox/supervisor.js");
    const seen = { args: [] as readonly string[], env: {} as Record<string, string> };
    hooks.exec = (file, args, opts) => {
      if (file !== "docker") return undefined;
      if (args[0] === "run") {
        seen.args = args;
        seen.env = opts?.env ?? {};
        if (fail) throw new Error(`Command failed: docker ${args.join(" ")}`);
      }
      return "";
    };
    const sup = new SandboxSupervisor(
      temp(),
      {
        schema: "sandbox/2", runs_on: "ubuntu-latest", setup: [], daemons: [], checks: [], egress: [], cache_inputs: [], caches: [],
        env: [
          { name: "DB_PASSWORD", secret: "DB", why: "t" },
          { name: "DB_NAME", value: "testdb", why: "t" },
          { name: "UNLISTED", value: "not-for-the-service", why: "t" },
        ],
        services: [{ name: "db", image: "db:1", env: { PASSWORD: "${DB_PASSWORD}", NAME: "${DB_NAME}" }, ready: `"${process.execPath}" -e "0"` }],
      },
      { DB: secret },
    );
    try {
      await sup.startServices();
    } finally {
      await sup.stopAll();
    }
    return seen;
  }

  it("fills ${NAME} from the sandbox values and passes nothing else", async () => {
    const { args, env } = await start(false);
    expect(args).toContain("NAME=testdb");
    expect(args).toContain("PASSWORD");
    expect(env["PASSWORD"]).toBe(secret);
    expect(args.join(" ")).not.toContain("not-for-the-service");
  });

  it("never puts a secret on the command line, so a failed start cannot print it", async () => {
    await expect(start(true)).rejects.toThrow(/^(?![\s\S]*sandbox-secret-value)/);
  });
});

describe("B30: installing the local hook checks whether the repository is public", () => {
  async function install(isPrivate: string, extra: string[] = []): Promise<{ code: number; out: string; err: string }> {
    const home = temp();
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const repo = temp();
    execFileSync("git", ["init", "-q", repo], { stdio: "ignore", windowsHide: true });
    hooks.exec = (file) => (file === "gh" ? `${isPrivate}\n` : undefined);
    return runCli(["local-hook", "--install", "--repo", "owner/name", "--repo-path", repo, ...extra]);
  }

  it("refuses a public repository unless --allow-public is passed", async () => {
    const refused = await install("false");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Refusing");
    expect((await install("false", ["--allow-public"])).code).toBe(0);
    expect((await install("true")).code).toBe(0);
  }, 30_000);
});

describe("B31: model defaults use the short family names", () => {
  it("doctor does not call a current model name a placeholder", async () => {
    const res = await runCli(["doctor", "--repo-path", factoryRepo({ builder: "claude-opus-5-5" })]);
    expect(res.code).toBe(0);
    expect(res.err).not.toContain("placeholder");
  }, 30_000);

  it("preview-pr with no factory definition asks for sonnet", async () => {
    const repo = temp();
    const git = (...a: string[]): void => void execFileSync("git", ["-C", repo, ...a], { stdio: "ignore", windowsHide: true });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test-key-000000");
    vi.stubEnv("GITHUB_REPOSITORY", "owner/name");
    let model = "";
    hooks.presenter = (o) => ((model = o.model), null);
    const res = await runCli(["preview-pr", "--repo-path", repo]);
    expect(res.code).toBe(0);
    expect(model).toBe("sonnet");
  }, 30_000);
});

describe("B32: a one-shot subscription call redacts its own token", () => {
  it("gives the token to both the proxy and the agent as a forbidden secret", async () => {
    const { claudeCodeDriver } = await import("../src/harness/drivers/claude-code.js");
    const token = "sk-ant-oat01-test-token-000000";
    let proxySecrets: readonly string[] | undefined;
    let agentSecrets: readonly string[] | undefined;
    hooks.proxy = (o) => {
      proxySecrets = o.secrets;
      return {
        url: "http://127.0.0.1:1", token: "t", spentUsd: () => 0, deliveredSteers: () => [], trajectory: () => [],
        exportTrajectoryGz: () => Buffer.alloc(0), close: async () => undefined,
      };
    };
    hooks.agent = (o) => {
      agentSecrets = o.forbiddenSecrets;
      return { exitCode: 0, sessionId: null, finalText: " done ", stderr: "", timedOut: false };
    };
    const resolved: any = { driver: "claude-code", auth: "subscription", authSecret: token };
    await expect(claudeCodeDriver.runOneShot(resolved, { model: "sonnet", systemPrompt: "s", userPrompt: "hi" })).resolves.toBe("done");
    expect(proxySecrets).toContain(token);
    expect(agentSecrets).toContain(token);
  });
});

describe("B33: a killed job still closes its work item", () => {
  function fakeStore(status: string): { saved: any[]; turns: any[] } {
    const seen = { saved: [] as any[], turns: [] as any[] };
    hooks.store = {
      readWorkItem: async () => ({ id: "wi_1", title: "Add a thing", status, chat_id: "chat_1", updated_at: "" }),
      saveWorkAndRun: async (item: any) => void seen.saved.push(item),
      readChat: async () => ({ id: "chat_1", turns: [] }),
      saveChat: async (c: any) => void seen.turns.push(...c.turns),
    };
    return seen;
  }
  const gh: any = { repo: "owner/name", get: async () => [], send: async () => ({}) };

  it.each(["queued", "running"])("moves a %s item to escalated and tells the chat", async (status) => {
    const { markWorkItemAborted } = await import("../src/work/work-loop.js");
    const seen = fakeStore(status);
    await expect(markWorkItemAborted({ gh, workItemId: "wi_1", reason: "The job timed out" })).resolves.toBe(true);
    expect(seen.saved).toMatchObject([{ id: "wi_1", status: "escalated", blocked_reason: "The job timed out" }]);
    expect(seen.turns[0].text).toContain("The job timed out");
  });

  it.each(["pr_open", "escalated", "blocked"])("leaves a finished %s item alone", async (status) => {
    const { markWorkItemAborted } = await import("../src/work/work-loop.js");
    const seen = fakeStore(status);
    await expect(markWorkItemAborted({ gh, workItemId: "wi_1", reason: "x" })).resolves.toBe(false);
    expect(seen.saved).toEqual([]);
    expect(seen.turns).toEqual([]);
  });

  it("the workflow runs that step only when the job failed or was cancelled", () => {
    const wf = YAML.parse(readFileSync(join(REPO_ROOT, "templates", "workflows", "factory-work.yml"), "utf8"));
    const steps: any[] = wf.jobs.work.steps;
    const at = steps.findIndex((s) => /bsf work[\s\\]+--mark-aborted/.test(s.run ?? ""));
    expect(at).toBeGreaterThan(steps.findIndex((s) => /bsf work[\s\\]+--work-item/.test(s.run ?? "")));
    expect(steps[at].run).toContain('--work-item "${{ inputs.work_item }}"');
    const runs = (failed: boolean, cancelled: boolean): boolean =>
      new Function("failure", "cancelled", `return Boolean(${steps[at].if});`)(() => failed, () => cancelled) as boolean;
    expect([runs(false, false), runs(true, false), runs(false, true)]).toEqual([false, true, true]);
  });
});

describe("B34: the live check title matches how the run is paid for", () => {
  async function title(billingMode: "subscription" | "api"): Promise<string> {
    const { LivePublisher } = await import("../src/live/live-publisher.js");
    let output: any;
    const gh: any = {
      repo: "owner/name",
      send: async (_m: string, path: string, body: any) => {
        if (path.endsWith("/check-runs/7")) output = body.output;
        return { sha: "0".repeat(40) };
      },
    };
    const live = new LivePublisher({ gh, id: "run_1", kind: "work", budgetUsd: 10, checkRunId: 7, billingMode });
    live.pushLine({ at: new Date().toISOString(), kind: "stage", text: "Building" }, 1.5);
    await live.flush();
    await live.close();
    if (billingMode === "subscription") expect(output.summary).not.toContain("$10.00");
    return output.title;
  }

  it("shows an included estimate for a subscription and spend against budget for an API key", async () => {
    expect(await title("subscription")).toContain("(Included (~$1.50 est.))");
    expect(await title("api")).toContain("($1.50 / $10.00)");
  });
});
