import { describe, expect, it } from "vitest";
import { failureExcerpt } from "../src/lib/failure-excerpt.js";

describe("what a failed check shows", () => {
  it("shows the end of a long test run, where the failing names are, not the dots at the start", () => {
    const out = `${".".repeat(70)} [ 7%]\n`.repeat(40) + "FAILED tests/test_a.py::test_one - AssertionError\n1 failed, 399 passed";
    const shown = failureExcerpt({ stdout: out, stderr: "" }, 300);
    expect(shown).toContain("FAILED tests/test_a.py::test_one");
    expect(shown).toContain("1 failed, 399 passed");
    expect(shown.startsWith("…\n")).toBe(true);
    expect(shown.length).toBeLessThan(320);
  });
  it("keeps short output whole, with both streams", () => {
    expect(failureExcerpt({ stdout: "out", stderr: "err" }, 300)).toBe("out\nerr");
    expect(failureExcerpt({ stdout: "", stderr: "" }, 300)).toBe("");
  });
  it("opens at a whole line", () => {
    const shown = failureExcerpt({ stdout: `aaaa bbbb\ncccc dddd\neeee ffff`, stderr: "" }, 22);
    expect(shown).toBe("…\ncccc dddd\neeee ffff");
  });
});
