import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTestsGate, missingManifestTests, bothWays, pickWays, testChain, waysDiffer, type TestsGateResult } from "../src/commands/tests-gate.js";
import { closedEnv, RUNTIME_ENV } from "../src/commands/sandbox.js";

const gh = { repo: "o/r" } as never;

describe("the tests gate", () => {
  it("runs the manifest's test command through a shell, as written", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    const r = await runTestsGate({ gh, commit: "abc", existingCheck: null, command: "test -n \"$GREETING\" && echo ok", root, env: { PATH: process.env["PATH"] ?? "", GREETING: "hi" } });
    expect(r.conclusion).toBe("success");
  });

  it("runs it in the closed environment, not the runner's", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    process.env["BSF_LEAK_PROBE"] = "from-the-runner";
    mkdirSync(join(root, ".factory/sandbox"), { recursive: true });
    writeFileSync(join(root, RUNTIME_ENV), "PORT='3000'\n");
    const env = closedEnv(root);
    expect(env?.["PORT"]).toBe("3000");
    expect(env?.["BSF_LEAK_PROBE"]).toBeUndefined();
    const r = await runTestsGate({ gh, commit: "abc", existingCheck: null, command: 'test -z "$BSF_LEAK_PROBE"', root, ...(env === null ? {} : { env }) });
    expect(r.conclusion).toBe("success");
    delete process.env["BSF_LEAK_PROBE"];
  });

  it("has no closed environment where the sandbox was not started", () => {
    expect(closedEnv(mkdtempSync(join(tmpdir(), "tg-")))).toBeNull();
  });

  it("runs a command as written, with no guess from its text about what it selects", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    mkdirSync(join(root, "dir"));
    // The shape that was once refused for looking like a filter: a subshell with a path.
    const sub = await runTestsGate({ gh, commit: "abc", existingCheck: null, command: "(cd dir && echo ok)", root });
    expect(sub.conclusion).toBe("success");
    const filtered = await runTestsGate({ gh, commit: "abc", existingCheck: null, command: "echo pytest -k unit --deselect x", root });
    expect(filtered.conclusion).toBe("success");
  });

  it("says a command that could not start was not run, as opposed to failing", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    const missing = await runTestsGate({ gh, commit: "abc", existingCheck: null, command: "definitely-not-a-command-bsf", root });
    expect(missing.conclusion).toBe("failure");
    expect(missing.cannotRun).toBe(true);
    const failed = await runTestsGate({ gh, commit: "abc", existingCheck: null, command: "exit 1", root });
    expect(failed.cannotRun).toBeUndefined();
  });

  it("does not fail a pull request for a missing manifest until setup has written one", () => {
    const waiting = missingManifestTests(false);
    expect(waiting.conclusion).toBe("neutral");
    expect(waiting.exitCode).toBe(0);
    expect(waiting.summary).toMatch(/default branch/);
    const after = missingManifestTests(true);
    expect(after.conclusion).toBe("failure");
    expect(after.exitCode).toBe(1);
  });
});

const result = (conclusion: TestsGateResult["conclusion"], summary: string, cannotRun = false): TestsGateResult => ({
  conclusion,
  source: "ran_tests",
  summary,
  ...(cannotRun ? { cannotRun: true } : {}),
});
const cmds = (test: string | null, build: string | null = null, coverage: string | null = null) => ({ test, build, coverage });

describe("judging a pull request both ways", () => {
  it("builds the line the gate runs: the build, then the coverage run if there is one, else the tests", () => {
    expect(testChain(cmds("npm test"))).toBe("npm test");
    expect(testChain(cmds("npm test", "npm run build"))).toBe("npm run build && npm test");
    expect(testChain(cmds("npm test", null, "npm run cov"))).toBe("npm run cov");
    expect(testChain(cmds(null))).toBeNull();
  });

  it("sees a change to any of the three commands, and nothing else", () => {
    expect(waysDiffer(cmds("a", "b", "c"), cmds("a", "b", "c"))).toBe(false);
    expect(waysDiffer(cmds("a"), cmds("a2"))).toBe(true);
    expect(waysDiffer(cmds("a"), cmds("a", "build"))).toBe(true);
    expect(waysDiffer(cmds("a"), cmds("a", null, "cov"))).toBe(true);
  });

  it("grades an ordinary pull request with the default branch's command alone", () => {
    const same = pickWays({ usable: true, cmds: cmds("npm test") }, { runs: true, cmds: cmds("npm test") }, true);
    expect(same).toEqual({ onlyNewWay: false, alsoNewWay: false });
  });

  it("runs the new way as well when the pull request changes how tests run", () => {
    const changed = pickWays({ usable: true, cmds: cmds("npm test") }, { runs: true, cmds: cmds("npm run t") }, true);
    expect(changed).toEqual({ onlyNewWay: false, alsoNewWay: true });
  });

  it("uses the pull request's own way only when the default branch has none that can be used", () => {
    expect(pickWays({ usable: false, cmds: cmds(null) }, { runs: true, cmds: cmds("npm test") }, true)).toEqual({ onlyNewWay: true, alsoNewWay: false });
    expect(pickWays({ usable: false, cmds: cmds(null) }, { runs: false, cmds: cmds(null) }, true)).toEqual({ onlyNewWay: false, alsoNewWay: false });
  });

  it("has one copy to read outside Actions, so nothing runs twice", () => {
    expect(pickWays({ usable: true, cmds: cmds("a") }, { runs: true, cmds: cmds("b") }, false)).toEqual({ onlyNewWay: false, alsoNewWay: false });
  });

  it("passes only when both ways pass", () => {
    expect(bothWays(result("success", "old ok"), result("success", "new ok")).conclusion).toBe("success");
    const newBroken = bothWays(result("success", "old ok"), result("failure", "new broke"));
    expect(newBroken.conclusion).toBe("failure");
    expect(newBroken.summary).toMatch(/old way passed but the new way failed/);
    const oldBroken = bothWays(result("failure", "old broke"), result("success", "new ok"));
    expect(oldBroken.conclusion).toBe("failure");
  });

  it("records, and does not fail, an old way that could not start; the new way decides", () => {
    const repaired = bothWays(result("failure", "old missing", true), result("success", "new ok"));
    expect(repaired.conclusion).toBe("success");
    expect(repaired.summary).toMatch(/recorded, not failed/);
    expect(bothWays(result("failure", "old missing", true), result("failure", "new bad")).conclusion).toBe("failure");
    expect(bothWays(null, result("success", "new ok")).conclusion).toBe("success");
  });

  it("does not let the old way's real failure be hidden by a passing new way", () => {
    expect(bothWays(result("failure", "tests failed"), result("success", "new ok")).conclusion).toBe("failure");
  });
});
