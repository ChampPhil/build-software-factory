/**
 * setup-corpus.test.ts — the failure modes a live setup already hit, locked
 * in-process so they cannot regress without a red test.
 *
 * Purpose:
 *     The factory's setup is a chain of writer jobs. Each job leaves a
 *     folder (a round). `checkRound` accepts or refuses that folder.
 *     `trialSandbox` then boots the recipe and must not start the app when
 *     the recipe was never installed. `scanConfigNames` lists settings the
 *     app reads, and must ignore gitignored junk and install trees. The
 *     progress watch must not treat a leftover "Setup stopped" issue as
 *     this run. The workflow graph must save the round without waiting on
 *     budget settle.
 *
 *     These tests are the regressions for bugs that happened on a real
 *     Next + FastAPI setup. A fixture is not weakened to make them pass.
 *     When one fails, the factory is wrong.
 *
 * Key terms:
 *     - Round: the folder one writer run produced.
 *     - Focus: which job that was — journeys, standards, recipe,
 *       one-journey, or amendment.
 *     - no-output: the writer left no files. Finish records that, retries
 *       once with the full reason, and stops if the same miss happens again.
 *     - listenBlocked: the trial did not start `commands.run`, because
 *       install never ran or install/build/a service already failed. A red
 *       test suite still starts the app. The summary must not say "not
 *       proven" when the listen was skipped — that sentence sends the next
 *       writer after a dead server.
 *     - Static recipe problem: something wrong that can be seen without
 *       the secret blob (a thinner test, a store with no seed, a browser
 *       name missing from the recipe, a fake website). Each one skips
 *       install and must not start the server.
 *     - Setup stopped: the GitHub issue opened when setup gives up. A
 *       leftover issue from an older run must not end a new watch.
 *
 * Exports:
 *     None. This file is a vitest suite.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { trialSandbox } from "../src/commands/sandbox.js";
import { scanConfigNames } from "../src/commands/env-names.js";
import { acceptRound, checkRound, submitRound } from "../src/commands/setup-round.js";
import { emptyRecord, noteFailure, SETUP_RECORD_PATH, readRecord, type Failure } from "../src/commands/setup-record.js";
import { finishStep } from "../src/commands/setup-steps.js";
import { Git, type SetupWorld } from "../src/commands/setup-world.js";
import type { Journey } from "../src/commands/setup-shapes.js";
// @ts-expect-error -- plain .mjs helpers, no declarations
import { pickRun, stoppedIssueForThisRun } from "../../skill/scripts/progress.mjs";

/** A command that passes only in the repo, so the empty-directory control fails it. */
const OWN = "test -f candidate.json";

const journey: Journey = {
  name: "See home",
  how_a_person_gets_there: "/home",
  what_proves_it: "the heading Home",
  signed_in: false,
};

/**
 * A sandbox recipe the schema accepts, with overrides.
 *
 * over: fields to replace. Nested objects are replaced whole, not merged.
 * Returns the manifest object written as candidate.json.
 */
function manifest(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "sandbox/1",
    tier: "renders",
    tier_reason: null,
    commands: { install: "true", build: OWN, run: null, test: OWN },
    app_url: null,
    env: [],
    services: [],
    egress: [],
    stubs: [],
    dropped: [],
    capabilities: { exercised: ["home"], not_exercised: [] },
    episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
    frozen_at: "2026-11-20T00:00:00Z",
    ...over,
  };
}

/**
 * Write a candidate and return the paths the trial reads.
 *
 * m: the manifest object.
 * Returns the workspace, the candidate path, and the trial report path.
 */
function setup(m: Record<string, unknown>): { dir: string; path: string; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "bsf-corpus-"));
  const path = join(dir, "candidate.json");
  writeFileSync(path, JSON.stringify(m));
  return { dir, path, out: join(dir, "trial.json") };
}

/**
 * A start command that records it ran, then answers HTTP 200 with the body `ok`.
 *
 * port: the loopback port.
 * marker: a file name in the workspace, written the moment the process starts.
 * The one-liner stays inside double quotes for bash, so the marker must be a
 * plain file name with no quotes.
 * Returns the command.
 */
