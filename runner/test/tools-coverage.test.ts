import { describe, it, expect } from "vitest";
import { uncoveredChanged } from "../src/lib/tools.js";
import { checkCoverage } from "../src/commands/gates.js";

describe("a diff coverage failure says what to test", () => {
  const coverage = { total_pct: 50, by_file: { "b.py": { covered: 1, total: 4 } }, lines: { "a.ts": { 3: 0, 4: 0, 5: 0, 6: 2, 9: 0 } } };

  it("names the changed lines no test runs, most missed first", () => {
    expect(uncoveredChanged(coverage, ["b.py", "a.ts", "README.md"], { "a.ts": new Set([3, 4, 5, 6, 9, 20]) })).toEqual(["a.ts lines 3-5, 9", "b.py (3 of 4 lines)"]);
  });

  it("puts them in the finding the builder is given", () => {
    const current = { schema: "coverage/1" as const, high_pct: 30, floor_pct: 20, tolerance_pts: 1, diff_min_pct: 80, skips: { count: 0, cap: 10 } };
    const v = checkCoverage(current, { diff_pct: 20, total_pct: 40, skips: 0, uncovered: ["a.ts lines 3-5"] });
    expect(v.failures[0]).toBe("diff coverage 20% is below the minimum 80%. No test runs these changed lines: a.ts lines 3-5");
  });
});
