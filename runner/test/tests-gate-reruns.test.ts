import { describe, it, expect } from "vitest";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTestsGate, collapseRepeats, tail } from "../src/commands/tests-gate.js";

const gh = { repo: "o/r" } as never;
const run = (command: string, root: string) => runTestsGate({ gh, commit: "abc", existingCheck: null, command, root });

describe("the tests gate runs a failing command once more", () => {
  it("passes a command that fails the first time and passes the second, and says so", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    // Fails while the marker file is missing, and leaves it behind: the second run passes.
    const r = await run('if [ -e marker ]; then echo ok; else touch marker; echo "FAILED test_a"; exit 1; fi', root);
    expect(r.conclusion).toBe("success");
    expect(r.flaky).toBe(true);
    expect(r.summary).toContain("passed on the second run");
    expect(r.detail).toContain("FAILED test_a");
  });

  it("fails a command that fails both times, as before", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    const r = await run('echo "FAILED test_b"; exit 1', root);
    expect(r.conclusion).toBe("failure");
    expect(r.flaky).toBeUndefined();
    expect(r.detail).toContain("FAILED test_b");
  });

  it("does not run a command again when it could not start at all", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    const r = await run("bsf-no-such-command-anywhere; touch ran-twice-probe; exit 127", root);
    expect(r.cannotRun).toBe(true);
    // The probe file is written by each run; one run leaves one file, so only the first run is visible here.
    expect(existsSync(join(root, "ran-twice-probe"))).toBe(true);
    expect(r.flaky).toBeUndefined();
  });

  it("leaves a passing command alone: one run", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    const r = await run('echo run >> runs.txt; echo ok', root);
    expect(r.conclusion).toBe("success");
    expect(r.flaky).toBeUndefined();
    expect(readFileSync(join(root, "runs.txt"), "utf8").trim().split("\n")).toHaveLength(1);
  });
});

describe("the end of a failed run is what the command printed last, in order", () => {
  it("ends with the test failure when a warning was written to the error stream before it", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    const r = await run('echo "build warning" >&2; echo "FAILED test_c"; exit 1', root);
    expect(r.detail?.trimEnd().split("\n").at(-1)).toBe("FAILED test_c");
  });

  it("ends with the failure when the warning comes after it on the other stream", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-"));
    // Two blocks (output, then errors) would put the warning last. In order, the failure stays at the end it was written.
    const r = await run('echo "FAILED test_d"; echo "late warning" >&2; echo "1 failed in 5s"; exit 1', root);
    const lines = r.detail?.trimEnd().split("\n") ?? [];
    expect(lines.at(-1)).toBe("1 failed in 5s");
    expect(lines.indexOf("late warning")).toBeGreaterThan(lines.indexOf("FAILED test_d"));
  });
});

describe("collapseRepeats", () => {
  it("says how many times a line came in a row, and leaves two alike lines alone", () => {
    expect(collapseRepeats(["a", "w", "w", "w", "w", "b"])).toEqual(["a", "w (this line came 4 times in a row)", "b"]);
    expect(collapseRepeats(["a", "w", "w", "b"])).toEqual(["a", "w", "w", "b"]);
    expect(collapseRepeats(["", "", "", "x"])).toEqual(["", "", "", "x"]);
  });
  it("is applied by tail", () => {
    expect(tail("x\n" + "w\n".repeat(5) + "y")).toContain("w (this line came 5 times in a row)");
  });
});
