import type { Candidate, CandidatesFile } from "./types.js";

/**
 * The rule of a guardrail, in plain words, kept apart from what a person said.
 *
 * A candidate's `problem_class` and `title` came from the person's own
 * sentence, so the Guardrails page showed their quote as if it were the
 * rule. `rule` is the rule itself; the quote stays in `sources` and is shown
 * below it as where it came from.
 *
 * Existing candidates get one, once, from the text of what was installed
 * (`installed_as`), which already says the rule in words written to be read.
 */

const LONGEST_RULE = 120;

/** The first whole sentence of a text, cut at a word and never longer than the limit. Null when nothing is left. */
export function ruleFromText(text: string | null | undefined): string | null {
  let t = (text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/[*_#>]+/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (t === "") return null;
  const first = /^.+?[.!?](?=\s|$)/.exec(t)?.[0];
  if (first !== undefined) t = first;
  if (t.length > LONGEST_RULE) {
    const cut = t.slice(0, LONGEST_RULE);
    t = `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/[\s,;:(-]+$/, "")}.`;
  }
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** Whether a candidate has been installed and still has no rule of its own. */
const needsRule = (c: Candidate): boolean => c.rule === undefined && c.installed_as !== undefined && c.installed_as !== null && ruleFromText(c.installed_as) !== null;

/**
 * Give every installed candidate that has no rule one, from its `installed_as`.
 * Candidates that already have a rule, and ones nothing was installed for,
 * are left exactly as they are, so running it again changes nothing.
 *
 * @returns the new file and the ids it changed
 */
export function retitleCandidates(file: CandidatesFile): { readonly file: CandidatesFile; readonly changed: readonly string[] } {
  const changed: string[] = [];
  const candidates = file.candidates.map((c) => {
    if (!needsRule(c)) return c;
    changed.push(c.id);
    return { ...c, rule: ruleFromText(c.installed_as) as string };
  });
  return { file: { ...file, candidates }, changed };
}