function server(port: number, marker: string): string {
  return `node -e "require('fs').writeFileSync('${marker}','yes');require('http').createServer((q,r)=>{r.writeHead(200);r.end('ok')}).listen(${port},'127.0.0.1')"`;
}

/**
 * Run a trial and return whether the start command wrote its marker.
 *
 * m: the manifest. When `keepRun` is false, `commands.run` is replaced with
 * a server that writes `ran.txt` the moment it starts, so a skipped listen
 * is visible as a missing file. When `keepRun` is true, the caller's run
 * command is kept (a fake-website command has to stay a fake website) and
 * that command is expected to write `ran.txt` itself if it is spawned.
 * Returns the workspace, the marker name, and the report.
 */
async function trialThatMustNotListen(m: Record<string, unknown>, keepRun = false) {
  const port = 45130;
  const ran = "ran.txt";
  const commands = { ...(m["commands"] as Record<string, unknown>) };
  if (!keepRun) commands["run"] = server(port, ran);
  else commands["run"] = `${String(commands["run"])}; echo RAN > ${ran}`;
  const { dir, path, out } = setup({
    ...m,
    commands,
    app_url: `http://127.0.0.1:${port}/`,
  });
  const report = await trialSandbox({
    manifestPath: path,
    workspace: dir,
    out,
    appWaitMs: 2500,
    screenshot: () => true,
    log: () => {},
  });
  return { dir, ran, report };
}

