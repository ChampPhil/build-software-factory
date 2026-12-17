/**
 * What a run says about itself, in plain words.
 *
 * The factory builds, then checks. A run record also carries the result of each guardrail kind, and for a
 * run that never needed one that result is "skip". Showing four "Skipped" labels says nothing true, so only
 * what really ran is worded here, and a guardrail kind appears only when it ran.
 */

export type Verdict = "pass" | "fail" | "blocked" | "skip";

export interface Step {
  readonly label: string;
  readonly result: string;
  readonly tone: "pass" | "fail" | "skip";
}

export interface TryLike {
  readonly attempt: number;
  readonly builder_complete?: boolean;
  readonly verifier_verdict: Verdict;
}

const CHECK_WORDS: Readonly<Record<Verdict, string>> = {
  pass: "Passed",
  fail: "Did not pass",
  blocked: "Could not finish; it needs you",
  skip: "Did not run",
};

/** The result of the check, in words. */
export const checkWords = (v: Verdict): string => CHECK_WORDS[v];

const tone = (v: Verdict): Step["tone"] => (v === "pass" ? "pass" : v === "skip" ? "skip" : "fail");

/** The two steps every run has, as they ended on the last try. Nothing when no try was recorded. */
export function stepsRan(tries: readonly TryLike[] | undefined): readonly Step[] {
  const last = tries?.[tries.length - 1];
  if (last === undefined) return [];
  const built = last.builder_complete !== false;
  return [
    { label: "Build", result: built ? "Done" : "Did not finish", tone: built ? "pass" : "fail" },
    { label: "Check", result: checkWords(last.verifier_verdict), tone: tone(last.verifier_verdict) },
  ];
}

/** "1 try" or "3 tries". */
export const triesWord = (n: number): string => `${n} ${n === 1 ? "try" : "tries"}`;

const GUARDRAIL_LABEL: Readonly<Record<string, string>> = {
  static: "Code rules",
  formal: "Proved rules",
  prose: "Wording rules",
};

/** Guardrail results that actually ran. The check itself is a step above, not a guardrail. */
export function guardrailsRan(gates: object | null | undefined): readonly Step[] {
  if (gates == null) return [];
  const g = gates as Readonly<Record<string, string | undefined>>;
  return Object.entries(GUARDRAIL_LABEL)
    .filter(([k]) => g[k] !== undefined && g[k] !== "skip")
    .map(([k, label]) => {
      const v = g[k] as Verdict;
      return { label, result: v === "pass" ? "Passed" : v === "fail" ? "Did not pass" : "Needs you", tone: tone(v) };
    });
}
