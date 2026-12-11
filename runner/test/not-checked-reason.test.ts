import { describe, expect, it } from "vitest";
import { decide, promiseLineKind, promiseLineReason, promiseOverview, type PromiseAnswer } from "@bsf/shared";
import { failureKind, judged } from "../src/commands/verdict.js";
import { validate } from "../src/lib/schema.js";
import type { StoredReport } from "../src/commands/pr-report.js";

/** A promise left unchecked says why, and one skipped without trying goes back to be tried. */

const P = "A visitor on the waitlist sees the waitlist screen";
const skipped = (over: Record<string, unknown> = {}): PromiseAnswer => ({ promise: P, answer: "not_checked", why: "ok", ...over });

const stored = (answers: PromiseAnswer[]): StoredReport => ({
  role: "verifier", attempt: 1, commit: "abc",
  report: { schema: "pr-report/2", summary: ["x"], blocks: [], answers },
  media_commit: null, media_prefix: "p", inline: {}, problems: [], stored_at: "2026-12-07T00:00:00Z",
});

describe("the report schema", () => {
  const base = { schema: "pr-report/2", summary: ["x"], blocks: [] };
  const check = (a: unknown) => validate("pr-report", { ...base, answers: [a] });
  it("still reads an old stored answer with no reason kind (a role is refused one when it writes it: see agent-check)", () => {
    expect(check({ promise: P, answer: "not_checked", why: "I did not try" }).ok).toBe(true);
  });
  it("refuses a reason kind that is not one of the three", () => {
    expect(check({ promise: P, answer: "not_checked", reason_kind: "lazy", why: "x" }).ok).toBe(false);
  });
  it("refuses not_checked with no sentence", () => {
    expect(check({ promise: P, answer: "not_checked", reason_kind: "not_tried" }).ok).toBe(false);
  });
  it("accepts each kind with a sentence", () => {
    for (const k of ["tried_and_blocked", "not_possible_here", "not_tried"]) expect(check({ promise: P, answer: "not_checked", reason_kind: k, why: "a sentence" }).ok).toBe(true);
  });
});

describe("decide with a not-checked promise", () => {
  it("sends a promise skipped without trying back, in plain words", () => {
    const d = decide({ promises: [P], answers: [skipped({ reason_kind: "not_tried" })] });
    expect(d.verdict).toBe("fail");
    expect(d.failed[0]?.why).toBe(`You left this unchecked without trying: ${P}. Try it, or say what stopped you.`);
    expect(d.needs).toEqual([]);
  });
  it("treats an old answer with no kind the same way", () => {
    expect(decide({ promises: [P], answers: [skipped()] }).verdict).toBe("fail");
  });
  it("leaves a tried or truly impossible one as before: a person decides, no retry", () => {
    for (const k of ["tried_and_blocked", "not_possible_here"]) {
      const d = decide({ promises: [P], answers: [skipped({ reason_kind: k })] });
      expect(d.verdict).toBe("could_not_verify");
      expect(d.failed).toEqual([]);
    }
  });
  it("lets the answer of the role that tried count over one that did not", () => {
    const d = decide({ promises: [P], answers: [skipped({ reason_kind: "not_tried" }), skipped({ reason_kind: "tried_and_blocked", why: "the page gave a 500" })] });
    expect(d.verdict).toBe("could_not_verify");
  });
});

describe("going back to the builder", () => {
  it("is a rejection that uses an attempt, so the retry cap still stops it", () => {
    const out = judged(stored([skipped({ reason_kind: "not_tried" })]), [P], []);
    expect(out.verdict).toBe("fail");
    expect(out.findings[0]?.check).toBe(P);
    expect(out.findings[0]?.observed).toContain("You left this unchecked without trying");
    expect(failureKind(true, out)).toBe("change_rejected");
  });
  it("is a person's to decide when the answer says it tried", () => {
    const out = judged(stored([skipped({ reason_kind: "tried_and_blocked" })]), [P], []);
    expect(failureKind(true, out)).toBe("needs_person");
  });
});

describe("how each kind reads", () => {
  const lines = (a: PromiseAnswer) => promiseOverview([{ role: "verifier", report: { answers: [a] } }]);
  it("writes the label next to the sentence, and the line stays unchecked", () => {
    const want = { tried_and_blocked: "Tried, but blocked", not_possible_here: "Can't be checked here", not_tried: "Not tried" } as const;
    for (const [k, label] of Object.entries(want)) {
      const o = lines(skipped({ reason_kind: k, why: "a sentence" }));
      expect(promiseLineKind(o.details[0]!)).toBe("unchecked");
      expect(promiseLineReason(o.details[0]!)?.label).toBe(label);
      expect(o.notChecked[0]).toContain(`${label}: a sentence`);
    }
  });
  it("reads an old answer as no reason given", () => {
    const o = lines(skipped());
    expect(promiseLineReason(o.details[0]!)?.label).toBe("No reason given");
    expect(promiseLineReason("- [ ] x â€” **Not checked:** old line")?.label).toBe("No reason given");
    expect(promiseLineReason("- [ ] x â€” **Broken:** y")).toBeNull();
  });
});