function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "templates")) && existsSync(join(dir, "runner"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("repo root not found");
}

describe("static recipe problems never start the app", () => {
  it("does not start the app when the recipe runs a thinner test than the repo declares", async () => {
    const port = 45136;
    const ran = "ran-thin.txt";
    const { dir, path, out } = setup(manifest({
      commands: { install: "true", build: OWN, run: server(port, ran), test: "vitest run src/one.test.ts" },
      app_url: `http://127.0.0.1:${port}/`,
    }));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", scripts: { test: "vitest run" } }));
    const report = await trialSandbox({
      manifestPath: path, workspace: dir, out, appWaitMs: 2500, screenshot: () => true, log: () => {},
    });
    expect(report.steps.find((s) => s.step === "install")?.ok).toBe(false);
    expect(report.steps.find((s) => s.step === "install")?.tail).toMatch(/thinner/);
    expect(report.steps.find((s) => s.step === "run")).toBeUndefined();
    expect(existsSync(join(dir, ran))).toBe(false);
    expect(report.summary).not.toMatch(/not proven:/);
  });

  it("does not start the app when a database service is declared and nothing seeds a marker", async () => {
    const { dir, ran, report } = await trialThatMustNotListen(manifest({
      services: [{ name: "db", image: "postgres:16", port: 5432, why: "the app's store" }],
      dependencies: [{
        name: "db",
        kind: "database",
        stand_in: "service",
        probe: { path: "/api/items", signed_in: false },
        why: "the app's store",
      }],
      commands: { install: "true", build: OWN, run: "true", test: OWN },
    }));
    expect(report.steps.find((s) => s.step === "install")?.tail).toMatch(/seed/);
    expect(report.steps.find((s) => s.step === "run")).toBeUndefined();
    expect(existsSync(join(dir, ran))).toBe(false);
    expect(report.summary).not.toMatch(/the app did not answer|not proven:/);
  });

  it("does not start the app when the recipe uses a defeatist excuse about factory runtime capabilities", async () => {
    const { dir, ran, report } = await trialThatMustNotListen(manifest({
      tier_reason: "External services cannot run offline.",
      commands: { install: "true", build: OWN, run: "node app.mjs", test: OWN },
    }), true);
    expect(report.steps.find((s) => s.step === "install")?.tail).toMatch(/cannot run offline/);
    expect(report.steps.find((s) => s.step === "run")).toBeUndefined();
    expect(existsSync(join(dir, ran))).toBe(false);
  });

  it("does not start the app when a browser name is set but there is no build", async () => {
    const port = 45137;
    const ran = "ran-nobuild.txt";
    const { dir, path, out } = setup(manifest({
      commands: { install: "true", build: null, run: server(port, ran), test: OWN },
      app_url: `http://127.0.0.1:${port}/`,
      env: [{ name: "NEXT_PUBLIC_APP_KEY", kind: "self", value: "pk_test_local", why: "the browser bundle" }],
    }));
    writeFileSync(join(dir, "app.ts"), "const key = process.env.NEXT_PUBLIC_APP_KEY;\n");
    const report = await trialSandbox({
      manifestPath: path, workspace: dir, out, appWaitMs: 2500, screenshot: () => true, log: () => {},
    });
    expect(report.steps.find((s) => s.step === "install")?.tail).toMatch(/no build command/);
    expect(report.steps.find((s) => s.step === "run")).toBeUndefined();
    expect(existsSync(join(dir, ran))).toBe(false);
  });
});

describe("a failed install, build, or service does not start the app", { timeout: 30_000 }, () => {
  it("does not start the app when the build exits 1", async () => {
    const port = 45131;
    const ran = "ran-after-build.txt";
    const { dir, path, out } = setup(manifest({
      commands: { install: "true", build: "echo build-miss; exit 1", run: server(port, ran), test: OWN },
      app_url: `http://127.0.0.1:${port}/`,
      sign_in: { command: "echo should-not-mint", why: "a session" },
    }));
    const report = await trialSandbox({
      manifestPath: path, workspace: dir, out, appWaitMs: 2500, screenshot: () => true, log: () => {},
    });
    expect(report.steps.find((s) => s.step === "build")?.ok).toBe(false);
    expect(report.steps.find((s) => s.step === "run")).toBeUndefined();
    expect(existsSync(join(dir, ran))).toBe(false);
    expect(report.sign_in).toBeUndefined();
    expect(report.summary).toContain("build failed");
    expect(report.summary).not.toMatch(/the app did not answer|not proven:/);
  });

  it("still starts the app and runs the tests when the seed exits 1, marking both as after the seed failed", async () => {
    const port = 45138;
    const ran = "ran-after-seed.txt";
    const { dir, path, out } = setup(manifest({
      commands: { install: "true", build: OWN, test: OWN, seed: "echo seed-miss; exit 1", run: server(port, ran) },
      app_url: `http://127.0.0.1:${port}/`,
    }));
    const report = await trialSandbox({
      manifestPath: path, workspace: dir, out, appWaitMs: 2500, screenshot: () => true, log: () => {},
    });
    // One boot says everything it can: the app and the suite are still measured.
    expect(report.steps.find((s) => s.step === "seed")?.ok).toBe(false);
    expect(existsSync(join(dir, ran))).toBe(true);
    expect(report.steps.find((s) => s.step === "test")?.after_failed).toEqual(["seed"]);
    expect(report.summary).toContain("seed failed");
    expect(report.reached).toBe("static");
  });

  it("does not start the app when a docker service fails to come up", async () => {
    // An invalid image name is refused by docker before any pull. When
    // docker itself is absent, the same step is still a failed install.
    const port = 45132;
    const ran = "ran-after-docker.txt";
    const { dir, path, out } = setup(manifest({
      services: [{ name: "blob", image: "NO_SUCH_IMAGE", port: 9000, why: "a local object store" }],
      commands: { install: "true", build: OWN, run: server(port, ran), test: OWN },
      app_url: `http://127.0.0.1:${port}/`,
    }));
    const report = await trialSandbox({
      manifestPath: path, workspace: dir, out, appWaitMs: 2500, screenshot: () => true, log: () => {},
    });
    const install = report.steps.find((s) => s.step === "install");
    expect(install?.ok).toBe(false);
    expect(install?.command).toContain("docker run");
    expect(install?.tail).toMatch(/did not open port/);
    expect(report.steps.find((s) => s.step === "run")).toBeUndefined();
    expect(existsSync(join(dir, ran))).toBe(false);
    expect(report.summary).not.toMatch(/not proven:/);
  }, 60_000);
});

describe("the listen, when it is allowed to run", { timeout: 30_000 }, () => {
  it("seeds before it listens", async () => {
    const port = 45133;
    const { dir, path, out } = setup(manifest({
      commands: {
        install: "true",
        build: OWN,
        test: OWN,
        seed: "echo seeded > seeded.txt",
        run: server(port, "listening.txt"),
      },
      app_url: `http://127.0.0.1:${port}/`,
    }));
    const report = await trialSandbox({
      manifestPath: path, workspace: dir, out, appWaitMs: 8000, screenshot: () => true, log: () => {},
    });
    const seedAt = report.steps.findIndex((s) => s.step === "seed");
    const runAt = report.steps.findIndex((s) => s.step === "run");
    expect(seedAt).toBeGreaterThanOrEqual(0);
    expect(runAt).toBeGreaterThan(seedAt);
    expect(report.steps[seedAt]?.ok).toBe(true);
    expect(existsSync(join(dir, "seeded.txt"))).toBe(true);
    expect(report.steps[runAt]?.ok).toBe(true);
  });

  it("does not falsely fail a rendered page just because its layout HTML contains auth SDK markup", async () => {
    const port = 45134;
    const { dir, path, out } = setup(manifest({
      commands: {
        install: "true",
        build: OWN,
        test: OWN,
        run: `node -e "require('fs').writeFileSync('up.txt','yes');require('http').createServer((q,r)=>{r.writeHead(200);r.end(require('fs').readFileSync('page.html'))}).listen(${port},'127.0.0.1')"`,
      },
      app_url: `http://127.0.0.1:${port}/`,
    }));
    writeFileSync(join(dir, "page.html"), '<div data-clerk id="clerk-sign-in">Sign in</div><h1>Welcome</h1>\n');
    const report = await trialSandbox({
      manifestPath: path, workspace: dir, out, appWaitMs: 8000, screenshot: () => true, log: () => {},
    });
    expect(report.app_status).toBe(200);
    expect(report.steps.some((s) => !s.ok && /vendor login/.test(s.tail))).toBe(false);
    expect(report.reached).toBe("renders");
  });

  it("says sign-in and probes were not proven when the app never answers", async () => {
    const { dir, path, out } = setup(manifest({
      commands: { install: "true", build: OWN, test: OWN, run: "sleep 30" },
      app_url: "http://127.0.0.1:45135/",
      sign_in: { command: "echo minted > minted.txt", why: "a session" },
      dependencies: [{
        name: "home-page",
        kind: "other",
        stand_in: "inert",
        probe: { path: "/", signed_in: false },
        why: "the home page",
      }],
    }));
    const report = await trialSandbox({
      manifestPath: path, workspace: dir, out, appWaitMs: 2500, screenshot: () => true, log: () => {},
    });
    expect(report.steps.find((s) => s.step === "run")?.ok).toBe(false);
    expect(report.sign_in?.ok).toBe(false);
    expect(report.sign_in?.detail).toMatch(/did not answer/);
    expect(report.summary).toMatch(/not proven: sign-in, home-page/);
    expect(existsSync(join(dir, "minted.txt"))).toBe(false);
  }, 30_000);
});

describe("the configuration scan skips install trees even when they are tracked", () => {
  it("does not read node_modules or .factory after git add -f", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-scan-tracked-"));
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe" });
    writeFileSync(join(root, "app.ts"), "const a = process.env.FROM_APP;\n");
    mkdirSync(join(root, "node_modules", "leftpad"), { recursive: true });
    writeFileSync(join(root, "node_modules", "leftpad", "index.ts"), "const b = process.env.FROM_MODULES;\n");
    mkdirSync(join(root, ".factory"), { recursive: true });
    writeFileSync(join(root, ".factory", "note.ts"), "const c = process.env.FROM_FACTORY;\n");
    execFileSync("git", ["-C", root, "add", "-f", "app.ts", "node_modules/leftpad/index.ts", ".factory/note.ts"], { stdio: "pipe" });
    const names = new Set(scanConfigNames(root).names.keys());
    expect(names.has("FROM_APP")).toBe(true);
    expect(names.has("FROM_MODULES")).toBe(false);
    expect(names.has("FROM_FACTORY")).toBe(false);
  });

  it("still skips those directories on the walk used when there is no git repo", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-scan-walk-skip-"));
    writeFileSync(join(root, "app.ts"), "const a = process.env.WALK_APP;\n");
    mkdirSync(join(root, "node_modules"), { recursive: true });
    writeFileSync(join(root, "node_modules", "x.ts"), "process.env.WALK_MODULES;\n");
    mkdirSync(join(root, ".factory"), { recursive: true });
    writeFileSync(join(root, ".factory", "y.ts"), "process.env.WALK_FACTORY;\n");
    const names = new Set(scanConfigNames(root).names.keys());
    expect(names.has("WALK_APP")).toBe(true);
    expect(names.has("WALK_MODULES")).toBe(false);
    expect(names.has("WALK_FACTORY")).toBe(false);
  });
});

