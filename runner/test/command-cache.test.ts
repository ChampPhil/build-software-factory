/**
 * A repeated trial skips a command whose reads and writes did not change.
 *
 * The read set is supplied here, the way a trace of the process would supply
 * it. Install and build read the recipe. The seed reads only its own script.
 * Editing that script reruns the seed and not the install.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { trialSandbox } from "../src/commands/sandbox.js";
import type { CachedStep } from "../src/commands/command-cache.js";

describe("a command whose files did not change", () => {
  it("skips install and build when only the seed script changed, and restores a missing output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-cache-"));
    const manifest = {
      schema: "sandbox/1", tier: "build_and_test", tier_reason: null,
      commands: { install: "true", build: "true", run: null, test: "test -f out.txt", seed: "bash seed.sh" },
      app_url: null, env: [], services: [], egress: [], stubs: [], dropped: [],
      capabilities: { exercised: ["x"], not_exercised: [] },
      episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
      frozen_at: "2026-11-30T00:00:00Z",
    };
    writeFileSync(join(dir, "candidate.json"), JSON.stringify(manifest));
    writeFileSync(join(dir, "seed.sh"), "echo one > out.txt\n");
    const traceReads = (step: CachedStep): readonly string[] =>
      step === "seed" ? ["seed.sh"] : step === "test" ? ["out.txt"] : ["candidate.json"];
    const once = () => trialSandbox({
      manifestPath: join(dir, "candidate.json"),
      workspace: dir,
      out: join(dir, "trial.json"),
      traceReads,
      log: () => {},
    });

    const first = await once();
    expect(first.steps.find((s) => s.step === "seed")?.ok).toBe(true);
    expect(readFileSync(join(dir, "out.txt"), "utf8")).toContain("one");

    rmSync(join(dir, "out.txt"));
    const restored = await once();
    expect(restored.steps.find((s) => s.step === "install")?.tail).toContain("skipped");
    expect(restored.steps.find((s) => s.step === "seed")?.tail).toContain("skipped");
    expect(readFileSync(join(dir, "out.txt"), "utf8")).toContain("one");

    writeFileSync(join(dir, "seed.sh"), "echo two > out.txt\n");
    const edited = await once();
    expect(edited.steps.find((s) => s.step === "install")?.tail).toContain("skipped");
    expect(edited.steps.find((s) => s.step === "build")?.tail).toContain("skipped");
    expect(edited.steps.find((s) => s.step === "seed")?.tail).not.toContain("skipped");
    expect(readFileSync(join(dir, "out.txt"), "utf8")).toContain("two");
  });
});
