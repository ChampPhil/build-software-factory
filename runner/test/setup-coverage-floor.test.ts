/**
 * Tests that setup leaves a coverage floor the repo's own tests can meet.
 *
 * The live setup pull request failed its own coverage gate ("coverage floor
 * is 0% and this repo has tests") because nothing in the automated setup
 * recorded what the boot measured.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { describe, expect, it } from "vitest";
import { zeroFloorWithTests } from "../src/commands/gates.js";
import { coverageAfterSetup } from "../src/commands/setup-pr.js";

/** The coverage file as the installer leaves it. */
const INSTALLED = { schema: "coverage/1", high_pct: 0, floor_pct: 0, tolerance_pts: 1, diff_min_pct: 80, skips: { count: 0, cap: 10 } };

describe("the coverage floor setup leaves", () => {
  it("is the measured total less the tolerance, with the total as the high mark", () => {
    const next = coverageAfterSetup(INSTALLED, 73.4);
    expect(next).toMatchObject({ high_pct: 73.4, floor_pct: 72.4, tolerance_pts: 1, diff_min_pct: 80 });
  });

  it("is a floor the zero-floor check accepts for a repo with tests", () => {
    const next = coverageAfterSetup(INSTALLED, 12) as { floor_pct: number };
    expect(zeroFloorWithTests(INSTALLED.floor_pct, true)).not.toBeNull();
    expect(zeroFloorWithTests(next.floor_pct, true)).toBeNull();
  });

  it("never lowers a floor or a high mark already set", () => {
    const next = coverageAfterSetup({ ...INSTALLED, high_pct: 90, floor_pct: 89 }, 40);
    expect(next).toMatchObject({ high_pct: 90, floor_pct: 89 });
  });

  it("leaves the file alone when nothing was measured", () => {
    expect(coverageAfterSetup(INSTALLED, null)).toBeNull();
    expect(coverageAfterSetup(INSTALLED, 0)).toBeNull();
  });

  it("never goes below zero on a tiny measure", () => {
    expect(coverageAfterSetup(INSTALLED, 0.4)).toMatchObject({ high_pct: 0.4, floor_pct: 0 });
  });

  it("falls back to a one point tolerance when the file has none", () => {
    const { tolerance_pts: _gone, ...rest } = INSTALLED;
    expect(coverageAfterSetup(rest, 50)).toMatchObject({ floor_pct: 49 });
  });
});
