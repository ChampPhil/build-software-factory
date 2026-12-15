import { describe, expect, it } from "vitest";
import {
  buildTournamentVerifierSection,
  selectTournamentOutcome,
  type TournamentCandidateOutcome,
} from "../src/work/tournament.js";

function makeCand(
  candidate: "A" | "B",
  overrides: Partial<TournamentCandidateOutcome> = {},
): TournamentCandidateOutcome {
  return {
    candidate,
    sha: candidate === "A" ? "aaaa1111" : "bbbb2222",
    worktreeDir: `/tmp/wt-${candidate}`,
    changedFiles: ["src/index.ts"],
    diffStat: "1 file changed, 10 insertions(+)",
    diffExcerpt: `+ // candidate ${candidate}`,
    deterministicPassed: true,
    gates: { static: "pass", formal: "skip", prose: "skip", verifier: "skip" },
    failureSummary: "",
    builderReport: `Candidate ${candidate} complete`,
    builderComplete: true,
    spentUsd: 0.4,
    trajectoryPath: `runs/r1/trajectories/builder-${candidate}.jsonl.gz`,
    sessionId: `sess_${candidate}`,
    ...overrides,
  };
}

describe("2x Tournament candidate selection", () => {
  it("picks Candidate B automatically when A fails deterministic gates and B passes", () => {
    const a = makeCand("A", { deterministicPassed: false, gates: { static: "fail", formal: "skip", prose: "skip", verifier: "skip" }, failureSummary: "lint failed" });
    const b = makeCand("B", { deterministicPassed: true });
    const res = selectTournamentOutcome(a, b);
    expect(res.mode).toBe("single_winner");
    expect(res.selected.candidate).toBe("B");
  });

  it("sends both passing candidates to the Blind Verifier with a structured comparison section", () => {
    const a = makeCand("A");
    const b = makeCand("B");
    const res = selectTournamentOutcome(a, b);
    expect(res.mode).toBe("judge_both");
    const section = buildTournamentVerifierSection(a, b);
    expect(section).toContain("Candidate A");
    expect(section).toContain("Candidate B");
    expect(section).toContain('"winner": "A"');
  });

  it("carries forward the stronger candidate when both fail deterministic gates", () => {
    const a = makeCand("A", { deterministicPassed: false, gates: { static: "fail", formal: "skip", prose: "skip", verifier: "skip" } });
    const b = makeCand("B", { deterministicPassed: false, gates: { static: "pass", formal: "fail", prose: "skip", verifier: "skip" } });
    const res = selectTournamentOutcome(a, b);
    expect(res.mode).toBe("both_failed");
    expect(res.selected.candidate).toBe("B");
  });
});