describe("checkRound for every focus, including a writer that left nothing", () => {
  function round(): { dir: string; state: string } {
    const root = mkdtempSync(join(tmpdir(), "bsf-focus-"));
    const dir = join(root, "from");
    const state = join(root, "state");
    mkdirSync(dir);
    mkdirSync(state);
    return { dir, state };
  }

  it("calls an empty folder no-output", () => {
    const { dir } = round();
    const check = checkRound("journeys", dir, { root: dir, saved: [], skippedSignIn: [] });
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.code).toBe("no-output");
      expect(check.problems.join("\n")).toMatch(/left no files/);
    }
  });

  it("calls a missing folder no-output", () => {
    const { dir } = round();
    const missing = join(dir, "gone");
    const check = checkRound("recipe", missing, { root: dir, saved: [journey], skippedSignIn: [] });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.code).toBe("no-output");
  });

  it("refuses installed rules with no patch, and accepts a list that installed none", () => {
    const { dir, state } = round();
    writeFileSync(join(dir, "guardrails.json"), JSON.stringify({
      installed: [{ rule: "no-explicit-any", tool: "eslint", file: ".eslintrc" }],
      skipped: [],
    }));
    const refused = checkRound("standards", dir, { root: dir, saved: [], skippedSignIn: [] });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.problems.join("\n")).toMatch(/guardrails\.patch/);

    writeFileSync(join(dir, "guardrails.json"), JSON.stringify({
      installed: [],
      skipped: [{ rule: "none", why: "this repo has no linter yet" }],
    }));
    const accepted = acceptRound("standards", dir, state, { root: dir, saved: [], skippedSignIn: [] });
    expect(accepted.ok).toBe(true);
    expect(existsSync(join(state, "rules.done"))).toBe(true);
  });

  it("accepts an amendment whose recipe is ready, and does not copy an env file", () => {
    const { dir, state } = round();
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest()));
    mkdirSync(join(dir, "report"));
    writeFileSync(join(dir, "report", "report.json"), JSON.stringify({ schema: "pr-report/2", summary: ["s"], blocks: [] }));
    mkdirSync(join(dir, "stubs"));
    writeFileSync(join(dir, "stubs", ".env"), "SECRET=nope\n");
    writeFileSync(join(dir, "stubs", "ok.txt"), "kept\n");
    const check = acceptRound("amendment", dir, state, { root: dir, saved: [], skippedSignIn: [] });
    expect(check.ok).toBe(true);
    expect(existsSync(join(state, "manifest.json"))).toBe(true);
    expect(existsSync(join(state, "stubs", "ok.txt"))).toBe(true);
    expect(existsSync(join(state, "stubs", ".env"))).toBe(false);
  });

  it("refuses a one-journey round that repeats a saved name, and accepts a new one", () => {
    const { dir, state } = round();
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest({
      commands: { install: "true", build: "true", run: "node server.js", test: "true" },
      dependencies: [{
        name: "billing",
        kind: "other",
        stand_in: "stub",
        probe: { path: "/billing", signed_in: false },
        why: "the billing page",
      }],
    })));
    const added = {
      name: "See home",
      how_a_person_gets_there: "/billing",
      what_proves_it: "the heading Billing",
      signed_in: false,
      how_the_sandbox_tests_it: "open /billing",
      check: "billing",
    };
    writeFileSync(join(dir, "new-journey.json"), JSON.stringify({ schema: "new-journey/1", journey: added }));
    const refused = checkRound("one-journey", dir, { root: dir, saved: [journey], skippedSignIn: [] });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.problems.join("\n")).toMatch(/already on the list/);

    const fresh = { ...added, name: "See billing" };
    writeFileSync(join(dir, "new-journey.json"), JSON.stringify({ schema: "new-journey/1", journey: fresh }));
    const accepted = acceptRound("one-journey", dir, state, { root: dir, saved: [journey], skippedSignIn: [] });
    expect(accepted.ok).toBe(true);
    if (accepted.ok && accepted.journeys !== null) {
      expect(accepted.journeys.journeys.map((j) => j.name)).toEqual(["See home", "See billing"]);
    }
  });

  it("submit stops when the brief is missing, and accepts a good journeys round", () => {
    const { dir } = round();
    const missing = submitRound(dir, dir);
    expect(missing.code).toBe(2);
    writeFileSync(join(dir, "amend.json"), JSON.stringify({ focus: "journeys", journeys: [], skipped_sign_in: [] }));
    writeFileSync(join(dir, "journeys.json"), JSON.stringify({ schema: "journeys/1", journeys: [journey] }));
    const accepted = submitRound(dir, dir);
    expect(accepted.code).toBe(0);
    expect(accepted.lines.join("\n")).toMatch(/accepted/);
  });
});

