import { describe, it, expect } from "vitest";
import { verdictCaption, withVerdictCaptions, type PrReport } from "../src/commands/pr-report.js";
import { practiceTitle } from "../src/commands/mine.js";

/**
 * Two things the dashboard reads that the runner has to write in a fixed
 * shape: the PASS:/FAIL: start of a verifier caption, and a practice's short title.
 */

describe("a verifier caption starts with its verdict", () => {
  it("keeps a verdict it already has and gives it the colon", () => {
    expect(verdictCaption("FAIL: the loading screen never appears")).toBe("FAIL: the loading screen never appears");
    expect(verdictCaption("failed - the header is blank")).toBe("FAIL: the header is blank");
    expect(verdictCaption("PASS choosing Sent shows only sent invoices")).toBe("PASS: choosing Sent shows only sent invoices");
  });

  it("calls an acceptance check a pass unless its words say it failed", () => {
    expect(verdictCaption("Acceptance check 1: choosing Sent shows only sent invoices")).toBe("PASS: Acceptance check 1: choosing Sent shows only sent invoices");
    expect(verdictCaption("Acceptance check 2: the total is blank")).toBe("FAIL: Acceptance check 2: the total is blank");
    expect(verdictCaption("Check 3 did not show the toast")).toBe("FAIL: Check 3 did not show the toast");
  });

  it("leaves a side-effect caption as it was", () => {
    expect(verdictCaption("Side effect: GET /api/invoices returned three rows")).toBe("Side effect: GET /api/invoices returned three rows");
  });

  it("marks every file caption in a report and nothing else", () => {
    const report: PrReport = {
      schema: "pr-report/2",
      summary: ["Checked."],
      blocks: [
        { type: "file", file: "a.png", caption: "Acceptance check 1: it works" },
        { type: "diagram", title: "Flow", mermaid: "flowchart LR\n A-->B" },
      ],
    };
    const out = withVerdictCaptions(report);
    expect(out.blocks[0]).toMatchObject({ caption: "PASS: Acceptance check 1: it works" });
    expect(out.blocks[1]).toEqual(report.blocks[1]);
  });
});

describe("a practice's short title", () => {
  it("is the first sentence, without markdown or wrapping quotes", () => {
    expect(practiceTitle('"**Always** run `npm test` before pushing. Then wait."')).toBe("Always run npm test before pushing");
  });

  it("does not end the sentence at a dot inside a file name", () => {
    expect(practiceTitle("Update AGENTS.md when a rule changes")).toBe("Update AGENTS.md when a rule changes");
  });

  it("is cut at 72 characters with an ellipsis, and never empty", () => {
    const long = practiceTitle("word ".repeat(40));
    expect(long.length).toBeLessThanOrEqual(72);
    expect(long.endsWith("…")).toBe(true);
    expect(practiceTitle("   ")).toBe("Untitled practice");
  });
});
