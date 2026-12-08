/**
 * setup-every-step.test.ts — one pass of every setup step, on a real tiny app.
 *
 * Purpose:
 *     Setup is a chain: ready, start, plan, finish (journeys, then rules,
 *     then the recipe), boot, and the pull request. A green run of this
 *     file is that chain, both the refusals and the save, exercised on the
 *     synthetic status page in `tests/live/setup/fixture`. The writer is
 *     not a model. Its rounds are files a careful writer would have
 *     produced for that page, including rounds that are wrong on purpose.
 *     The boot in the end-to-end test is the real trial: it builds the
 *     page, starts it, and requests `/`. The other boots are written trial
 *     logs, because those cases are decisions (a setting the app asked
 *     for, a recipe that did not change) and the server cannot produce
 *     them. A written log is never used to claim the page rendered.
 *
 * Key terms:
 *     - Setup step: ready, start, plan, finish, boot, pr, or status.
 *       Each one is a function the workflow runs.
 *     - Round: the folder of files one writer step left behind.
 *     - Focus: which job that writer had (journeys, standards, recipe,
 *       one-journey, amendment).
 *     - Synthetic status page: a one-route app. It reads
 *       NEXT_PUBLIC_SOME_KEY and PORT, serves `<h1>Status</h1>`, and its
 *       own test reads the source. The recipe has to name that public
 *       key, run `npm test` (not a thinner slice), and point the journey
 *       at a probe the boot will actually request.
 *     - Hold: a step that is waiting on a person. It is not a failure and
 *       it starts nothing.
 *     - Stop: the same failure twice, or three failures in a row, on one
 *       step. Setup opens "Setup stopped" and starts nothing.
 *
 * Exports:
 *     None. Vitest loads the file.
 */

import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { TrialReport } from "../src/commands/sandbox.js";
import { trialSandbox } from "../src/commands/sandbox.js";
import { SETUP_RECORD_PATH, readRecord } from "../src/commands/setup-record.js";
import { checkRound, submitRound } from "../src/commands/setup-round.js";
import { bootStep, finishStep, planStep, readyStep, startStep, statusStep } from "../src/commands/setup-steps.js";
import { prStep } from "../src/commands/setup-pr.js";
import { Git, type RunResult, type SetupWorld } from "../src/commands/setup-world.js";

/** The journey the status page exists to prove. */
const JOURNEY_NAME = "See the status page";

/** The recipe dependency whose probe requests `/`. */
const CHECK_NAME = "Status page";

/**
 * The repository root, where the synthetic app lives.
 *
 * Returns the directory that contains `templates` and `runner`.
 */
function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "templates")) && existsSync(join(dir, "runner"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("repo root not found");
}

/**
 * Run git with a fixed author.
 *
 * cwd: the repository.
 * args: the git arguments, without the author flags.
 */
function git(cwd: string, args: readonly string[]): void {
  const done = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@test", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" });
  if ((done.status ?? 1) !== 0) throw new Error(`git ${args.join(" ")} failed:\n${done.stdout ?? ""}${done.stderr ?? ""}`);
}

/**
 * Copy the synthetic status page into a checkout and commit it.
 *
 * work: the checkout. Gitignored decoys are left out, so the settings
 * scan sees the page and not a dumped tree.
 */
function copyApp(work: string): void {
  const from = join(repoRoot(), "tests", "live", "setup", "fixture");
  cpSync(from, work, {
    recursive: true,
    filter: (source) => {
      const rel = relative(from, source);
      if (rel === "") return true;
      return !rel.startsWith("artifacts") && !rel.startsWith("decoy") && rel !== "shot.png";
    },
  });
}

/**
 * A bare remote and a checkout of the synthetic app.
 *
 * Returns the checkout, the remote, and the git client the steps use.
 */
function appRepo(): { work: string; git: Git } {
  const root = mkdtempSync(join(tmpdir(), "bsf-every-"));
  const work = join(root, "work");
  const remote = join(root, "remote.git");
  mkdirSync(work);
  git(root, ["init", "--bare", remote]);
  git(work, ["init"]);
  copyApp(work);
  git(work, ["add", "-A"]);
  git(work, ["commit", "-m", "synthetic status page"]);
  git(work, ["branch", "-M", "main"]);
  git(work, ["remote", "add", "origin", remote]);
  git(work, ["push", "origin", "HEAD:main"]);
  return { work, git: new Git(work, remote) };
}

/**
 * A checkout with no app, for a step that only needs a record.
 *
 * Returns the checkout and the git client.
 */
function emptyRepo(): { work: string; git: Git } {
  const root = mkdtempSync(join(tmpdir(), "bsf-every-"));
  const work = join(root, "work");
  const remote = join(root, "remote.git");
  mkdirSync(work);
  git(root, ["init", "--bare", remote]);
  git(work, ["init"]);
  writeFileSync(join(work, "README.md"), "app\n");
  git(work, ["add", "README.md"]);
  git(work, ["commit", "-m", "init"]);
  git(work, ["branch", "-M", "main"]);
  git(work, ["remote", "add", "origin", remote]);
  git(work, ["push", "origin", "HEAD:main"]);
  return { work, git: new Git(work, remote) };
}

/** One saved journey, before the recipe has named its check. */
function journey(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: JOURNEY_NAME,
    how_a_person_gets_there: "open /",
    what_proves_it: "the heading Status",
    signed_in: false,
    ...over,
  };
}

/**
 * A recipe for the status page.
 *
 * port: the port the server listens on. A canned boot never binds it.
 * over: fields that replace the ready recipe, such as a pasted password.
 * Returns a manifest object. `npm test` is the whole suite the repo
 * declares. The public key is a value, not a secret.
 */
