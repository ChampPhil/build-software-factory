import { describe, expect, it } from "vitest";
import { GUARDRAIL_CHECK_PREFIX, NEW_GUARDRAIL_CHECK_PREFIX, contradictions, decide, promiseOverview, secondReaderFlag, unexplainedEvidence, type PromiseAnswer } from "@bsf/shared";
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
        { promise: PROMISES[1]!, answer: "not_checked", reason_kind: "tried_and_blocked", why: "there is no cap variable in the sandbox" },
      ],
    });
    expect(d.verdict).toBe("fail");
    expect(d.failed).toEqual([{ what: PROMISES[0], why: "a direct sign-up gets a workspace when the cap is full", files: ["a.png"] }]);
    expect(d.needs[0]).toContain("no cap variable");
  });

  it("only not_checked answers make it could_not_verify", () => {
    const d = decide({ promises: [PROMISES[0]!], answers: [{ promise: PROMISES[0]!, answer: "not_checked", reason_kind: "tried_and_blocked", why: "no cap variable" }] });
    expect(d.verdict).toBe("could_not_verify");
    expect(d.failed).toEqual([]);
  });

  it("reports #130: a broken promise and a blocking problem both fail, with where, expected and observed", () => {
    const d = decide({
      promises: PROMISES,
      answers: [
        { promise: PROMISES[0]!, answer: "broken", why: "a direct sign-up gets a workspace when the cap is full" },
        { promise: PROMISES[1]!, answer: "not_checked", reason_kind: "tried_and_blocked", why: "there is no cap variable in the sandbox" },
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
          answers: [holds("a"), holds("b", "tests"), { promise: "c", answer: "broken", why: "nope" }, { promise: "d", answer: "not_checked", reason_kind: "tried_and_blocked", why: "no sandbox" }],
          problems: [{ what: "cap skipped", blocks: true, next: "retry" }],
        },
      },
    ]);
    expect(o.count).toBe("2 of 4 promises hold: 1 observed directly, 1 from tests only");
    expect(o.failed).toEqual(["c — nope", "cap skipped"]);
    expect(o.notChecked).toEqual(["d — Tried, but blocked: no sandbox"]);
    expect(o.details).toHaveLength(5);
  });
});

