import { describe, expect, it } from "vitest";
import type { GateSummary, ProofMedia } from "@bsf/shared";
import { checksLine, clampSummary, fileSize, groupProof, resultHeadline } from "../lib/result-card";

const gates = (over: Partial<GateSummary> = {}): GateSummary => ({ static: "pass", formal: "pass", prose: "pass", verifier: "pass", ...over });

describe("the finished-work card", () => {
  it("says all four checks passed in one line, not four pills", () => {
    expect(checksLine(gates())).toMatchObject({ tone: "pass", line: "All 4 checks passed." });
  });
  it("counts only the checks that ran, and says how many failed", () => {
    expect(checksLine(gates({ formal: "skip", prose: "skip" })).line).toBe("All 2 checks passed.");
    expect(checksLine(gates({ prose: "fail" }))).toMatchObject({ tone: "fail", line: "1 of 4 checks did not pass." });
  });
  it("says so when nothing ran", () => {
    expect(checksLine(gates({ static: "skip", formal: "skip", prose: "skip", verifier: "skip" }))).toMatchObject({ tone: "none", line: "Checks did not run yet." });
  });

  it("opens with what happened and what to do", () => {
    expect(resultHeadline({ outcome: "passed", pr: 214 }, "pr_open", false)).toBe("Done. PR #214 is ready to review.");
    expect(resultHeadline({ outcome: "passed", pr: 214 }, "merged", false)).toBe("Done and merged. PR #214 is in.");
    expect(resultHeadline({ outcome: "failed", pr: null }, "escalated", false)).toBe("It did not finish.");
    expect(resultHeadline({ outcome: "passed", pr: 1 }, "pr_open", true)).toMatch(/^Paused/);
    expect(resultHeadline({ outcome: "passed", pr: null }, undefined, false)).toBe("Done. Nothing needed changing.");
  });

  it("puts screenshots and recordings in front and folds logs and notes into one row", () => {
    const m = (name: string, kind: ProofMedia["kind"]): ProofMedia => ({ name, kind, path: `p/${name}`, role: "builder" });
    const g = groupProof([m("a.png", "image"), m("b.webm", "video"), m("c.txt", "text"), m("d.json", "json"), m("e.svg", "svg")]);
    expect(g.seen.map((x) => x.name)).toEqual(["a.png", "b.webm", "e.svg"]);
    expect(g.files.map((x) => x.name)).toEqual(["c.txt", "d.json"]);
    expect(groupProof(undefined)).toEqual({ seen: [], files: [] });
  });

  it("never shows 0 B", () => {
    expect(fileSize(0)).toBeNull();
    expect(fileSize(undefined)).toBeNull();
    expect(fileSize(900)).toBe("900 B");
    expect(fileSize(2048)).toBe("2.0 KB");
    expect(fileSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("shows the first few lines of a summary and offers the rest", () => {
    const long = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join("\n");
    const c = clampSummary(long);
    expect(c.short.split("\n")).toHaveLength(4);
    expect(c.more).toBe(true);
    expect(clampSummary("Short one.")).toEqual({ short: "Short one.", more: false });
    expect(clampSummary("a... b").short).toBe("a. b");
  });
  it("cuts a very long single line at a word, not in the middle of one", () => {
    const c = clampSummary(`${"word ".repeat(200)}`);
    expect(c.more).toBe(true);
    expect(c.short.length).toBeLessThanOrEqual(380);
    expect(c.short.endsWith("word")).toBe(true);
  });
});
