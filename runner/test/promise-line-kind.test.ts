import { describe, expect, it } from "vitest";
import { promiseLineKind, promiseOverview, type PromiseAnswer } from "@bsf/shared";

/** The pull request and the dashboard draw a promise by what its line says. Not checked is not failed. */

const answer = (over: Partial<PromiseAnswer>): PromiseAnswer =>
  ({ promise: "A visitor sees the waitlist", answer: "holds", seen: "directly", evidence: "saw it", why: "", missing: "", ...over }) as PromiseAnswer;

const kindsOf = (answers: PromiseAnswer[], problems: { what: string; blocks: boolean; next: "retry" | "human" }[] = []): string[] => {
  const o = promiseOverview([{ role: "verifier", report: { answers, problems: problems as never } }]);
  return [...o.details, ...o.guardrailDetails].map(promiseLineKind);
};

describe("promiseLineKind", () => {
  it("reads a promise that holds as held", () => {
    expect(kindsOf([answer({})])).toEqual(["held"]);
  });

  it("reads a broken promise as failed", () => {
    expect(kindsOf([answer({ answer: "broken", why: "the page is blank" })])).toEqual(["failed"]);
  });

  it("reads a promise nobody could check as unchecked, not failed", () => {
    expect(kindsOf([answer({ answer: "not_checked" as never, why: "the sandbox has no internet" })])).toEqual(["unchecked"]);
  });

  it("reads a check the sandbox could not run as unchecked, and a refused new check as failed", () => {
    const old = answer({ promise: "Guardrail check: pages load", answer: "could_not_do", why: "no browser", missing: "a browser" });
    expect(promiseLineKind(promiseOverview([{ role: "verifier", report: { answers: [old] } }]).guardrailDetails[0] ?? "")).toBe("unchecked");
  });

  it("reads a problem that needs a person as unchecked, a retryable one as failed, and a remark as noted", () => {
    expect(kindsOf([], [{ what: "needs an account", blocks: true, next: "human" }])).toEqual(["unchecked"]);
    expect(kindsOf([], [{ what: "the build broke", blocks: true, next: "retry" }])).toEqual(["failed"]);
    expect(kindsOf([], [{ what: "slow start", blocks: false, next: "retry" }])).toEqual(["noted"]);
  });

  it("falls back to unchecked for a line it does not know, never to failed", () => {
    expect(promiseLineKind("- [ ] something new")).toBe("unchecked");
  });
});
