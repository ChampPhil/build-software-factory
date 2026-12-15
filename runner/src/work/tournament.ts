import type { GateSummary } from "@bsf/shared";

export interface TournamentCandidateOutcome {
  readonly candidate: "A" | "B";
  readonly sha: string;
  readonly worktreeDir: string;
  readonly changedFiles: readonly string[];
  readonly diffStat: string;
  readonly diffExcerpt: string;
  readonly deterministicPassed: boolean;
  readonly gates: GateSummary;
  readonly failureSummary: string;
  readonly builderReport: string;
  readonly builderComplete: boolean;
  readonly spentUsd: number;
  readonly trajectoryPath: string;
  readonly sessionId: string | null;
}

export interface TournamentSelection {
  readonly mode: "single_winner" | "judge_both" | "both_failed";
  readonly selected: TournamentCandidateOutcome;
  readonly other: TournamentCandidateOutcome;
  readonly reason: string;
}

function gateScore(g: GateSummary): number {
  const score = (v: GateSummary[keyof GateSummary]): number => (v === "pass" ? 2 : v === "skip" ? 1 : 0);
  return score(g.static) + score(g.formal) + score(g.prose);
}

/**
 * Decide how to proceed after deterministic gates finish on both Tournament candidates.
 */
export function selectTournamentOutcome(
  candA: TournamentCandidateOutcome,
  candB: TournamentCandidateOutcome,
): TournamentSelection {
  if (candA.deterministicPassed && !candB.deterministicPassed) {
    return {
      mode: "single_winner",
      selected: candA,
      other: candB,
      reason: "Candidate A passed all deterministic gates while Candidate B failed.",
    };
  }
  if (candB.deterministicPassed && !candA.deterministicPassed) {
    return {
      mode: "single_winner",
      selected: candB,
      other: candA,
      reason: "Candidate B passed all deterministic gates while Candidate A failed.",
    };
  }
  if (candA.deterministicPassed && candB.deterministicPassed) {
    return {
      mode: "judge_both",
      selected: candA,
      other: candB,
      reason: "Both Candidate A and Candidate B passed deterministic gates; Blind Verifier will compare and pick the winner.",
    };
  }
  const aWinsTie = gateScore(candA.gates) >= gateScore(candB.gates);
  return {
    mode: "both_failed",
    selected: aWinsTie ? candA : candB,
    other: aWinsTie ? candB : candA,
    reason: "Both candidates failed deterministic gates; carrying forward the stronger candidate's feedback to the next attempt.",
  };
}

export function buildTournamentVerifierSection(
  candA: TournamentCandidateOutcome,
  candB: TournamentCandidateOutcome,
): string {
  return [
    "## Tournament Mode — Compare Candidate A vs Candidate B",
    "Two independent builders solved this spec and both passed all deterministic gates.",
    `Your current checkout is **Candidate A** (\`${candA.worktreeDir}\`). **Candidate B** is checked out at \`${candB.worktreeDir}\`.`,
    "Inspect and verify both solutions against the spec, then include `\"winner\": \"A\"` or `\"winner\": \"B\"` in `$BSF_OUT_DIR/result.json` explaining why the winning candidate is cleaner, safer, or more complete.",
    "",
    "### Candidate A Diff Summary",
    "```",
    candA.diffStat || "(no diff stat)",
    "```",
    "```diff",
    candA.diffExcerpt.slice(0, 6000),
    "```",
    "",
    "### Candidate B Diff Summary",
    "```",
    candB.diffStat || "(no diff stat)",
    "```",
    "```diff",
    candB.diffExcerpt.slice(0, 6000),
    "```",
  ].join("\n");
}
