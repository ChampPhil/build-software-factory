/**
 * Purpose:
 *   Words and grouping for the Guardrails page. Setup extracts candidate rules from sentences in
 *   `AGENTS.md`, commit titles and review comments, so a candidate's `problem_class` is often a
 *   fragment with Markdown in it ("must reflect **real** tenant data", "do not omit the heading.").
 *   This file turns those fragments into names a person can read and sorts installed candidates into
 *   the kinds of guardrail they became.
 *
 * Key terms:
 *   - Candidate: a rule the factory noticed and may add (`status` pending, accepted, rejected or installed).
 *   - Installed candidate: one that was accepted and written into the repository.
 *   - Kind of guardrail: what an installed candidate became: a written practice, a static check, a runtime check or a change to the code itself.
 *
 * Exports:
 *   - `ruleName`: a candidate's `problem_class` as a clean, capitalised sentence.
 *   - `GuardKind`, `GUARD_KINDS`, `guardKindOf`: the four kinds and which one a candidate belongs to.
 *   - `groupInstalled`: installed candidates sorted into their kinds, empty kinds left out.
 */

import type { CandidatesFile } from "./types";
import { plainText } from "./markdown";

/** One candidate rule as the dashboard reads it. */
export type Candidate = CandidatesFile["candidates"][number];

/**
 * A candidate's name as a person would write it: Markdown and stray quote marks removed, the first
 * letter capitalised and a full stop at the end. Never empty: a blank name becomes "An unnamed rule".
 *
 * problemClass: the candidate's `problem_class`, whatever fragment setup extracted.
 */
export function ruleName(problemClass: string | null | undefined): string {
  const words = plainText(problemClass ?? "").replace(/^[\s"'\u2018\u2019\u201c\u201d]+|[\s"'\u2018\u2019\u201c\u201d]+$/g, "").replace(/\s+/g, " ");
  if (words === "") return "An unnamed rule.";
  const cap = words.charAt(0).toUpperCase() + words.slice(1);
  return /[.!?\u2026)]$/.test(cap) ? cap : `${cap}.`;
}

/** The four things an installed candidate can have become. */
export type GuardKind = "practice" | "static" | "runtime" | "design";

/** The kinds in the order the page lists them, each with its heading and a line saying what it is. */
export const GUARD_KINDS: readonly { readonly id: GuardKind; readonly label: string; readonly note: string }[] = [
  { id: "practice", label: "Written practices", note: "Instructions every agent reads before it works." },
  { id: "static", label: "Static checks", note: "Lint rules that run on every change." },
  { id: "runtime", label: "Runtime checks", note: "Checks the sandbox performs while driving the app." },
  { id: "design", label: "Built into the code", note: "Changes that make the mistake impossible to write." },
];

/**
 * Which kind of guardrail a candidate became, from the fix it proposed.
 *
 * candidate: a candidate rule.
 */
export function guardKindOf(candidate: Pick<Candidate, "proposed_fix">): GuardKind {
  switch (candidate.proposed_fix) {
    case "static_rule":
      return "static";
    case "verification":
      return "runtime";
    case "api_change":
      return "design";
    default:
      return "practice";
  }
}

/**
 * The installed candidates, grouped by kind. A kind with nothing installed is left out.
 *
 * candidates: every candidate from `candidates.json`; only those with status `installed` are used.
 */
export function groupInstalled(candidates: readonly Candidate[]): readonly { readonly kind: (typeof GUARD_KINDS)[number]; readonly items: readonly Candidate[] }[] {
  const installed = candidates.filter((c) => c.status === "installed");
  return GUARD_KINDS.map((kind) => ({ kind, items: installed.filter((c) => guardKindOf(c) === kind.id) })).filter((g) => g.items.length > 0);
}
