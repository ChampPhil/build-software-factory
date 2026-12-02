/**
 * Starting the sandbox reuses what the last trial produced.
 *
 * The Stage 2 job and every role run installed and built the app again,
 * minutes after Stage 1 had: 230 s of the passing boot's walkthrough job.
 * `bsf sandbox start` now restores install from the command cache.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startSandbox, trialSandbox } from "../src/commands/sandbox.js";
import { StepRunner } from "../src/commands/step-runner.js";
import type { CachedStep } from "../src/commands/command-cache.js";

describe("bsf sandbox start after a trial", () => {
  it.runIf(process.platform !== "win32")("does not run install when the cache holds its effect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-start-"));
    const counter = join(mkdtempSync(join(tmpdir(), "bsf-count-")), "installs");
    const install = `echo run >> ${counter} && mkdir -p deps && echo lib > deps/lib.txt`;
    mkdirSync(join(dir, ".factory/sandbox"), { recursive: true });
    const manifest = {
      schema: "sandbox/1", tier: "build_and_test", tier_reason: null,
      commands: { install, build: "test -f deps/lib.txt", run: null, test: "test -f deps/lib.txt" },
      app_url: null, env: [], services: [], egress: [], stubs: [], dropped: [],
      capabilities: { exercised: ["x"], not_exercised: [] },
      episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
      frozen_at: "2026-12-01T00:00:00Z",
    };
    writeFileSync(join(dir, ".factory/sandbox/manifest.json"), JSON.stringify(manifest));
    const reads = (step: CachedStep): readonly string[] => (step === "install" ? [".factory/sandbox/manifest.json"] : ["deps/lib.txt"]);
    await trialSandbox({ manifestPath: join(dir, ".factory/sandbox/manifest.json"), workspace: dir, out: join(dir, "out/trial.json"), traceReads: reads, log: () => {} });
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(1);

    const runner = new StepRunner(dir, { PATH: process.env["PATH"] ?? "" }, () => {}, reads);
    await startSandbox({ root: dir, workspace: dir, runner, log: () => {} });
    expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(1);
    expect(runner.restored).toEqual(["install"]);
    expect(existsSync(join(dir, "deps/lib.txt"))).toBe(true);
  });
});
