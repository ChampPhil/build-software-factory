import { describe, expect, it } from "vitest";
import { GUARDRAIL_CHECK_PREFIX, contradictions, decide, promiseOverview, unexplainedEvidence, type PromiseAnswer } from "@bsf/shared";
import { failureKind, judged } from "../src/commands/verdict.js";
import type { StoredReport } from "../src/commands/pr-report.js";

/** Code decides pass or fail from the answers and the problems; the model never just says "pass", and no role is treated differently. */

const report = (role: string, over: Partial<StoredReport["report"]> = {}, rest: Partial<StoredReport> = {}): StoredReport => ({
  role,
  attempt: 1,
  commit: "abc",
  report: { schema: "pr-report/2", summary: ["x"], blocks: [], ...over },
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

const holds = (promise: string, seen: "directly" | "tests" = "directly"): PromiseAnswer => ({ promise, answer: "holds", seen, evidence: "signed up with the cap full, got the waitlist screen" });

describe("decide", () => {
  it("passes only when every promise holds with evidence", () => {
    expect(decide({ promises: PROMISES, answers: PROMISES.map((p) => holds(p)) }).verdict).toBe("pass");
  });

  it("never passes on a verdict word: no answers is nothing checked", () => {
    expect(decide({ promises: PROMISES }).verdict).toBe("could_not_verify");
    expect(decide({ promises: [], answers: [] }).verdict).toBe("could_not_verify");
  });

  it("does not pass a promise that holds with nothing done or seen", () => {
    const d = decide({ promises: [PROMISES[0]!], answers: [{ promise: PROMISES[0]!, answer: "holds", seen: "tests", evidence: " " }] });
    expect(d.verdict).toBe("could_not_verify");
  });

  it("counts a promise nobody answered as not checked", () => {
    const d = decide({ promises: PROMISES, answers: [holds(PROMISES[0]!)] });
    expect(d.verdict).toBe("could_not_verify");
    expect(d.needs[0]).toContain("nobody answered");
  });

  it("broken fails with its why; not_checked needs a person with its why", () => {
    const d = decide({
      promises: PROMISES,
      answers: [
        { promise: PROMISES[0]!, answer: "broken", why: "a direct sign-up gets a workspace when the cap is full", files: ["a.png"] },
        { promise: PROMISES[1]!, answer: "not_checked", why: "there is no cap variable in the sandbox" },
      ],
    });
    expect(d.verdict).toBe("fail");
    expect(d.failed).toEqual([{ what: PROMISES[0], why: "a direct sign-up gets a workspace when the cap is full", files: ["a.png"] }]);
    expect(d.needs[0]).toContain("no cap variable");
  });

  it("only not_checked answers make it could_not_verify", () => {
    const d = decide({ promises: [PROMISES[0]!], answers: [{ promise: PROMISES[0]!, answer: "not_checked", why: "no cap variable" }] });
    expect(d.verdict).toBe("could_not_verify");
    expect(d.failed).toEqual([]);
  });

  it("reports #130: a broken promise and a blocking problem both fail, with where, expected and observed", () => {
    const d = decide({
      promises: PROMISES,
      answers: [
        { promise: PROMISES[0]!, answer: "broken", why: "a direct sign-up gets a workspace when the cap is full" },
        { promise: PROMISES[1]!, answer: "not_checked", why: "there is no cap variable in the sandbox" },
      ],
      problems: [
        { role: "verifier", problem: { what: "the waitlist screen is mostly empty", where: "/waitlist", expected: "a message", observed: "a blank page", blocks: true, next: "retry" } },
      ],
      weak: [{ file: "recordings/verification.webm", why: "the recording is one still frame" }],
    });
    expect(d.verdict).toBe("fail");
    expect(d.failed.map((f) => f.what)).toEqual([PROMISES[0], "the waitlist screen is mostly empty"]);
    expect(d.failed[1]).toMatchObject({ where: "/waitlist", expected: "a message", observed: "a blank page" });
    expect(d.needs[0]).toContain("no cap variable");
  });

  it("does not count proof that shows nothing as evidence", () => {
    const d = decide({
      promises: [PROMISES[1]!],
      answers: [{ promise: PROMISES[1]!, answer: "holds", seen: "directly", evidence: "the screen says so", files: ["waitlist.png"] }],
      weak: [{ file: "waitlist.png", why: "waitlist.png is almost all one colour" }],
    });
    expect(d.verdict).toBe("fail");
    expect(d.failed[0]!.why).toContain("shows nothing");
  });

  const ok = PROMISES.map((p) => holds(p));

  it("a blocking problem a retry can fix fails; one that needs a person goes to a person; one that does not block is only shown", () => {
    expect(decide({ promises: PROMISES, answers: ok, problems: [{ role: "builder", problem: { what: "direct sign-ups skip the cap", blocks: true, next: "retry" } }] }).verdict).toBe("fail");
    const needs = decide({
      promises: PROMISES,
      answers: ok,
      problems: [{ role: "builder", problem: { what: "set the cap", blocks: true, next: "needs_person", need: "the production cap value" } }],
    });
    expect(needs.verdict).toBe("could_not_verify");
    expect(needs.needs[0]).toContain("the production cap value");
    const note = decide({ promises: PROMISES, answers: ok, problems: [{ role: "builder", problem: { what: "the old page is slow", blocks: false, next: "retry" } }] });
    expect(note.verdict).toBe("pass");
  });

  it("treats every role the same: the verifier's blocking retry problem fails like the builder's", () => {
    const problem = { what: "did not re-run the unit tests", blocks: true, next: "retry" as const };
    for (const role of ["verifier", "builder", "hardener", "anyone"]) {
      expect(decide({ promises: PROMISES, answers: ok, problems: [{ role, problem }] }).verdict).toBe("fail");
    }
  });

  it("the worst answer counts when two roles answer the same promise", () => {
    const d = decide({ promises: [PROMISES[0]!], answers: [holds(PROMISES[0]!), { promise: PROMISES[0]!, answer: "broken", why: "it is not" }] });
    expect(d.verdict).toBe("fail");
  });
});

describe("contradictions and unexplained evidence", () => {
  it("finds a promise answered holds that a blocking problem names", () => {
    const answers = [holds(PROMISES[0]!)];
    expect(contradictions(answers, [{ what: "x", promise: PROMISES[0]!, blocks: true, next: "retry" }])).toEqual([PROMISES[0]]);
    expect(contradictions(answers, [{ what: "x", promise: PROMISES[0]!, blocks: false, next: "retry" }])).toEqual([]);
  });

  it("counts evidence recorded as not holding as a blocking problem, unless a broken answer or a problem names the file", () => {
    const a = [{ file: "x.png", line: "the page is blank", route: "/x" }];
    expect(unexplainedEvidence(a, [], [])).toHaveLength(1);
    expect(unexplainedEvidence(a, [{ promise: "p", answer: "broken", why: "w", files: ["x.png"] }], [])).toEqual([]);
    expect(unexplainedEvidence(a, [], [{ what: "w", files: ["x.png"], blocks: false, next: "retry" }])).toEqual([]);
  });
});

describe("promiseOverview", () => {
  it("lists failed and not-checked items, and counts how the holding ones were seen", () => {
    const o = promiseOverview([
      {
        role: "verifier",
        report: {
          answers: [holds("a"), holds("b", "tests"), { promise: "c", answer: "broken", why: "nope" }, { promise: "d", answer: "not_checked", why: "no sandbox" }],
          problems: [{ what: "cap skipped", blocks: true, next: "retry" }],
        },
      },
    ]);
    expect(o.count).toBe("2 of 4 promises hold: 1 observed directly, 1 from tests only");
    expect(o.failed).toEqual(["c — nope", "cap skipped"]);
    expect(o.notChecked).toEqual(["d — no sandbox"]);
    expect(o.details).toHaveLength(5);
  });
});

describe("guardrail checks in the overview", () => {
  const g1 = `${GUARDRAIL_CHECK_PREFIX}Sign-up works. Do: open it. Then this must be true: it welcomes.`;
  const g2 = `${GUARDRAIL_CHECK_PREFIX}Export works. Do: export. Then this must be true: a file.`;

  it("counts them as their own list and keeps them out of the promise count", () => {
    const o = promiseOverview([{ role: "verifier", report: { answers: [holds("a"), holds(g1), { promise: g2, answer: "broken", why: "no file" }] } }]);
    expect(o.count).toBe("1 of 1 promise holds: 1 observed directly, 0 from tests only");
    expect(o.guardrailCount).toBe("Guardrail checks: 1 of 2 hold");
    expect(o.details).toHaveLength(1);
    expect(o.guardrailDetails).toHaveLength(2);
    expect(o.guardrailDetails[0]).toContain("Sign-up works");
    expect(o.guardrailDetails[0]).not.toContain(GUARDRAIL_CHECK_PREFIX);
    // A broken one still fails the change, and is still said at the top.
    expect(o.failed).toEqual([`${g2} — no file`]);
  });

  it("has no guardrail line when the change had no guardrail check", () => {
    const o = promiseOverview([{ role: "verifier", report: { answers: [holds("a")] } }]);
    expect(o.guardrailCount).toBeNull();
    expect(o.guardrailDetails).toEqual([]);
  });

  it("decides on them like any promise: an unanswered one is not a pass, a broken one fails", () => {
    expect(decide({ promises: ["a", g1], answers: [holds("a")] }).verdict).toBe("could_not_verify");
    expect(decide({ promises: ["a", g1], answers: [holds("a"), { promise: g1, answer: "broken", why: "w" }] }).verdict).toBe("fail");
    expect(decide({ promises: ["a", g1], answers: [holds("a"), holds(g1)] }).verdict).toBe("pass");
  });
});

describe("judged", () => {
  it("ignores a verdict word and reads the builder's blocking problem", () => {
    const verifier = report("verifier", { answers: PROMISES.map((p) => holds(p)) });
    const builder = report("builder", { problems: [{ what: "direct sign-ups skip the cap", blocks: true, next: "retry" }] });
    const o = judged(verifier, PROMISES, [builder]);
    expect(o.verdict).toBe("fail");
    expect(o.findings[0]!.observed).toBe("the builder reported it");
  });

  it("carries where, expected, observed and files to the builder's next attempt", () => {
    const verifier = report("verifier", {
      answers: PROMISES.map((p) => holds(p)),
      problems: [{ what: "the page is blank", where: "/waitlist", expected: "a message", observed: "nothing", files: ["w.png"], blocks: true, next: "retry" }],
    });
    const o = judged(verifier, PROMISES, []);
    expect(o.findings).toEqual([{ check: "the page is blank", route: "/waitlist", expected: "a message", observed: "nothing", evidence: ["w.png"] }]);
  });

  it("counts evidence the role recorded as not holding when its report does not explain it", () => {
    const artifact = { id: "w.png", kind: "screenshot" as const, file: "w.png", commit: "c", check: null, observed: "does_not_hold" as const, route: "/w", viewport: null, line: "the page is blank", role: "verifier" as const };
    const manifest = { schema: "evidence-manifest/1" as const, artifacts: [artifact] };
    const unexplained = report("verifier", { answers: PROMISES.map((p) => holds(p)) }, { manifest });
    expect(judged(unexplained, PROMISES, []).verdict).toBe("fail");
    const explained = report("verifier", { answers: [...PROMISES.map((p) => holds(p))], problems: [{ what: "blank", files: ["w.png"], blocks: false, next: "retry" }] }, { manifest });
    expect(judged(explained, PROMISES, []).verdict).toBe("pass");
  });

  it("sends what only a person can give to the person, not round another verification", () => {
    const verifier = report("verifier", { answers: [{ promise: PROMISES[0]!, answer: "not_checked", why: "there is no cap variable in the sandbox" }] });
    const o = judged(verifier, [PROMISES[0]!], []);
    expect(o.verdict).toBe("could_not_verify");
    expect(failureKind(true, o)).toBe("needs_person");
  });
});
