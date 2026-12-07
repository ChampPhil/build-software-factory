import { describe, expect, it } from "vitest";
import { belowPromotionBar, enforcedOutright, guardrailTitle, needsReview, sourceCaption, sourceSentence } from "../lib/guardrails";
import { failedAttempts, hardeningOutcomes, paceSentence } from "../lib/spend";

type C = Parameters<typeof belowPromotionBar>[0] & { proposed_fix: "context" | "static_rule" | "verification" | "api_change" };
const cand = (over: Partial<C> = {}): C => ({ problem_class: "Always use apiClient instead of fetch in src/api.", sources: [{ kind: "review_comment", quote: "Please always use apiClient instead of fetch in src/api/." }], occurrences: 3, proposed_fix: "static_rule", ...over });

describe("the rule leads, the person's words are its source", () => {
  it("shows the rule, not the quote, when the record has one", () => {
    const c = cand({ problem_class: "this is jargon", sources: [{ kind: "agent_chat", quote: "this is jargon", at: "2026-12-01T09:00:00Z" }] });
    expect(guardrailTitle({ ...c, rule: "Plain English in anything a person reads" })).toBe("Plain English in anything a person reads.");
    expect(guardrailTitle({ ...c, rule: "  " })).not.toBe("");
    expect(sourceCaption(c)).toBe("from your chat on Dec 1");
  });
  it("says where other kinds of rule came from, and nothing when it cannot", () => {
    expect(sourceCaption({ sources: [{ kind: "review_comment", pr: 52 }] })).toBe("from a review comment on pull request 52");
    expect(sourceCaption({ sources: [{ kind: "revert" }], first_seen: "2026-11-30T00:00:00Z" })).toBe("from a change that was undone on Nov 30");
    expect(sourceCaption({ sources: [{ kind: "prose_rule" }] })).toBe("from a rule written in the repository");
    expect(sourceCaption({ sources: [] })).toBeNull();
    expect(sourceCaption({ sources: [{ kind: "mystery" }] })).toBeNull();
  });
});

describe("guardrail rows", () => {
  it("never shows a cut-off fragment as a title", () => {
    expect(guardrailTitle(cand({ problem_class: "must reflect **real** tenant data and" }))).toBe("Static check from 3 remarks");
    expect(guardrailTitle(cand({ problem_class: "and the", occurrences: 1, proposed_fix: "context" }))).toBe("Written practice from one remark");
    expect(guardrailTitle(cand())).toBe("Always use apiClient instead of fetch in src/api.");
    expect(guardrailTitle(cand({ problem_class: "x ".repeat(100) }))).toMatch(/^Static check/);
  });
  it("shows the source sentence whole, masked, or not at all", () => {
    expect(sourceSentence(cand())).toBe("Please always use apiClient instead of fetch in src/api/.");
    expect(sourceSentence(cand({ sources: [{ kind: "x", quote: "this is shit and you must never do that again." }] }))).toContain("s***");
    expect(sourceSentence(cand({ sources: [{ kind: "x", quote: "use the" }] }))).toBeNull();
    expect(sourceSentence(cand({ sources: [{ kind: "x" }] }))).toBeNull();
    const long = `Always run the formatter before committing. ${"More detail follows here. ".repeat(20)}`;
    expect(sourceSentence(cand({ sources: [{ kind: "x", quote: long }] }))).toBe("Always run the formatter before committing.");
  });
  it("states per row whether it is enforced outright", () => {
    expect(enforcedOutright({ proposed_fix: "static_rule" })).toBe(true);
    expect(enforcedOutright({ proposed_fix: "api_change" })).toBe(true);
    expect(enforcedOutright({ proposed_fix: "context" })).toBe(false);
  });
});

describe("the promotion bar for the review list", () => {
  it("passes an instruction that is specific, scoped and repeated", () => {
    expect(belowPromotionBar(cand())).toEqual([]);
    expect(needsReview(cand())).toBe(false);
  });
  it("names what a weak one lacks, and treats missing data as needing review", () => {
    const weak = cand({ problem_class: "that looks off?", sources: [], occurrences: 1 });
    expect(belowPromotionBar(weak)).toEqual(["instruction", "specific", "scoped", "repeated"]);
    expect(belowPromotionBar(weak, true)).not.toContain("repeated");
    expect(needsReview(cand({ sources: [], problem_class: "" }))).toBe(true);
  });
});

describe("spend wording", () => {
  it("says when the budget runs out and what happens", () => {
    expect(paceSentence(true, 14, "$82.00")).toBe("At this pace the budget runs out around day 14, and runs stop until the next month.");
    expect(paceSentence(false, null, "$20.00")).toBe("At this pace the month ends near $20.00.");
  });
  it("finds the failed attempts that explain the pace, costliest first", () => {
    const f = failedAttempts([{ id: "a", outcome: "failed", cost_usd: 1 }, { id: "b", outcome: "merged", cost_usd: 9 }, { id: "c", outcome: "stalled", cost_usd: 3 }, { id: "d", outcome: "failed", cost_usd: 2.26 }, { id: "e", outcome: "failed", cost_usd: 0 }], 2);
    expect(f.top.map((r) => r.id)).toEqual(["c", "d"]);
    expect(f.count).toBe(3);
    expect(f.lostUsd).toBe(6.26);
  });
  it("puts each hardening item's outcome next to its cost", () => {
    const o = hardeningOutcomes([
      { id: "r1", work_item: "w1", pipeline: "hardening", outcome: "merged", cost_usd: 0.5, pr: 9 },
      { id: "r2", work_item: "w2", pipeline: "hardening", outcome: "failed", cost_usd: 0.49 },
      { id: "r3", work_item: "w3", pipeline: "product_work", outcome: "merged", cost_usd: 2 },
    ] as never);
    expect(o.map((x) => [x.id, x.outcome])).toEqual([["r1", "merged in #9"], ["r2", "failed, no change merged"]]);
  });
});