function manifest(port: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "sandbox/1",
    tier: "renders",
    tier_reason: null,
    commands: { install: "true", build: "node build.mjs", run: "node dist/server.mjs", test: "npm test" },
    app_url: `http://127.0.0.1:${port}/`,
    env: [
      { name: "NEXT_PUBLIC_SOME_KEY", kind: "self", value: "dev-placeholder-not-production", why: "the placeholder the status page shows" },
      { name: "PORT", kind: "self", value: String(port), why: "the port this copy listens on" },
    ],
    services: [],
    egress: [],
    stubs: [],
    dropped: [],
    capabilities: { exercised: ["status"], not_exercised: [] },
    episode: [{ attempt: 1, tried: "open /", observed: "the heading Status", changed: null }],
    frozen_at: "2026-11-28T00:00:00Z",
    dependencies: [{
      name: CHECK_NAME,
      kind: "other",
      stand_in: "stub",
      probe: { path: "/", signed_in: false, expect_text: "Status" },
      why: "the heading shows the journey was opened",
    }],
    ...over,
  };
}

/**
 * The recipe's journey file: one test per saved journey.
 *
 * check: the dependency name, or a wrong one when the round should be refused.
 * Returns the JSON object.
 */
function recipeJourneys(check = CHECK_NAME): Record<string, unknown> {
  return {
    schema: "recipe-journeys/1",
    tests: { [JOURNEY_NAME]: { how_the_sandbox_tests_it: "open / and read the heading Status", check } },
  };
}

/**
 * A trial log the boot step can judge without starting a server.
 *
 * kind: `miss` never reached a page, `screen` reached one but asked for a
 * setting, `ok` clicked the journey.
 * Returns the log.
 */
function cannedTrial(kind: "miss" | "screen" | "ok"): TrialReport {
  const probe = { dependency: CHECK_NAME, path: "/", signed_in: false, ok: kind === "ok", detail: kind === "ok" ? "200 with Status" : "missing" };
  return {
    schema: "sandbox-trial/1",
    claimed: "renders",
    reached: kind === "miss" ? "static" : "renders",
    steps: [],
    app_url: kind === "miss" ? null : "http://127.0.0.1:9/",
    app_status: kind === "miss" ? null : 200,
    screenshot: kind === "miss" ? null : "shot",
    summary: kind === "miss" ? "the app did not start" : "reached renders, as claimed",
    probes: kind === "miss" ? [] : [probe],
    ...(kind === "screen" ? { return_to_screen: ["NEXT_PUBLIC_SOME_KEY"] } : {}),
  };
}

/**
 * The flag value after `--name`.
 *
 * args: the runner command.
 * name: the flag, without the dashes.
 * Returns the next argument, or undefined.
 */
