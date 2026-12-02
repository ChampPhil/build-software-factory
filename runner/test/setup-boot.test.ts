/**
 * `bsf setup boot` drives one boot from the person's machine and records it
 * from the files the run uploaded; the progress breaker counts those records.
 *
 * The product repo's setup ran 11 boots. Boots 5 to 8 stopped at the same
 * place with differently worded errors, which the identical-error rule never
 * caught. The replay here trips the progress breaker at boot 8.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  autoStage,
  bootDiff,
  bootReading,
  recordLocalBoot,
  runLocalBoot,
  trialReading,
  type BootWorld,
  type Ran,
} from "../src/commands/setup-boot.js";
import { loadLocalSetupState, progressBreaker, runSetupNext, type BootRecord, type BootStage } from "../src/commands/setup-state.js";
import type { TrialReport } from "../src/commands/sandbox.js";

/** A trial report with the given steps and fields. */
function trial(over: Partial<TrialReport> = {}): TrialReport {
  return {
    schema: "sandbox-trial/1", claimed: "renders", reached: "renders", app_url: "http://127.0.0.1:3000/", app_status: 200, screenshot: null, summary: "s",
    steps: [
      { step: "install", command: "i", ok: true, exit: 0, seconds: 1, tail: "" },
      { step: "build", command: "b", ok: true, exit: 0, seconds: 1, tail: "" },
      { step: "seed", command: "s", ok: true, exit: 0, seconds: 1, tail: "" },
      { step: "test", command: "t", ok: true, exit: 0, seconds: 1, tail: "" },
    ],
    phases: [{ name: "install", seconds: 60 }, { name: "build", seconds: 100 }],
    ...over,
  };
}

/** A boot record that got as far as `furthest`. */
function boot(n: number, furthest: BootStage | null, extra: Partial<BootRecord> = {}): BootRecord {
  return { runId: String(n), head: `h${n}`, stage: "boot", furthest, journeysOk: 0, failing: [{ stage: "x", tailHash: `t${n}` }], cancelled: false, at: "2026-12-01T00:00:00Z", ...extra };
}

describe("how far a boot got", () => {
  it("is the furthest stage with every stage before it passed, and lists every failure", () => {
    const failedSeed = trialReading(trial({
      steps: [
        { step: "install", command: "i", ok: true, exit: 0, seconds: 1, tail: "" },
        { step: "build", command: "b", ok: true, exit: 0, seconds: 1, tail: "" },
        { step: "seed", command: "s", ok: false, exit: 1, seconds: 1, tail: "relation users does not exist" },
        { step: "test", command: "t", ok: false, exit: 1, seconds: 1, tail: "2 failed", after_failed: ["seed"] },
      ],
    }));
    expect(failedSeed.furthest).toBe("build");
    expect(failedSeed.failing.map((f) => f.stage)).toEqual(["seed", "test"]);
    expect(trialReading(trial()).furthest).toBe("test");
    expect(trialReading(trial({ sign_in: { ok: false, detail: "timed out" } })).furthest).toBe("run");
  });

  it("stops at --until and does not count the stages after it", () => {
    const r = trialReading(trial({ until: "sign_in", sign_in: { ok: true, detail: "ok" }, steps: trial().steps.filter((s) => s.step !== "test") }));
    expect(r.furthest).toBe("sign_in");
  });

  it("counts walkthrough journeys as progress inside the walkthrough stage", () => {
    const r = bootReading({ trial: trial(), walkthrough: { ok: false, errors: ["journey 'Pay' failed"], report: { journeys: [{ ok: true }, { ok: true }, { ok: false }] } as never }, egressLines: [] }, "boot");
    expect(r).toMatchObject({ furthest: "test", journeysOk: 2 });
    expect(r.failing.map((f) => f.stage)).toEqual(["walkthrough"]);
  });
});

describe("the progress breaker", () => {
  it("replays the product repo's 11 boots and trips at boot 8, then counts again from there", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-replay-"));
    const path: (BootStage | null)[] = [null, "install", "build", "seed", "run", "run", "run", "run", "run", "sign_in", "sign_in"];
    const trippedAt: number[] = [];
    path.forEach((furthest, i) => {
      const r = recordLocalBoot(root, boot(i + 1, furthest), { furthest, journeysOk: 0, failing: [] }, `2026-12-01T00:${String(i).padStart(2, "0")}:00Z`);
      if (r.tripped) trippedAt.push(i + 1);
    });
    expect(trippedAt).toEqual([8]);
    // Boot 8 tripped it; boot 9 made no progress either, but the count starts over.
    const state = loadLocalSetupState(root);
    expect(state.boots).toHaveLength(11);
    expect(state.progressResetAt).toBe(8);
    expect(state.progressTripped).not.toBe(true);
  });

  it("does not count cancelled runs or boots told to stop early", () => {
    const boots = [boot(1, "run"), boot(2, "run", { cancelled: true }), boot(3, "build", { until: "build" }), boot(4, "run"), boot(5, "run")];
    expect(progressBreaker(boots)).toMatchObject({ tripped: false, sinceBest: 2 });
  });

  it("makes setup next name a change of approach, and never a question for the person", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-next-"));
    for (let i = 1; i <= 4; i++) recordLocalBoot(root, boot(i, "seed"), { furthest: "seed", journeysOk: 0, failing: [] }, "2026-12-01T00:00:00Z");
    const raw = JSON.parse(readFileSync(join(root, ".factory/setup-state.json"), "utf8"));
    raw.progressTripped = true;
    raw.completed = Object.fromEntries(["preflight", "user_choices", "anthropic_key", "github_app", "env_review", "assess", "bootstrap_pr"].map((s) => [s, "x"]));
    writeFileSync(join(root, ".factory/setup-state.json"), JSON.stringify(raw));
    const text = runSetupNext(root).lines.join("\n");
    expect(text).toContain("CHANGE OF APPROACH");
    expect(text).toContain("not_exercised");
    expect(text).toContain("do not ask the person");
  });
});

