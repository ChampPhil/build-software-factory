import { describe, it, expect } from "vitest";
import { classifyBase, baseRedWords } from "../src/commands/base-check.js";

const done = (name: string, conclusion: string) => ({ name, status: "completed", conclusion });
describe("is the base already failing (FEEDBACK_V3 cause 1)", () => {
  it("is red when a check on the base failed, whatever tool made it", () => {
    const r = classifyBase([done("pytest", "failure"), done("lint", "success")]);
    expect(r).toMatchObject({ state: "red", failing: [{ name: "pytest" }] });
  });
  it("says none, not green, when the base reports no checks at all (a repo with no tests or lint)", () => {
    expect(classifyBase([])).toEqual({ state: "none" });
    expect(classifyBase([{ name: "build", status: "in_progress" }])).toEqual({ state: "none" });
  });
  it("a check that failed and then passed again on the same commit is not red (flaky)", () => {
    expect(classifyBase([done("tests", "failure"), done("tests", "success")]).state).toBe("green");
  });
  it("ignores the factory's own per-change checks", () => {
    expect(classifyBase([done("factory/pr-report", "failure"), done("ci", "success")]).state).toBe("green");
  });
  it("counts only checks a push to the base ran, not a run started by hand or on a schedule", () => {
    const suite = (c: ReturnType<typeof done>, id: number) => ({ ...c, check_suite: { id } });
    const checks = [suite(done("ready", "failure"), 7), suite(done("test", "success"), 1), done("other-ci", "success")];
    expect(classifyBase(checks, new Set([7])).state).toBe("green");
    expect(classifyBase(checks).state).toBe("red");
    expect(classifyBase([suite(done("test", "failure"), 1)], new Set([7])).state).toBe("red");
  });
  it("names the failing checks and the way out", () => {
    const w = baseRedWords([{ name: "tests" }]);
    expect(w.reason).toMatch(/base branch already fails a check \(tests\)/);
    expect(w.action).toMatch(/\/build-anyway/);
  });
});