function flag(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

/** What one test can see the steps do. */
interface Harness {
  /** The outside world the steps run against. */
  world: SetupWorld;
  /** Workflows started, in order. */
  dispatches: string[];
  /** Issue titles opened. */
  issues: string[];
  /** The record store. */
  store: Map<string, unknown>;
  /** Step outputs, last write wins. */
  outputs: Record<string, string>;
  /** Lines the step printed. */
  said: string[];
  /** Job summaries the step wrote. */
  summaries: string[];
  /** Canned boots still to hand out. Ignored when `live` is set. */
  trials: TrialReport[];
  /** When true, `sandbox trial` builds and starts the synthetic app. */
  live: boolean;
  /** When true, `env scan` says a setting has no answer. */
  hold: boolean;
  /** When non-zero, `doctor` says the install is incomplete. */
  doctorCode: number;
  /** What the sign-in stand-in script held when a canned boot began, or null if it was not there. */
  signInScriptAtBoot: string | null;
}

/**
 * The outside world for one checkout.
 *
 * work: the checkout.
 * gitClient: git against that checkout's remote.
 * Returns the harness. `live`, `hold`, `doctorCode`, and `trials` are
 * fields the test changes between steps.
 */
function harness(work: string, gitClient: Git): Harness {
  const store = new Map<string, unknown>();
  const dispatches: string[] = [];
  const issues: string[] = [];
  const outputs: Record<string, string> = {};
  const said: string[] = [];
  const summaries: string[] = [];
  const box: Harness = {
    world: undefined as unknown as SetupWorld,
    dispatches,
    issues,
    store,
    outputs,
    said,
    summaries,
    trials: [],
    live: false,
    hold: false,
    doctorCode: 0,
    signInScriptAtBoot: null,
  };
  let t = 0;
  const world: SetupWorld = {
    root: work,
    temp: join(work, ".tmp"),
    defaultBranch: "main",
    runUrl: "https://example/runs/1",
    git: gitClient,
    now: () => new Date(Date.UTC(2026, 10, 28, 0, 0, t++)).toISOString(),
    readJson: async <T>(path: string) => (store.has(path) ? (store.get(path) as T) : null),
    updateJson: async (path, step) => {
      const current = store.has(path) ? store.get(path) : null;
      const { next, result } = step(current as never);
      store.set(path, next);
      return result;
    },
    dispatch: async (workflow) => {
      dispatches.push(workflow);
    },
    openIssueOnce: async (title) => {
      if (!issues.includes(title)) issues.push(title);
    },
    bsf: async (args) => bsf(box, work, args),
    findSetupPull: async () => null,
    createPull: async () => 7,
    updatePull: async () => undefined,
    commentOnPull: async () => undefined,
    say: (line) => {
      said.push(line);
    },
    output: (name, value) => {
      outputs[name] = value;
    },
    summary: (markdown) => {
      summaries.push(markdown);
    },
  };
  mkdirSync(world.temp, { recursive: true });
  box.world = world;
  return box;
}

/**
 * The other runner commands a setup step calls.
 *
 * box: the harness, for the canned boot queue and the hold switch.
 * work: the checkout, which a live trial builds in.
 * args: the command.
 * Returns what the command printed. A live trial is the real boot.
 */
async function bsf(box: Harness, work: string, args: readonly string[]): Promise<RunResult> {
  const cmd = args.join(" ");
  if (cmd.startsWith("env scan")) return box.hold ? { code: 1, out: "1 setting is waiting\n" } : { code: 0, out: "every setting has a decision\n" };
  if (cmd.startsWith("env skipped")) return { code: 0, out: `${JSON.stringify({ skipped_sign_in: [] })}\n` };
  if (cmd.startsWith("env list")) {
    return { code: 0, out: `${JSON.stringify({ names: [{ name: "SOME_VENDOR", decision: "fake" }] })}\n` };
  }
  if (cmd.startsWith("env apply")) return { code: 0, out: "saved\n" };
  if (cmd.startsWith("doctor")) return { code: box.doctorCode, out: box.doctorCode === 0 ? "ok\n" : "the factory is half installed\n" };
  if (cmd.startsWith("sandbox secrets")) {
    const file = flag(args, "file") ?? "";
    const text = file === "" || !existsSync(file) ? "" : readFileSync(file, "utf8");
    if (text.includes("sk_live_")) return { code: 1, out: "pasted password in STRIPE\n" };
    return { code: 0, out: "the recipe names secrets; it does not paste them\n" };
  }
  if (cmd.startsWith("sandbox trial")) {
    const out = flag(args, "out");
    if (out === undefined) return { code: 1, out: "no --out\n" };
    mkdirSync(join(out, ".."), { recursive: true });
    if (box.live) {
      const report = await trialSandbox({
        manifestPath: flag(args, "candidate") ?? "",
        workspace: work,
        out,
        screenshot: () => true,
        appWaitMs: 20_000,
        log: () => undefined,
      });
      return { code: 0, out: report.summary };
    }
    const script = join(work, ".factory/sandbox/stubs/sign-in/mint.mjs");
    box.signInScriptAtBoot = existsSync(script) ? readFileSync(script, "utf8") : null;
    const next = box.trials.shift() ?? cannedTrial("miss");
    writeFileSync(out, `${JSON.stringify(next, null, 2)}\n`);
    return { code: 0, out: next.summary };
  }
  if (cmd.startsWith("guardrails record")) return { code: 0, out: "baselined 0 rule(s), 0 existing violation(s)\n" };
  if (cmd.startsWith("report setup")) {
    const out = flag(args, "out");
    if (out !== undefined) writeFileSync(out, "Set up the software factory\n");
    return { code: 0, out: "ok\n" };
  }
  return { code: 0, out: "ok\n" };
}

/**
 * Write a writer round.
 *
 * dir: the round folder.
 * files: name to body. A name with a slash creates the directory.
 */
function writeRound(dir: string, files: Record<string, string>): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  // A recipe round carries the report the setup PR shows as its proof, which
  // the check refuses to accept without. A test about something else gets a
  // good one; pass "report/report.json" to say otherwise.
  const withReport = "manifest.json" in files && !("report/report.json" in files)
    ? { ...files, "report/report.json": JSON.stringify({ schema: "pr-report/2", summary: ["s"], blocks: [] }) }
    : files;
  for (const [name, body] of Object.entries(withReport)) {
    const path = join(dir, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
  }
}

/**
 * The brief the last plan step handed the writer.
 *
 * box: the harness.
 * Returns the parsed brief.
 */
function brief(box: Harness): Record<string, unknown> {
  return JSON.parse(box.outputs["amend"] ?? "{}") as Record<string, unknown>;
}

/**
 * The setup record as of the last write.
 *
 * box: the harness.
 * Returns the record.
 */
function record(box: Harness) {
  return readRecord(box.store.get(SETUP_RECORD_PATH), "now");
}

/**
 * Text saved on the setup branch.
 *
 * gitClient: the checkout's git.
 * name: the file under `.factory/setup-state/`.
 * Returns the text, or an empty string when the file was not saved.
 */
function saved(gitClient: Git, name: string): string {
  const tracking = gitClient.fetchState();
  if (tracking === null) return "";
  return gitClient.bytesAt(tracking, `.factory/setup-state/${name}`)?.toString("utf8") ?? "";
}

/** A free loopback port, so a leaked server from another run is not this one. */
async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Make `npm` runnable from Git bash on Windows, where it is `npm.cmd`.
 *
 * The recipe's test command has to be `npm test`, because that is the
 * whole suite. The shim runs that suite, and `npm start` is unused: the
 * recipe starts `node dist/server.mjs` directly. On Ubuntu, real npm is
 * left in place.
 */
function ensureNpmForBash(): void {
  if (process.platform !== "win32") return;
  const gitBash = "C:\\Program Files\\Git\\usr\\bin";
  if (existsSync(join(gitBash, "bash.exe"))) {
    process.env["PATH"] = `${gitBash};C:\\Program Files\\Git\\bin;${process.env["PATH"] ?? ""}`;
  }
  const probe = spawnSync("bash", ["-lc", "command -v npm"], { encoding: "utf8" });
  if ((probe.status ?? 1) === 0) return;
  const dir = mkdtempSync(join(tmpdir(), "bsf-npm-"));
  writeFileSync(join(dir, "npm"), "#!/bin/sh\nif [ \"$1\" = \"test\" ]; then exec node --test test/home.test.mjs; fi\necho \"npm $@\" >&2\nexit 1\n");
  process.env["PATH"] = `${dir};${process.env["PATH"] ?? ""}`;
}

const readyEnv = { HAS_MODEL: "true", HAS_APP_ID: "true", HAS_APP_KEY: "true" };

describe("every setup step, on the synthetic status page", () => {
  it("refuses a start that is missing a credential, a half install, or a setup that already finished", async () => {
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    const trusted = join(work, "trusted");
    mkdirSync(trusted, { recursive: true });
    expect(await readyStep(box.world, { trusted, event: "workflow_dispatch", env: {}, repo: "example/app", branch: "main" })).toBe(0);
    expect(box.outputs["ready"]).toBe("false");
    expect(box.said.join("\n")).toMatch(/model key/);

    box.doctorCode = 1;
    expect(await readyStep(box.world, { trusted, event: "workflow_dispatch", env: readyEnv, repo: "example/app", branch: "main" })).toBe(0);
    expect(box.outputs["ready"]).toBe("false");
    expect(box.summaries.at(-1)).toMatch(/half installed/);

    box.doctorCode = 0;
    mkdirSync(join(trusted, ".factory", "sandbox"), { recursive: true });
    writeFileSync(join(trusted, ".factory", "sandbox", "manifest.json"), "{}\n");
    expect(await readyStep(box.world, { trusted, event: "push", env: readyEnv, repo: "example/app", branch: "main" })).toBe(0);
    expect(box.outputs["ready"]).toBe("false");
    expect(box.said.at(-1)).toBe("setup already finished");

    expect(await readyStep(box.world, { trusted, event: "workflow_dispatch", env: readyEnv, repo: "example/app", branch: "main" })).toBe(0);
    expect(box.outputs["ready"]).toBe("true");
    expect(box.dispatches).toEqual([]);
  });

  it("holds the start while a setting has no answer, then starts both writers", async () => {
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    box.hold = true;
    expect(await startStep(box.world, "")).toBe(0);
    expect(box.outputs["ready"]).toBe("false");
    expect(box.dispatches).toEqual([]);
    expect(record(box).stage).toBe("settings");

    box.hold = false;
    expect(await startStep(box.world, "")).toBe(0);
    expect(box.outputs["ready"]).toBe("true");
    expect(box.dispatches).toEqual(["factory-setup-journeys.yml", "factory-setup-rules.yml"]);
    expect(record(box).stage).toBe("journeys-and-rules");
  });

  it("clears what an earlier setup saved, so a second setup does not read the old app", async () => {
    // Live setup on a repo that had been set up before: the state branch kept
    // the first app's README and .env.example, the recipe check scanned them,
    // and it refused a recipe for the new app over a name the new app never
    // reads. Nothing said the branch was left behind.
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    expect(await startStep(box.world, "")).toBe(0);
    expect(await planStep(box.world, "journeys", "")).toBe(0);
    const dir = join(work, "rounds", "journeys");
    writeRound(dir, { "journeys.json": JSON.stringify({ schema: "journeys/1", journeys: [journey()] }) });
    expect(await finishStep(box.world, "journeys", dir, "", "success")).toBe(0);
    expect(gitClient.fetchState(), "the first setup left a state branch").not.toBeNull();

    box.said.length = 0;
    expect(await startStep(box.world, "")).toBe(0);
    expect(box.said.join("\n")).toMatch(/cleared what the last setup saved/);
    expect(gitClient.fetchState(), "the second setup starts from nothing").toBeNull();
  });

  it("stops the start, and says why, when the old state branch cannot be cleared", async () => {
    // A branch that stays is worse than a refused start: the next steps would
    // read it as this app. The remote here refuses every delete, as a branch
    // rule or a token without the scope would.
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    expect(await startStep(box.world, "")).toBe(0);
    expect(await planStep(box.world, "journeys", "")).toBe(0);
    const dir = join(work, "rounds", "journeys");
    writeRound(dir, { "journeys.json": JSON.stringify({ schema: "journeys/1", journeys: [journey()] }) });
    expect(await finishStep(box.world, "journeys", dir, "", "success")).toBe(0);

    const hook = join(gitClient.remote, "hooks", "pre-receive");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(
      hook,
      "#!/bin/sh\nwhile read old new ref; do\n  case \"$new\" in 0000000000000000000000000000000000000000) echo \"deletes are not allowed here\" >&2; exit 1;; esac\ndone\n",
    );
    chmodSync(hook, 0o755);

    box.dispatches.length = 0;
    box.said.length = 0;
    expect(await startStep(box.world, "")).toBe(1);
    expect(box.outputs["ready"]).toBe("false");
    expect(box.dispatches).toEqual([]);
    expect(box.said.join("\n")).toMatch(/could not clear what the last setup saved/);
    expect(box.said.join("\n")).toMatch(/deletes are not allowed here/);
    expect(box.summaries.at(-1)).toMatch(/Setup could not start/);
  });

  it("puts the recipe's saved stand-in scripts where the recipe says they are before it boots", async () => {
    // The live boot died on "Cannot find module .factory/sandbox/stubs/sign-in/mint.mjs":
    // the writer's script sat on the setup branch until the pull request.
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    expect(await startStep(box.world, "")).toBe(0);
    const state = gitClient.openState();
    writeFileSync(join(state, "manifest.json"), `${JSON.stringify(manifest(0), null, 2)}\n`);
    mkdirSync(join(state, "stubs/sign-in"), { recursive: true });
    writeFileSync(join(state, "stubs/sign-in/mint.mjs"), "console.log('session');\n");
    gitClient.saveState("A recipe with a sign-in script");
    box.trials.push(cannedTrial("miss"));
    expect(await bootStep(box.world)).toBe(1);
    expect(box.signInScriptAtBoot).toBe("console.log('session');\n");
  });

  it("tells the recipe writer which env names point at the person's computer, never the values", async () => {
    // The boot refuses a recipe that copies such a value, and the writer cannot
    // read the env file. Without this it finds out only when the boot fails.
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    const before = process.env["FACTORY_SANDBOX_ENV"];
    process.env["FACTORY_SANDBOX_ENV"] = [
      "NEXTAUTH_URL=http://localhost:3000",
      "DATABASE_URL=postgres://u:hunter2secret@127.0.0.1:5432/app",
      "KEY_FILE=/Users/sam/keys/dev.pem",
      "STRIPE_SECRET_KEY=sk_test_synthetic_0002",
    ].join("\n");
    try {
      expect(await startStep(box.world, "")).toBe(0);
      expect(await planStep(box.world, "recipe", "")).toBe(0);
    } finally {
      if (before === undefined) delete process.env["FACTORY_SANDBOX_ENV"];
      else process.env["FACTORY_SANDBOX_ENV"] = before;
    }
    const planned = brief(box);
    expect(planned["machine_only"]).toEqual([
      { name: "NEXTAUTH_URL", loopback_ports: [3000] },
      { name: "DATABASE_URL", loopback_ports: [5432] },
      { name: "KEY_FILE", loopback_ports: [] },
    ]);
    const text = JSON.stringify(planned);
    expect(text).not.toMatch(/hunter2secret|sk_test_synthetic|\/Users\/sam/);
    expect(String(planned["machine_only_note"])).toMatch(/port the recipe starts/);
  });

  it("does not stop setup when the budget refused a writer twice, and names the budget as the reason", async () => {
    // Live: two parallel writers each hold $12.15 of worst case, so one was
    // refused, and its retry landed before the other settled and was refused
    // too. Two "no files" failures in a row stopped setup for good.
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    process.env["GITHUB_RUN_ID"] = "777";
    process.env["GITHUB_RUN_ATTEMPT"] = "1";
    try {
      // The writer's hold was refused, and its threat-detection job spent a
      // little and was settled before this job read the ledger, so the key is
      // in `settled` as well. Only `refused` can tell it from a writer that ran.
      box.store.set("budget.json", { inflight: [{ key: "other-1-writer" }], settled: ["old-1-writer", "777-1-writer"], refused: ["777-1-writer"] });
      expect(await startStep(box.world, "")).toBe(0);
      const none = join(work, "rounds", "journeys-none");
      expect(await finishStep(box.world, "journeys", none, "", "failure")).toBe(1);
      expect(record(box).last_failure?.code).toBe("budget-refused");
      expect(record(box).last_failure?.detail ?? "").toMatch(/budget hold was refused/);
      // The same refusal again is not "the same reason twice": it retries.
      expect(await finishStep(box.world, "journeys", none, "", "failure")).toBe(1);
      expect(record(box).stage).not.toBe("stopped");
      // A third in a row still stops, so a budget that never frees is not retried forever.
      expect(await finishStep(box.world, "journeys", none, "", "failure")).toBe(2);
      expect(record(box).stage).toBe("stopped");
    } finally {
      delete process.env["GITHUB_RUN_ID"];
      delete process.env["GITHUB_RUN_ATTEMPT"];
    }
  });

  it("keeps the plain reason when the writer did hold the budget but left no files", async () => {
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    process.env["GITHUB_RUN_ID"] = "778";
    process.env["GITHUB_RUN_ATTEMPT"] = "1";
    try {
      // It held, ran, was settled, and left no files: nothing refused it.
      box.store.set("budget.json", { inflight: [], settled: ["778-1-writer"], refused: ["some-other-1-writer"] });
      expect(await startStep(box.world, "")).toBe(0);
      expect(await finishStep(box.world, "journeys", join(work, "rounds", "journeys-none"), "", "failure")).toBe(1);
      expect(record(box).last_failure?.code).toBe("no-output");
    } finally {
      delete process.env["GITHUB_RUN_ID"];
      delete process.env["GITHUB_RUN_ATTEMPT"];
    }
  });

  it("walks every first-setup step, refuses the bad rounds, and opens the pull request", async () => {
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    const port = 38771;

    expect(await startStep(box.world, "")).toBe(0);
    expect(await planStep(box.world, "journeys", "")).toBe(0);
    expect(brief(box)["focus"]).toBe("journeys");
    expect(brief(box)["skipped_sign_in"]).toEqual([]);
    expect(await planStep(box.world, "rules", "")).toBe(0);
    expect(brief(box)["focus"]).toBe("standards");

    const journeysDir = join(work, "rounds", "journeys");
    const twice = { schema: "journeys/1", journeys: [journey(), journey()] };
    writeRound(journeysDir, { "journeys.json": JSON.stringify(twice) });
    expect(await finishStep(box.world, "journeys", journeysDir, "", "success")).toBe(1);
    expect(record(box).last_failure?.detail ?? "").toMatch(/two journeys are named/);

    writeRound(journeysDir, { "journeys.json": JSON.stringify({ schema: "journeys/1", journeys: [{ name: JOURNEY_NAME }] }) });
    expect(await finishStep(box.world, "journeys", journeysDir, "", "success")).toBe(1);
    expect(record(box).last_failure?.code).toBe("shape");

    writeRound(journeysDir, { "journeys.json": `${JSON.stringify({ schema: "journeys/1", journeys: [journey()] }, null, 2)}\n` });
    expect(await finishStep(box.world, "journeys", journeysDir, "", "success")).toBe(0);
    expect(box.dispatches.filter((d) => d === "factory-setup-recipe.yml")).toHaveLength(0);
    expect(saved(gitClient, "journeys.json")).toMatch(/See the status page/);

    const rulesDir = join(work, "rounds", "rules");
    writeRound(rulesDir, {
      "guardrails.json": JSON.stringify({
        installed: [{ rule: "eslint", tool: "eslint", file: "eslint.config.js" }],
        skipped: [],
      }),
    });
    expect(await finishStep(box.world, "rules", rulesDir, "", "success")).toBe(1);
    expect(record(box).last_failure?.detail ?? "").toMatch(/guardrails.patch is missing or empty/);

    expect(await finishStep(box.world, "rules", join(work, "rounds", "rules-missing"), "", "failure")).toBe(1);
    expect(record(box).last_failure?.code).toBe("no-output");
    expect(record(box).last_failure?.detail ?? "").toMatch(/ended as: failure/);

    writeRound(rulesDir, {
      "guardrails.json": JSON.stringify({ installed: [], skipped: [{ rule: "eslint", why: "this status page has no linter yet" }] }),
    });
    expect(await finishStep(box.world, "rules", rulesDir, "", "success")).toBe(0);
    expect(box.dispatches.at(-1)).toBe("factory-setup-recipe.yml");

    expect(await planStep(box.world, "recipe", "")).toBe(0);
    const planned = brief(box);
    expect(planned["focus"]).toBe("recipe");
    expect(planned["fakes"]).toEqual(["SOME_VENDOR"]);
    expect(planned["last_boot"]).toBeNull();
    expect(planned["last_failure"]).toBeNull();
    expect(JSON.stringify(planned["journeys"])).toMatch(/See the status page/);

    const recipeDir = join(work, "rounds", "recipe");
    const dropped = { "manifest.json": JSON.stringify(manifest(port)), "recipe-journeys.json": JSON.stringify({ schema: "recipe-journeys/1", tests: {} }) };
    writeRound(recipeDir, dropped);
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(1);
    expect(record(box).last_failure?.detail ?? "").toMatch(/See the status page/);

    const pasted = manifest(port, { env: [{ name: "STRIPE", kind: "self", value: "sk_live_abc123", why: "pasted" }] });
    writeRound(recipeDir, { "manifest.json": JSON.stringify(pasted), "recipe-journeys.json": JSON.stringify(recipeJourneys()) });
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(1);
    expect(record(box).last_failure?.code).toBe("password-in-recipe");
    expect(saved(gitClient, "manifest.json")).not.toMatch(/sk_live_/);

    const inert = manifest(port, {
      dependencies: [{ name: CHECK_NAME, kind: "other", stand_in: "inert", probe: { path: "/", signed_in: false }, why: "present so the app starts" }],
    });
    writeRound(recipeDir, {
      "amend.json": JSON.stringify({ focus: "recipe", journeys: [journey()], skipped_sign_in: [] }),
      "manifest.json": JSON.stringify(inert),
      "recipe-journeys.json": JSON.stringify(recipeJourneys()),
    });
    const submitted = submitRound(recipeDir, work);
    expect(submitted.code).toBe(1);
    expect(submitted.lines.join("\n")).toMatch(/marked inert/);
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(2);
    expect(record(box).last_failure?.detail ?? "").toMatch(/marked inert/);

    expect(record(box).stage).toBe("stopped");
    expect(box.issues).toEqual(["Setup stopped"]);

    // Three recipe refusals stopped this setup. A new setup forgets them.
    expect(await startStep(box.world, "")).toBe(0);
    writeRound(journeysDir, { "journeys.json": `${JSON.stringify({ schema: "journeys/1", journeys: [journey()] }, null, 2)}\n` });
    expect(await finishStep(box.world, "journeys", journeysDir, "", "success")).toBe(0);
    writeRound(rulesDir, {
      "guardrails.json": JSON.stringify({ installed: [], skipped: [{ rule: "eslint", why: "this status page has no linter yet" }] }),
    });
    expect(await finishStep(box.world, "rules", rulesDir, "", "success")).toBe(0);

    const missingKey = manifest(port, { env: [{ name: "PORT", kind: "self", value: String(port), why: "the listen port" }] });
    writeRound(recipeDir, { "manifest.json": JSON.stringify(missingKey), "recipe-journeys.json": JSON.stringify(recipeJourneys()) });
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(1);
    expect(record(box).last_failure?.detail ?? "").toMatch(/NEXT_PUBLIC_SOME_KEY/);

    const thin = manifest(port, { commands: { install: "true", build: "node build.mjs", run: "node dist/server.mjs", test: "npm test -- --test-name-pattern status" } });
    writeRound(recipeDir, { "manifest.json": JSON.stringify(thin), "recipe-journeys.json": JSON.stringify(recipeJourneys()) });
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(1);
    expect(record(box).last_failure?.detail ?? "").toMatch(/thinner slice/);

    const good = manifest(port);
    writeRound(recipeDir, {
      "amend.json": JSON.stringify({ focus: "recipe", journeys: [journey()], skipped_sign_in: [] }),
      "manifest.json": `${JSON.stringify(good, null, 2)}\n`,
      "recipe-journeys.json": `${JSON.stringify(recipeJourneys(), null, 2)}\n`,
    });
    // The round is right; its report's breakdowns are thin, so submit sends
    // only those back, and saving the round does not wait on them.
    const sentBack = submitRound(recipeDir, work);
    expect(sentBack.code).toBe(1);
    expect(sentBack.lines[0]).toMatch(/The round is accepted\. Its breakdowns fall short/);
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(0);
    expect(box.dispatches.at(-1)).toBe("factory-setup-boot.yml");
    expect(saved(gitClient, "manifest.json")).toMatch(/NEXT_PUBLIC_SOME_KEY/);
    expect(saved(gitClient, "context/journeys.md")).toMatch(/See the status page/);

    box.trials.push(cannedTrial("miss"));
    expect(await bootStep(box.world)).toBe(1);
    expect(record(box).last_failure?.code).toBe("boot-missed");
    expect(await planStep(box.world, "recipe", "")).toBe(0);
    expect((brief(box)["last_failure"] as { code: string }).code).toBe("boot-missed");
    expect((brief(box)["last_boot"] as { reached: string }).reached).toBe("static");

    expect(await bootStep(box.world)).toBe(1);
    expect(record(box).last_failure?.code).toBe("already-booted");
    expect(box.trials).toHaveLength(0);

    const changed = manifest(port, { frozen_at: "2026-11-28T01:00:00Z" });
    writeRound(recipeDir, {
      "manifest.json": `${JSON.stringify(changed, null, 2)}\n`,
      "recipe-journeys.json": `${JSON.stringify(recipeJourneys(), null, 2)}\n`,
    });
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(0);

    box.trials.push(cannedTrial("screen"));
    expect(await bootStep(box.world)).toBe(0);
    expect(record(box).stage).toBe("settings");
    expect(box.said.at(-1)).toMatch(/NEXT_PUBLIC_SOME_KEY/);
    expect(box.dispatches.at(-1)).toBe("factory-setup-boot.yml");

    box.trials.push(cannedTrial("ok"));
    expect(await bootStep(box.world)).toBe(0);
    expect(box.said.at(-1)).toBe("the boot met the finish line");
    expect(box.dispatches.at(-1)).toBe("factory-setup-pr.yml");

    expect(await prStep(box.world)).toBe(0);
    expect(record(box).stage).toBe("done");
    expect(record(box).pull).toBe(7);
    const lines: string[] = [];
    await statusStep(
      { readJson: (path) => box.world.readJson(path), say: (line) => lines.push(line) },
      { missing: [], running: [] },
      false,
    );
    expect(lines.join("\n")).toMatch(/Step: done/);
    expect(lines.join("\n")).toMatch(/Pull request: #7/);
    expect(lines.join("\n")).toMatch(/the step has succeeded since/);
    expect(box.issues).toEqual(["Setup stopped"]);
  }, 180_000);

  it("stops when the writer leaves nothing twice", async () => {
    const { work, git: gitClient } = emptyRepo();
    const box = harness(work, gitClient);
    expect(await startStep(box.world, "")).toBe(0);
    const missing = join(work, "rounds", "nowhere");
    expect(await finishStep(box.world, "journeys", missing, "", "cancelled")).toBe(1);
    expect(await finishStep(box.world, "journeys", missing, "", "cancelled")).toBe(2);
    expect(record(box).stage).toBe("stopped");
    expect(record(box).last_failure?.detail ?? "").toMatch(/ended as: cancelled/);
    expect(box.issues).toEqual(["Setup stopped"]);
    expect(box.dispatches.filter((d) => d === "factory-setup-journeys.yml")).toHaveLength(2);
  });

  it("does not hardcode npm auth-library allowlists when validating journeys", async () => {
    const { work, git: gitClient } = emptyRepo();
    writeFileSync(join(work, "package.json"), `${JSON.stringify({ dependencies: { "next-auth": "4.24.0" } }, null, 2)}\n`);
    const box = harness(work, gitClient);
    expect(await startStep(box.world, "")).toBe(0);
    const dir = join(work, "rounds", "journeys");
    const list = { schema: "journeys/1", journeys: [journey()] };
    writeRound(dir, { "journeys.json": JSON.stringify(list) });
    expect(checkRound("journeys", dir, { root: work, saved: [], skippedSignIn: [] }).ok).toBe(true);

    const signed = { schema: "journeys/1", journeys: [journey({ signed_in: true, name: "Sign in and see the status page" })] };
    writeRound(dir, { "journeys.json": JSON.stringify(signed) });
    expect(await finishStep(box.world, "journeys", dir, "", "success")).toBe(0);
  }, 60_000);

  it("adds one journey to a finished setup and refuses a duplicate or a check the boot cannot request", async () => {
    const { work, git: gitClient } = appRepo();
    const savedDir = join(work, ".factory", "definition", "context");
    mkdirSync(savedDir, { recursive: true });
    writeFileSync(join(savedDir, "journeys.json"), `${JSON.stringify({ schema: "journeys/1", journeys: [journey()] }, null, 2)}\n`);
    const box = harness(work, gitClient);
    const request = JSON.stringify({ focus: "one-journey" });
    expect(await startStep(box.world, request)).toBe(0);
    expect(box.dispatches).toEqual(["factory-setup-recipe.yml"]);
    expect(await planStep(box.world, "recipe", request)).toBe(0);
    expect(brief(box)["focus"]).toBe("one-journey");
    expect(JSON.stringify(brief(box)["journeys"])).toMatch(/See the status page/);

    const dir = join(work, "rounds", "one");
    const dup = {
      schema: "new-journey/1",
      journey: { ...journey(), how_the_sandbox_tests_it: "open /", check: CHECK_NAME },
    };
    writeRound(dir, { "manifest.json": JSON.stringify(manifest(9)), "new-journey.json": JSON.stringify(dup) });
    expect(await finishStep(box.world, "recipe", dir, request, "success")).toBe(1);
    expect(record(box).last_failure?.detail ?? "").toMatch(/already on the list/);

    const unprobed = {
      schema: "new-journey/1",
      journey: {
        name: "See the public key",
        how_a_person_gets_there: "open /",
        what_proves_it: "the placeholder",
        signed_in: false,
        how_the_sandbox_tests_it: "read the page",
        check: "Key line",
      },
    };
    const noProbe = manifest(9, {
      dependencies: [{ name: "Key line", kind: "other", stand_in: "stub", probe: null, why: "nothing to request" }],
    });
    writeRound(dir, { "manifest.json": JSON.stringify(noProbe), "new-journey.json": JSON.stringify(unprobed) });
    expect(await finishStep(box.world, "recipe", dir, request, "success")).toBe(1);
    expect(record(box).last_failure?.detail ?? "").toMatch(/no probe/);

    const probed = manifest(9, {
      dependencies: [{ name: "Key line", kind: "other", stand_in: "stub", probe: { path: "/", signed_in: false, expect_text: "dev-placeholder" }, why: "the placeholder is on the page" }],
    });
    writeRound(dir, { "manifest.json": JSON.stringify(probed), "new-journey.json": JSON.stringify(unprobed) });
    expect(await finishStep(box.world, "recipe", dir, request, "success")).toBe(0);
    expect(saved(gitClient, "journeys.json")).toMatch(/See the public key/);
    expect(saved(gitClient, "journeys.json")).toMatch(/See the status page/);
  }, 60_000);

  it("treats a finished setup's request as an amendment and boots the new recipe", async () => {
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    const request = "Show the public placeholder on the status page.";
    expect(await startStep(box.world, request)).toBe(0);
    expect(box.dispatches).toEqual(["factory-setup-recipe.yml"]);
    expect(await planStep(box.world, "recipe", "")).toBe(0);
    expect(brief(box)["focus"]).toBe("amendment");
    expect(brief(box)["request"]).toBe(request);

    const dir = join(work, "rounds", "amend");
    writeRound(dir, { "manifest.json": `${JSON.stringify(manifest(9), null, 2)}\n` });
    expect(await finishStep(box.world, "recipe", dir, "", "success")).toBe(0);
    expect(box.dispatches.at(-1)).toBe("factory-setup-boot.yml");
    box.trials.push(cannedTrial("ok"));
    expect(await bootStep(box.world)).toBe(0);
    expect(await prStep(box.world)).toBe(0);
    expect(record(box).stage).toBe("done");
    expect(record(box).pull).toBe(7);
  }, 60_000);

  it("boots the synthetic page for real: a missed probe, the same recipe again, then a hit", async () => {
    ensureNpmForBash();
    const { work, git: gitClient } = appRepo();
    const box = harness(work, gitClient);
    box.live = true;
    const port = await freePort();
    expect(await startStep(box.world, "")).toBe(0);
    const journeysDir = join(work, "rounds", "journeys");
    writeRound(journeysDir, { "journeys.json": `${JSON.stringify({ schema: "journeys/1", journeys: [journey()] }, null, 2)}\n` });
    expect(await finishStep(box.world, "journeys", journeysDir, "", "success")).toBe(0);
    const rulesDir = join(work, "rounds", "rules");
    writeRound(rulesDir, {
      "guardrails.json": JSON.stringify({ installed: [], skipped: [{ rule: "eslint", why: "this status page has no linter yet" }] }),
    });
    expect(await finishStep(box.world, "rules", rulesDir, "", "success")).toBe(0);

    const miss = manifest(port, {
      dependencies: [{
        name: CHECK_NAME,
        kind: "other",
        stand_in: "stub",
        probe: { path: "/", signed_in: false, expect_text: "this text is not on the status page" },
        why: "a probe the page will fail",
      }],
    });
    const recipeDir = join(work, "rounds", "recipe");
    writeRound(recipeDir, {
      "manifest.json": `${JSON.stringify(miss, null, 2)}\n`,
      "recipe-journeys.json": `${JSON.stringify(recipeJourneys(), null, 2)}\n`,
    });
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(0);
    expect(await bootStep(box.world)).toBe(1);
    expect(record(box).last_failure?.code).toBe("journeys-not-clicked");
    expect(record(box).last_failure?.detail ?? "").toMatch(/See the status page/);
    expect(record(box).last_failure?.detail ?? "").toMatch(/this text is not on the status page/);

    expect(await bootStep(box.world)).toBe(1);
    expect(record(box).last_failure?.code).toBe("already-booted");

    const port2 = await freePort();
    const hit = manifest(port2, { frozen_at: "2026-11-28T02:00:00Z" });
    writeRound(recipeDir, {
      "manifest.json": `${JSON.stringify(hit, null, 2)}\n`,
      "recipe-journeys.json": `${JSON.stringify(recipeJourneys(), null, 2)}\n`,
    });
    expect(await finishStep(box.world, "recipe", recipeDir, "", "success")).toBe(0);
    expect(await bootStep(box.world)).toBe(0);
    expect(box.said.at(-1)).toBe("the boot met the finish line");
    const trialText = saved(gitClient, "trial.json");
    expect(trialText).toMatch(/"reached": "renders"/);
    expect(trialText).toMatch(/"app_status": 200/);
    expect(trialText).toMatch(/"ok": true/);
    expect(await prStep(box.world)).toBe(0);
    expect(record(box).stage).toBe("done");
    expect(record(box).pull).toBe(7);
  }, 120_000);

  it("points each setup workflow at the step it owns", () => {
    const dir = join(repoRoot(), "templates", "workflows");
    const owned: Record<string, string> = {
      "factory-setup.yml": "bsf setup ready --trusted .factory-trusted",
      "factory-setup-journeys.yml": "bsf setup plan --step journeys",
      "factory-setup-rules.yml": "bsf setup plan --step rules",
      "factory-setup-recipe.yml": "bsf setup plan --step recipe",
      "factory-setup-boot.yml": "bsf setup boot",
      "factory-setup-pr.yml": "bsf setup pr",
    };
    for (const [file, command] of Object.entries(owned)) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text, file).toContain(command);
    }
    expect(readFileSync(join(dir, "factory-setup.yml"), "utf8")).toContain("bsf setup start");
    for (const file of ["factory-setup-journeys.yml", "factory-setup-rules.yml", "factory-setup-recipe.yml"]) {
      expect(readFileSync(join(dir, file), "utf8"), file).toContain(`bsf setup finish --step ${file.includes("journeys") ? "journeys" : file.includes("rules") ? "rules" : "recipe"}`);
    }
  });
});