describe("choosing what to dispatch", () => {
  it("dispatches the walkthrough alone only when Stage 1 passed and only the walkthrough workflow changed since", () => {
    const passed = [boot(1, "test", { head: "abc" })];
    expect(autoStage(passed, () => [".github/workflows/factory-setup-walkthrough.md", ".github/workflows/factory-setup-walkthrough.lock.yml"])).toBe("walkthrough");
    expect(autoStage(passed, () => [".factory/sandbox/manifest.json"])).toBe("boot");
    expect(autoStage([boot(1, "seed")], () => [])).toBe("boot");
  });
});

describe("comparing a boot with the last one", () => {
  it("says how far each got, which failures are new or fixed, and which phases moved", () => {
    const prev = { record: { ...boot(1, "seed"), failing: [{ stage: "run", tailHash: "a" }] }, trial: trial() };
    const cur = { record: { ...boot(2, "sign_in"), failing: [{ stage: "probes", tailHash: "b" }] }, trial: trial({ phases: [{ name: "install", seconds: 5 }, { name: "build", seconds: 100 }] }) };
    const lines = bootDiff(prev, cur).join("\n");
    expect(lines).toContain("further than run 1: seed → sign_in");
    expect(lines).toContain("new failure at probes");
    expect(lines).toContain("fixed since: run");
    expect(lines).toContain("install: 60 s → 5 s");
  });
});

/**
 * A world that answers git and gh from a script, and records what was run.
 *
 * root: the repo the boot runs in.
 * over: answers to replace, keyed by the command line's start.
 */
function fakeWorld(root: string, over: Record<string, Ran> = {}): BootWorld & { ran: string[]; out: string[] } {
  const ran: string[] = [];
  const out: string[] = [];
  const ok = (stdout = ""): Ran => ({ status: 0, stdout, stderr: "" });
  let clock = Date.parse("2026-12-01T10:00:00Z");
  return {
    ran,
    out,
    run(cmd, args) {
      const line = `${cmd} ${args.join(" ")}`;
      ran.push(line);
      for (const [k, v] of Object.entries(over)) if (line.startsWith(k)) return v;
      if (line.startsWith("git status")) return ok("");
      if (line.startsWith("git rev-parse --abbrev-ref")) return ok("factory/setup\n");
      if (line.startsWith("git rev-parse")) return ok("abc1234def\n");
      if (line.startsWith("gh run list")) return ok(JSON.stringify([{ databaseId: 77, headSha: "abc1234def", createdAt: "2026-12-01T10:00:05Z" }]));
      if (line.startsWith("gh run view")) return ok(JSON.stringify({ status: "completed", conclusion: "failure" }));
      if (line.startsWith("gh run download")) {
        const dir = args[args.indexOf("--dir") + 1] ?? "";
        mkdirSync(join(dir, "setup-boot-trial"), { recursive: true });
        writeFileSync(join(dir, "setup-boot-trial", "trial.json"), JSON.stringify(trial({ reached: "static", sign_in: { ok: false, detail: "the page never reached /home" } })));
        return ok();
      }
      return ok();
    },
    bsf: (args) => { ran.push(`bsf ${args.join(" ")}`); return ok(); },
    sleep: async () => { clock += 15_000; },
    now: () => new Date(clock),
    log: (l) => out.push(l),
  };
}

describe("bsf setup boot from the person's machine", () => {
  it("refuses a .factory/ with uncommitted changes, and dispatches nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-dirty-"));
    const w = fakeWorld(root, { "git status": { status: 0, stdout: " M .factory/sandbox/manifest.json\n", stderr: "" } });
    expect(await runLocalBoot(root, { stage: "boot" }, w)).toBe(1);
    expect(w.ran.some((l) => l.startsWith("gh workflow run"))).toBe(false);
  });

  it("refuses a branch origin does not have", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-unpushed-"));
    const w = fakeWorld(root, { "git rev-parse origin/": { status: 0, stdout: "0000000\n", stderr: "" } });
    expect(await runLocalBoot(root, { stage: "boot" }, w)).toBe(1);
    expect(w.ran.some((l) => l.startsWith("gh workflow run"))).toBe(false);
  });

  it("checks the recipe, dispatches with the branch as the workflow ref, finds the run, downloads, and records from the files", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-boot-"));
    const w = fakeWorld(root);
    const code = await runLocalBoot(root, { stage: "boot", until: "sign_in", pollMs: 1 }, w);
    expect(code).toBe(1);
    expect(w.ran).toEqual(expect.arrayContaining(["bsf sandbox check", "bsf sandbox secrets --file .factory/sandbox/manifest.json"]));
    expect(w.ran).toContain("gh workflow run factory-setup-boot.yml --ref factory/setup -f ref=factory/setup -f stage=boot -f until=sign_in");
    const state = loadLocalSetupState(root);
    expect(state.boots?.[0]).toMatchObject({ runId: "77", head: "abc1234def", furthest: "run", until: "sign_in" });
    const printed = w.out.join("\n");
    expect(printed).toContain("where the time went");
    expect(printed).toContain("sign-in failed: the page never reached /home");
    expect(printed).toContain("first recorded boot");
  });
});
