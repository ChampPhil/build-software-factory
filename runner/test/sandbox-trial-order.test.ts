/**
 * Tests the order a boot runs the recipe's commands in.
 *
 * The live boot of a database-backed app failed because the tests ran before
 * the seed: the suite needed the migrated tables, the seed never ran, and
 * sign-in then failed too. The order is install, build, seed, then the suite.
 * When the recipe also has a run command and a URL, the process is heard
 * after the seed and before the suite, then stopped so the tests can bind
 * the same port.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trialSandbox } from "../src/commands/sandbox.js";

/**
 * A checkout and recipe whose test passes only when the seed already ran.
 *
 * over: fields of `commands` to replace.
 * Returns the folder, which holds the recipe as `candidate.json`.
 */
function recipe(over: Record<string, string | null>, top: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "bsf-order-"));
  const m = {
    schema: "sandbox/1", tier: "build_and_test", tier_reason: null,
    commands: {
      install: "true",
      build: "test -f candidate.json",
      run: null,
      // The suite needs the tables the seed creates.
      test: "test -f seeded.flag && test -f candidate.json",
      seed: "touch seeded.flag",
      ...over,
    },
    app_url: null, env: [], services: [], egress: [], stubs: [], dropped: [],
    capabilities: { exercised: ["x"], not_exercised: [] },
    episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
    frozen_at: "2026-11-28T00:00:00Z",
    ...top,
  };
  writeFileSync(join(dir, "candidate.json"), JSON.stringify(m));
  return dir;
}

describe("the order a boot runs the recipe in", () => {
  it("seeds before the tests, so a suite that needs the database passes", async () => {
    const dir = recipe({});
    const t = await trialSandbox({ manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "trial.json"), log: () => {} });
    expect(t.steps.map((s) => [s.step, s.ok])).toEqual([
      ["install", true], ["build", true], ["seed", true], ["test", true], ["control", true],
    ]);
    expect(t.reached).toBe("build_and_test");
  });

  it("stops at a failed seed and says so, without running tests that cannot pass", async () => {
    const dir = recipe({ seed: "exit 7" });
    const t = await trialSandbox({ manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "trial.json"), log: () => {} });
    const names = t.steps.map((s) => s.step);
    expect(names).toContain("seed");
    expect(names).not.toContain("test");
    expect(t.steps.find((s) => s.step === "seed")).toMatchObject({ ok: false, exit: 7 });
    expect(t.reached).toBe("static");
  });

  it("seeds again before coverage, so a suite that changes its rows still measures", async () => {
    // The test consumes the draft the seed makes, as a test that sends a draft
    // does. Without a second seed the coverage run starts with no draft.
    const dir = recipe({
      seed: "echo draft > draft.txt",
      test: "test -f draft.txt && rm draft.txt",
      coverage: "test -f draft.txt && rm draft.txt && mkdir -p coverage && printf 'SF:a.ts\\nDA:1,1\\nLF:1\\nLH:1\\nend_of_record\\n' > coverage/lcov.info",
    }, { coverage_report: { path: "coverage/lcov.info", format: "lcov" } });
    const t = await trialSandbox({ manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "trial.json"), log: () => {} });
    expect(t.steps.find((s) => s.step === "test")).toMatchObject({ ok: true });
    expect(t.checks?.find((c) => c.kind === "coverage")).toMatchObject({ ok: true, total_pct: 100 });
  });

  it("still tests a recipe that has no seed", async () => {
    const dir = recipe({ seed: null, test: "test -f candidate.json" });
    const t = await trialSandbox({ manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "trial.json"), log: () => {} });
    expect(t.steps.map((s) => s.step)).toEqual(["install", "build", "test", "control"]);
  });

  it("hears the process after the seed and before the suite, then lets the suite bind that port", async () => {
    const port = 44922;
    const dir = recipe({
      seed: "touch seeded.flag",
      run: `node -e "require('http').createServer((q,r)=>{r.writeHead(200);r.end('ok')}).listen(${port},'127.0.0.1')"`,
      test: `node -e "fetch('http://127.0.0.1:${port}/').then(()=>process.exit(1)).catch(()=>process.exit(0))"`,
    }, { app_url: `http://127.0.0.1:${port}/` });
    const t = await trialSandbox({
      manifestPath: join(dir, "candidate.json"),
      workspace: dir,
      out: join(dir, "trial.json"),
      appWaitMs: 8000,
      screenshot: () => true,
      log: () => {},
    });
    const names = t.steps.map((s) => s.step);
    expect(names.indexOf("seed")).toBeLessThan(names.indexOf("run"));
    expect(names.indexOf("run")).toBeLessThan(names.indexOf("test"));
    expect(t.steps.find((s) => s.step === "run")).toMatchObject({ ok: true });
    expect(t.steps.find((s) => s.step === "test")).toMatchObject({ ok: true });
  });
});