describe("the same failure twice, and three failures in a row", () => {
  /**
   * One recorded failure.
   *
   * code: the stable word.
   * detail: the full reason.
   * at: an ISO timestamp, unique per call so the store does not collapse them.
   */
  function failure(code: string, detail: string, at: string): Failure {
    return { step: "journeys", code, detail, at, run: null };
  }

  it("stops when the same reason happens twice, and when three different reasons happen in a row", () => {
    let first = noteFailure(emptyRecord("2026-01-01T00:00:00Z"), failure("no-output", "the writer left no files", "2026-01-01T00:00:01Z"));
    expect(first.stop).toBeNull();
    const same = noteFailure(first.record, failure("no-output", "the writer left no files", "2026-01-01T00:00:02Z"));
    expect(same.stop).toBe("same");

    first = noteFailure(emptyRecord("2026-01-01T00:00:00Z"), failure("shape", "a field is missing", "2026-01-01T00:00:01Z"));
    const second = noteFailure(first.record, failure("no-output", "the writer left no files", "2026-01-01T00:00:02Z"));
    expect(second.stop).toBeNull();
    const third = noteFailure(second.record, failure("missing-file", "journeys.json was not written", "2026-01-01T00:00:03Z"));
    expect(third.stop).toBe("limit");
  });
});