describe("guardrail checks in the overview", () => {
  const g1 = `${GUARDRAIL_CHECK_PREFIX}Sign-up works. Do: open it. Then this must be true: it welcomes.`;
  const g2 = `${GUARDRAIL_CHECK_PREFIX}Export works. Do: export. Then this must be true: a file.`;

  it("counts them as their own list and keeps them out of the promise count", () => {
    const o = promiseOverview([{ role: "verifier", report: { answers: [holds("a"), holds(g1), { promise: g2, answer: "broken", why: "no file" }] } }]);
    expect(o.count).toBe("1 of 1 promise holds: 1 observed directly, 0 from tests only");
    expect(o.guardrailCount).toBe("Guardrail checks: 1 holds. 1 is broken");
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

describe("the answers not_affected and could_not_do", () => {
  const g = `${GUARDRAIL_CHECK_PREFIX}Sign-up works. Do: open it. Then this must be true: it welcomes.`;
  const g2 = `${GUARDRAIL_CHECK_PREFIX}Export works. Do: export. Then this must be true: a file.`;
  const fresh = `${NEW_GUARDRAIL_CHECK_PREFIX}Refunds work. Do: refund. Then this must be true: money returns.`;
  const notAffected = (promise: string): PromiseAnswer => ({ promise, answer: "not_affected", why: "the change only edits a readme" });
  const couldNot = (promise: string): PromiseAnswer => ({ promise, answer: "could_not_do", why: "no payment service in the sandbox", missing: "a test payment service" });

  it("pass for a guardrail check, and never become something a person must supply", () => {
    const d = decide({ promises: ["a", g, g2], answers: [holds("a"), notAffected(g), couldNot(g2)] });
    expect(d).toEqual({ verdict: "pass", failed: [], needs: [] });
  });

  it("need a reason for not_affected", () => {
    const d = decide({ promises: [g], answers: [{ promise: g, answer: "not_affected", why: " " }] });
    expect(d.verdict).toBe("could_not_verify");
  });

  it("are not allowed on the change's own promise: nobody checked it, so it still needs a person", () => {
    expect(decide({ promises: ["a"], answers: [notAffected("a")] }).verdict).toBe("could_not_verify");
    expect(decide({ promises: ["a"], answers: [couldNot("a")] }).verdict).toBe("could_not_verify");
    // And not_checked on the change's own promise is as before.
    expect(decide({ promises: ["a"], answers: [{ promise: "a", answer: "not_checked", reason_kind: "tried_and_blocked", why: "w" }] }).verdict).toBe("could_not_verify");
  });

  it("make a new guardrail check fail when it could not be done, with the refusal in plain words", () => {
    const d = decide({ promises: ["a", fresh], answers: [holds("a"), couldNot(fresh)] });
    expect(d.verdict).toBe("fail");
    expect(d.needs).toEqual([]);
    const why = d.failed[0]!.why;
    expect(why).toContain("Refunds work");
    expect(why).toContain("a rule the sandbox cannot test is not added");
    expect(why).toContain("a test payment service");
    expect(why).toContain("status: proposed");
  });

  it("leave a new guardrail check that holds as a pass, and one that is broken as a fail, and refuse not_affected on it", () => {
    expect(decide({ promises: [fresh], answers: [holds(fresh)] }).verdict).toBe("pass");
    expect(decide({ promises: [fresh], answers: [{ promise: fresh, answer: "broken", why: "w" }] }).verdict).toBe("fail");
    expect(decide({ promises: [fresh], answers: [notAffected(fresh)] }).verdict).toBe("could_not_verify");
  });

  it("rank below broken and not_checked when several roles answered the same promise", () => {
    const d = decide({ promises: [g], answers: [notAffected(g), { promise: g, answer: "broken", why: "w" }] });
    expect(d.verdict).toBe("fail");
  });
});

describe("the guardrail line for every mix of answers", () => {
  const mk = (n: number): string => `${GUARDRAIL_CHECK_PREFIX}Check ${n}. Do: x. Then this must be true: y.`;
  const line = (answers: PromiseAnswer[]): string | null => promiseOverview([{ role: "verifier", report: { answers } }]).guardrailCount;
  const h = (p: string): PromiseAnswer => ({ promise: p, answer: "holds", seen: "directly", evidence: "e" });
  const na = (p: string): PromiseAnswer => ({ promise: p, answer: "not_affected", why: "unrelated" });
  const cd = (p: string): PromiseAnswer => ({ promise: p, answer: "could_not_do", why: "no tool", missing: "a tool" });

  it("says each kind in plain words, in the order holds, broken, not affected, could not be run", () => {
    expect(line([h(mk(1)), h(mk(2)), na(mk(3)), na(mk(4)), cd(mk(5))])).toBe(
      "Guardrail checks: 2 hold. 2 are not affected by this change. 1 could not be run here; the factory is repairing its sandbox",
    );
    expect(line([h(mk(1)), { promise: mk(2), answer: "broken", why: "w" }])).toBe("Guardrail checks: 1 holds. 1 is broken");
    expect(line([na(mk(1))])).toBe("Guardrail checks: 1 is not affected by this change");
    expect(line([cd(mk(1)), cd(mk(2))])).toBe("Guardrail checks: 2 could not be run here; the factory is repairing its sandbox");
    expect(line([{ promise: mk(1), answer: "not_checked", reason_kind: "tried_and_blocked", why: "w" }])).toBe("Guardrail checks: 1 was not checked");
    expect(line([h("plain promise")])).toBeNull();
  });

  it("shows each reason under it, and keeps the passing ones out of the failed and not-checked lists", () => {
    const o = promiseOverview([{ role: "verifier", report: { answers: [na(mk(1)), cd(mk(2))] } }]);
    expect(o.guardrailDetails[0]).toContain("Not affected by this change:** unrelated");
    expect(o.guardrailDetails[1]).toContain("Could not be run here:** no tool");
    expect(o.guardrailDetails[1]).toContain("The sandbox was missing: a tool.");
    expect(o.failed).toEqual([]);
    expect(o.notChecked).toEqual([]);
  });

  it("lists a new check the sandbox could not do as failed, with the refusal", () => {
    const fresh = `${NEW_GUARDRAIL_CHECK_PREFIX}Refunds work. Do: r. Then this must be true: m.`;
    const o = promiseOverview([{ role: "verifier", report: { answers: [cd(fresh)] } }]);
    expect(o.failed[0]).toContain("a rule the sandbox cannot test is not added");
    expect(o.guardrailDetails[0]).toContain("New check: Refunds work");
    expect(o.guardrailDetails[0]).toContain("Refused");
  });
});

describe("the second reader's flag", () => {
  it("names the check and the disagreement, and the nightly audit", () => {
    expect(secondReaderFlag("Sign-up works", "The change edits the sign-up form.")).toBe(
      "The verifier said this change cannot affect 'Sign-up works'. A second reader disagreed: The change edits the sign-up form. The nightly audit runs this check.",
    );
  });
  it("says the second reader could not be reached when it was not asked", () => {
    expect(secondReaderFlag("Sign-up works", null)).toContain("The second reader could not be reached");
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
    const verifier = report("verifier", { answers: [{ promise: PROMISES[0]!, answer: "not_checked", reason_kind: "tried_and_blocked", why: "there is no cap variable in the sandbox" }] });
    const o = judged(verifier, [PROMISES[0]!], []);
    expect(o.verdict).toBe("could_not_verify");
    expect(failureKind(true, o)).toBe("needs_person");
  });
});
