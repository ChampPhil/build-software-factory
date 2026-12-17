import { describe, expect, it } from "vitest";
import type { GateSummary, RunAttempt } from "@bsf/shared";
import {
  buildDashboardRunUrl,
  buildMediaInlineUrl,
  renderDefinitionEditPrBody,
  renderPrBody,
} from "../src/work/pr-body.js";

const PASS_GATES: GateSummary = { static: "pass", formal: "skip", prose: "pass", verifier: "pass" };

const SAMPLE_ATTEMPT: RunAttempt = {
  attempt: 1,
  builder_report: "Added waitlist endpoint and UI form.",
  builder_complete: true,
  gates: PASS_GATES,
  verifier_verdict: "pass",
  verifier_breakdown: "Verified waitlist signup flow end-to-end.",
  media: [
    { name: "waitlist.png", kind: "image", path: "runs/run_1/media/attempt-1-verifier-waitlist.png", role: "verifier" },
    { name: "flow.jsx", kind: "jsx", path: "runs/run_1/media/presenter-flow.jsx", role: "presenter", caption: "Waitlist Flow" },
  ],
  trajectories: {},
  cost_usd: 0.42,
  duration_sec: 95,
};

describe("renderPrBody", () => {
  it("renders a clean passed PR with presenter markdown, Checks table, and footer links (no <details>)", () => {
    const md = renderPrBody({
      repo: "owner/app",
      runId: "run_01ABC",
      pipeline: "product_work",
      outcome: "passed",
      gates: PASS_GATES,
      attempts: [SAMPLE_ATTEMPT],
      durationSec: 125,
      costUsd: 0.42,
      diffStat: { filesChanged: 4, insertions: 120, deletions: 15 },
      presenterMarkdown: "Adds a user cap with waitlist fallback.\n\n- Enforces cap on signup.",
      media: SAMPLE_ATTEMPT.media,
      mediaCommitSha: "abcdef1234567890abcdef1234567890abcdef12",
      chatId: "chat_01XYZ",
      actionsRunId: 987654,
      issue: 149,
    });

    expect(md).toContain("> **Agent status**");
    expect(md).toContain("**Ready for review** — Product work · 1 attempt · 2m 5s · 4 files (`+120` / `-15`)");
    expect(md).toContain("Adds a user cap with waitlist fallback.");
    // Only what really ran: the build, the rules that ran, and the second agent's check. A skipped kind is not listed.
    expect(md).toContain("### What ran");
    expect(md).toContain("| Build | **Done** |");
    expect(md).toContain("| Project checks and rules | **Passed** |");
    expect(md).toContain("| Check | **Passed** |");
    expect(md).not.toContain("Formal");
    expect(md).not.toContain("Independent blind verifier");
    expect(md).toContain("[Full Run, Attempt History & Proof Media](https://buildsoftwarefactory.com/runs/?id=run_01ABC)");
    expect(md).toContain("[Interactive: Waitlist Flow](https://buildsoftwarefactory.com/runs/?id=run_01ABC&artifact=flow.jsx)");
    expect(md).toContain("[Chief of Staff Thread](https://buildsoftwarefactory.com/chat/?id=chat_01XYZ)");
    expect(md).toContain("[GitHub Actions Log](https://github.com/owner/app/actions/runs/987654)");
    expect(md).toContain("Closes #149");
    expect(md).not.toContain("<details>");
  });

  it("renders a prominent WARNING banner for blocked runs and distinguishes Not reached from Skipped", () => {
    const blockedGates: GateSummary = { static: "fail", formal: "skip", prose: "skip", verifier: "skip" };
    const md = renderPrBody({
      repo: "owner/app",
      runId: "run_02BLK",
      pipeline: "conflict",
      outcome: "blocked",
      gates: blockedGates,
      attempts: [SAMPLE_ATTEMPT],
      durationSec: 45,
      costUsd: 0.12,
      blockedReason: "Install hypothesis in .factory/sandbox/sandbox.json.",
      presenterMarkdown: null,
      media: SAMPLE_ATTEMPT.media,
      mediaCommitSha: "abcdef1234567890abcdef1234567890abcdef12",
    });

    expect(md).toContain("> **Agent status**");
    expect(md).toContain("**Action needed before this can pass** — Merge conflict resolution");
    expect(md).toContain("Install hypothesis in .factory/sandbox/sandbox.json.");
    expect(md).toContain("| Project checks and rules | **Failed** |");
    expect(md).toContain("| Check | **Did not run** |");
    expect(md).not.toContain("Not reached");
    expect(md).toContain(buildMediaInlineUrl("owner/app", "abcdef1234567890abcdef1234567890abcdef12", "runs/run_1/media/attempt-1-verifier-waitlist.png"));
    expect(md).toContain(buildDashboardRunUrl("https://buildsoftwarefactory.com", "run_02BLK", "flow.jsx"));
  });

  it("lists a rule kind only when it really ran, and says plainly when a stacked pull request builds on another", () => {
    const base = { repo: "owner/app", runId: "run_03", pipeline: "product_work" as const, attempts: [SAMPLE_ATTEMPT], durationSec: 10, costUsd: 0 };
    const ranNothing = renderPrBody({ ...base, outcome: "passed", gates: PASS_GATES, ran: { static: 0, formal: 0, prose: 0 } });
    expect(ranNothing).not.toContain("Project checks and rules");
    const stacked = renderPrBody({ ...base, outcome: "passed", gates: PASS_GATES, stackedOn: { pr: 12 }, defaultBranch: "main" });
    expect(stacked).toContain("This builds on #12 and will move to main when #12 merges.");
    const paused = renderPrBody({ ...base, outcome: "paused", gates: { static: "skip", formal: "skip", prose: "skip", verifier: "skip" }, pausedSentence: "Claude's usage limit was reached. The factory carries on by itself when it resets (around 3 pm UTC)." });
    expect(paused).toContain("**Paused**");
    expect(paused).toContain("carries on by itself");
    expect(paused).not.toContain("[!CAUTION]");
  });

  it("renders clean Chief of Staff definition edit PRs", () => {
    const md = renderDefinitionEditPrBody({
      repo: "owner/app",
      actor: "ChampPhil",
      summary: "Raise monthly budget cap to $50",
      edits: [{ path: ".factory/definition/factory.json", content: "{\n  \"budget\": 50\n}\n", previous_content: "{}" }],
      autoMerged: true,
      chatId: "chat_123",
    });
    expect(md).toContain("> **Agent status**");
    expect(md).toContain("Applied automatically");
    expect(md).toContain("| `.factory/definition/factory.json` | Updated | 4 lines |");
    expect(md).toContain("[Chief of Staff Thread](https://buildsoftwarefactory.com/chat/?id=chat_123)");
  });
});