describe("finish records no-output, retries once, then stops", { timeout: 30_000 }, () => {
  function git(cwd: string, args: readonly string[]): void {
    const done = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@test", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" });
    if ((done.status ?? 1) !== 0) throw new Error(`git ${args.join(" ")} failed:\n${done.stdout ?? ""}${done.stderr ?? ""}`);
  }

  function worldOf(): { world: SetupWorld; dispatches: string[]; issues: string[]; store: Map<string, unknown> } {
    const root = mkdtempSync(join(tmpdir(), "bsf-empty-"));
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
    const store = new Map<string, unknown>();
    const dispatches: string[] = [];
    const issues: string[] = [];
    let t = 0;
    const world: SetupWorld = {
      root: work,
      temp: join(work, ".tmp"),
      defaultBranch: "main",
      runUrl: "https://example/runs/9",
      git: new Git(work, remote),
      now: () => new Date(Date.UTC(2026, 0, 2, 0, 0, t++)).toISOString(),
      readJson: async <T>(path: string) => (store.has(path) ? (store.get(path) as T) : null),
      updateJson: async (path, step) => {
        const current = store.has(path) ? store.get(path) : null;
        const { next, result } = step(current as never);
        store.set(path, next);
        return result;
      },
      dispatch: async (workflow) => { dispatches.push(workflow); },
      openIssueOnce: async (title) => { if (!issues.includes(title)) issues.push(title); },
      bsf: async () => ({ code: 0, out: `${JSON.stringify({ skipped_sign_in: [] })}\n` }),
      findSetupPull: async () => null,
      createPull: async () => 1,
      updatePull: async () => undefined,
      commentOnPull: async () => undefined,
      say: () => undefined,
      output: () => undefined,
      summary: () => undefined,
    };
    return { world, dispatches, issues, store };
  }

  it("retries an empty round once with the writer's result, then stops on the same miss", async () => {
    const { world, dispatches, issues, store } = worldOf();
    const empty = join(world.root, "no-such-round");
    expect(await finishStep(world, "journeys", empty, "", "success")).toBe(1);
    expect(dispatches).toEqual(["factory-setup-journeys.yml"]);
    const detail = readRecord(store.get(SETUP_RECORD_PATH), "now").last_failure?.detail ?? "";
    expect(detail).toMatch(/left no files/);
    expect(detail).toMatch(/ended as: success/);
    expect(issues).toEqual([]);

    expect(await finishStep(world, "journeys", empty, "", "success")).toBe(2);
    expect(issues).toEqual(["Setup stopped"]);
    expect(readRecord(store.get(SETUP_RECORD_PATH), "now").stage).toBe("stopped");
    expect(dispatches.filter((d) => d === "factory-setup-journeys.yml")).toHaveLength(1);
  }, 30_000);
});

