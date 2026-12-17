import { describe, expect, it } from "vitest";
import { checkWords, guardrailsRan, stepsRan, triesWord } from "../lib/run-words";

describe("what a run says about itself", () => {
  it("names the two steps a run really has: Build and Check", () => {
    expect(stepsRan([{ attempt: 1, builder_complete: true, verifier_verdict: "pass" }])).toEqual([
      { label: "Build", result: "Done", tone: "pass" },
      { label: "Check", result: "Passed", tone: "pass" },
    ]);
  });
  it("reads the last try, and says a failed check did not pass", () => {
    const steps = stepsRan([
      { attempt: 1, builder_complete: true, verifier_verdict: "fail" },
      { attempt: 2, builder_complete: false, verifier_verdict: "fail" },
    ]);
    expect(steps.map((s) => `${s.label}: ${s.result}`)).toEqual(["Build: Did not finish", "Check: Did not pass"]);
  });
  it("shows nothing when no try was recorded", () => {
    expect(stepsRan([])).toEqual([]);
    expect(stepsRan(undefined)).toEqual([]);
  });
  it("lists a guardrail kind only when it ran, so a run with none shows no 'Skipped' labels", () => {
    expect(guardrailsRan({ static: "skip", formal: "skip", prose: "skip", verifier: "pass" })).toEqual([]);
    expect(guardrailsRan({ static: "pass", formal: "skip", prose: "fail", verifier: "pass" }).map((s) => `${s.label}: ${s.result}`)).toEqual(["Code rules: Passed", "Wording rules: Did not pass"]);
    expect(guardrailsRan(null)).toEqual([]);
  });
  it("words a check that never ran without the word Skipped", () => {
    expect(checkWords("skip")).toBe("Did not run");
    expect(triesWord(1)).toBe("1 try");
    expect(triesWord(3)).toBe("3 tries");
  });
});
