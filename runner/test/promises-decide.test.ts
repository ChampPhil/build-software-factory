import { describe, expect, it } from "vitest";
import { decide } from "@bsf/shared";
import { failureKind, judged } from "../src/commands/verdict.js";
import type { StoredReport } from "../src/commands/pr-report.js";

/** Fix 1, Part D: code decides pass or fail from the verifier's answers; the model never just says "pass". */

const report = (role: string, over: Partial<StoredReport["report"]> = {}, rest: Partial<StoredReport> = {}): StoredReport => ({
  role,
  attempt: 1,
  commit: "abc",
  report: { schema: "pr-report/1", summary: ["x"], blocks: [], ...over },
  media_commit: null,
  media_prefix: "p",
  inline: {},
  problems: [],
  stored_at: "2026-12-07T00:00:00Z",
  ...rest,
});

// #120's agreed promises, and PR #130 as it was.
const PROMISES = [
  "When the workspace cap is full, a new sign-up is put on the waitlist instead of getting a workspace",
  "The waitlist screen tells the person they are on the list",
];

describe("decide", () => {
  it("passes only when every promise is fulfilled with evidence", () => {
    const d = decide({
      promises: PROMISES,
      answers: PROMISES.map((p) => ({ promise: p, answer: "fulfilled" as const, evidence: "signed up with the cap full, got the waitlist screen" })),
    });
    expect(d.verdict).toBe("pass");
  });

  it("never passes on a verdict word: no answers is nothing checked", () => {
    expect(decide({ promises: PROMISES }).verdict).toBe("could_not_verify");
    expect(decide({ promises: [], answers: [] }).verdict).toBe("could_not_verify");
  });

  it("does not pass a promise marked done with nothing done or seen", () => {
    const d = decide({ promises: [PROMISES[0]!], answers: [{ promise: PROMISES[0]!, answer: "fulfilled" }] });
    expect(d.verdict).toBe("could_not_verify");
  });

  it("counts a promise the verifier skipped as not checked", () => {
    const d = decide({ promises: PROMISES, answers: [{ promise: PROMISES[0]!, answer: "fulfilled", evidence: "saw it" }] });
    expect(d.verdict).toBe("could_not_verify");
    expect(d.needs[0]).toContain("no answer");
  });

  it("reports #130 as the fixes file says it must", () => {
    const d = decide({
      promises: PROMISES,
      answers: [
        { promise: PROMISES[0]!, answer: "unfulfilled", reason: "a direct sign-up gets a workspace when the cap is full" },
        { promise: PROMISES[1]!, answer: "could_not_check", reason: "there is no cap variable in the sandbox" },
      ],
      obviousErrors: [
        { what: "the waitlist screen is mostly empty", where: "/waitlist" },
        { what: '"401" shows on screen', where: "/waitlist" },
      ],
      weak: [{ file: "recordings/verification.webm", why: "the recording is one still frame" }],
    });
    expect(d.verdict).toBe("fail");
    expect(d.failed.map((f) => f.why)).toEqual(["a direct sign-up gets a workspace when the cap is full", "the waitlist screen is mostly empty", '"401" shows on screen']);
    expect(d.needs[0]).toContain("no cap variable");
  });

  it("does not count proof that shows nothing as evidence", () => {
    const d = decide({
      promises: [PROMISES[1]!],
      answers: [{ promise: PROMISES[1]!, answer: "fulfilled", evidence: "the screen says so", files: ["waitlist.png"] }],
      weak: [{ file: "waitlist.png", why: "waitlist.png is almost all one colour" }],
    });
    expect(d.verdict).toBe("fail");
    expect(d.failed[0]!.why).toContain("shows nothing");
  });

  it("treats a step's \"I didn't do this\" as not done: a retry fails, a need goes to a person", () => {
    const ok = PROMISES.map((p) => ({ promise: p, answer: "fulfilled" as const, evidence: "saw it" }));
    // #120: the builder knew "direct sign-ups skip the cap". Filled in, the run cannot reach ready.
    expect(decide({ promises: PROMISES, answers: ok, notDone: [{ role: "builder", notDone: { what: "direct sign-ups skip the cap", next: "retry" } }] }).verdict).toBe("fail");
    const needs = decide({ promises: PROMISES, answers: ok, notDone: [{ role: "builder", notDone: { what: "set the cap", next: "needs_person", need: "the production cap value" } }] });
    expect(needs.verdict).toBe("could_not_verify");
    expect(needs.needs[0]).toContain("the production cap value");
  });

  it("sends what the verifier itself left undone to a person, never back to the builder", () => {
    const ok = PROMISES.map((p) => ({ promise: p, answer: "fulfilled" as const, evidence: "saw it" }));
    // Live check on 1.0.0: the verifier noted a step it skipped, and three builder attempts could not "fix" it.
    const d = decide({ promises: PROMISES, answers: ok, notDone: [{ role: "verifier", notDone: { what: "did not re-run the unit tests", next: "retry" } }] });
    expect(d.verdict).toBe("could_not_verify");
    expect(d.failed).toEqual([]);
    expect(d.needs[0]).toContain("did not re-run the unit tests");
  });
});

describe("judged", () => {
  it("ignores the verifier's own verdict word and reads the builder's \"I didn't do this\"", () => {
    const verifier = report("verifier", { verdict: "pass", answers: PROMISES.map((p) => ({ promise: p, answer: "fulfilled" as const, evidence: "saw it" })) });
    const builder = report("builder", { not_done: [{ what: "direct sign-ups skip the cap", next: "retry" }] });
    const o = judged(verifier, PROMISES, [builder]);
    expect(o.verdict).toBe("fail");
    expect(o.findings[0]!.observed).toBe("direct sign-ups skip the cap");
  });

  it("sends what only a person can give to the person, not round another verification", () => {
    const verifier = report("verifier", { answers: [{ promise: PROMISES[0]!, answer: "could_not_check", reason: "there is no cap variable in the sandbox" }] });
    const o = judged(verifier, [PROMISES[0]!], []);
    expect(o.verdict).toBe("could_not_verify");
    expect(failureKind(true, o)).toBe("needs_person");
  });
});