describe("the progress watch", () => {
  it("follows a live run instead of an older failure, and switches when a newer live run appears", () => {
    const old = { databaseId: 10, status: "completed" };
    const live = { databaseId: 11, status: "in_progress" };
    const first = pickRun([old, live], null);
    expect(first.run?.databaseId).toBe(11);
    expect(first.switched).toBe(false);

    const newer = { databaseId: 12, status: "queued" };
    const switched = pickRun([old, live, newer], 11);
    expect(switched.run?.databaseId).toBe(12);
    expect(switched.switched).toBe(true);

    const none = pickRun([old], null);
    expect(none.run).toBeNull();
  });

  it("counts a Setup stopped issue only when it was opened at or after this run", () => {
    const run = { createdAt: "2026-11-28T12:00:00Z" };
    const leftover = [{ title: "Setup stopped", createdAt: "2026-11-01T00:00:00Z" }];
    const fresh = [{ title: "Setup stopped", createdAt: "2026-11-28T12:05:00Z" }];
    expect(stoppedIssueForThisRun(leftover, run)).toBe(false);
    expect(stoppedIssueForThisRun(fresh, run)).toBe(true);
    expect(stoppedIssueForThisRun([{ title: "Something else", createdAt: "2026-11-28T12:05:00Z" }], run)).toBe(false);
    expect(stoppedIssueForThisRun(fresh, { createdAt: "" })).toBe(false);
  });
});

describe("setup workflow graphs", () => {
  const root = repoRoot();
  const dir = join(root, "templates", "workflows");

  it("finish needs only the writer, and the recipe artifact is setup-round-1 as a number", () => {
    const writers: Record<string, { round: number; artifact: string }> = {
      "factory-setup-journeys.yml": { round: 8, artifact: "setup-round-8" },
      "factory-setup-rules.yml": { round: 9, artifact: "setup-round-9" },
      "factory-setup-recipe.yml": { round: 1, artifact: "setup-round-1" },
    };
    for (const [file, expectRound] of Object.entries(writers)) {
      const text = readFileSync(join(dir, file), "utf8");
      const doc = parseYaml(text) as { jobs: Record<string, { needs?: string | string[] }> };
      const needs = doc.jobs["finish"]?.needs;
      expect(needs, file).toEqual(["writer"]);
      expect(text, file).not.toMatch(/finish:[\s\S]*needs: \[writer, writer-budget\]/);
      expect(text, file).toMatch(new RegExp(`^ {6}round: ${expectRound.round}$`, "m"));
      expect(text, file).not.toMatch(new RegExp(`^ {6}round: "${expectRound.round}"$`, "m"));
      expect(text, file).toContain(`name: ${expectRound.artifact}`);
    }
  });
});
