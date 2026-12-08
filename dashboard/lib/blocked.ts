/**
 * Purpose:
 *   The one place that words a blocked request, so the Briefing card, the requests list, the request page,
 *   the runs list, the top bar and the Spend and Factory pages cannot disagree (FEEDBACK_V3 cause 3).
 *
 * Exports:
 *   - `blockWords`: every wording a surface needs for one block.
 *   - `blockedRequests`, `blockedCount`: which requests are held, and how many.
 *   - `blockedIndicator`: the top bar's words for the count.
 *   - `breakerWords`: the hardening breaker's sentence, or null when it has not tripped.
 */

import type { Blocked, HardeningBreaker, RepoBlock } from "./types";

const strip = (s: string): string => s.trim().replace(/[.\s]+$/, "");

export interface BlockWords {
  /** The short kind of hold, for a tag. */
  readonly tag: string;
  /** The card's headline. */
  readonly headline: string;
  /** The reason in one line, no trailing full stop. */
  readonly reason: string;
  /** The status text of a request row or page: "Blocked: <reason>". */
  readonly status: string;
  /** What a run for the held request reads: "Held: <reason>". */
  readonly held: string;
  /** The one action, as the factory wrote it. */
  readonly action: string;
  /** The button or link text for the action, or null when it is a set of instructions. */
  readonly button: string | null;
  /** Where the button goes, or null. */
  readonly href: string | null;
  /** Plain-text instructions, for a block whose choices are not one button. */
  readonly steps: readonly string[];
}

/** Where the account owner fixes billing, a spending limit or a plan. */
export const ACCOUNT_SETTINGS = "https://github.com/settings/billing";

/**
 * A request held only because the whole repo is blocked: the repo's block, worded as its own.
 *
 * repo: the repo-wide block.
 */
export const heldByRepo = (repo: RepoBlock): Blocked => ({ kind: repo.who === "account" || repo.who === "you" ? "person" : "other", who: repo.who, reason: repo.reason, action: repo.action, since: repo.since, ref: repo.ref ?? null });

const TAGS:Readonly<Record<Blocked["kind"], string>> = {
  settings: "Waiting on a setting",
  person: "Waiting on a decision",
  base_red: "The main branch is failing",
  budget: "Stopped by the budget",
  other: "On hold",
};

/** Every wording for one block. */
export function blockWords(b: Blocked): BlockWords {
  const reason = strip(b.reason);
  const base = { tag: TAGS[b.kind], reason, status: `Blocked: ${reason}`, held: `Held: ${reason}`, action: strip(b.action) };
  // The explainer says who can clear it, which says more than the kind does.
  if (b.who === "account") {
    return { ...base, tag: "Waiting on the account owner", headline: "The account is holding this", button: "Open GitHub billing", href: ACCOUNT_SETTINGS, steps: [] };
  }
  if (b.who === "wait") {
    return { ...base, tag: "Waiting it out", headline: "The factory is waiting", button: null, href: null, steps: [] };
  }
  switch (b.kind) {
    case "settings":
      return { ...base, headline: "A setting is holding this", button: "Open Settings", href: "/env/", steps: [] };
    case "base_red":
      return {
        ...base,
        headline: "The main branch fails its checks",
        button: null,
        href: null,
        steps: ["Fix the main branch yourself, and the factory starts this on its own.", "Or reply /build-anyway on the issue to build on the failing branch. The result is marked as built on a failing base.", "Or drop the request."],
      };
    case "budget":
      return { ...base, headline: "The budget has stopped this", button: "Open Spend", href: "/spend/", steps: [] };
    case "person":
      return { ...base, headline: "A decision is holding this", button: b.ref != null && b.ref.startsWith("/") ? "Decide" : null, href: b.ref != null && b.ref.startsWith("/") ? b.ref : null, steps: [] };
    default:
      return { ...base, headline: "This is on hold", button: b.ref != null && b.ref.startsWith("/") ? "Open it" : null, href: b.ref != null && b.ref.startsWith("/") ? b.ref : null, steps: [] };
  }
}

/** The requests that are held, in the order given. */
export const blockedRequests = <T extends { readonly blocked?: Blocked | undefined; readonly open?: boolean }>(list: readonly T[]): readonly T[] =>
  list.filter((r) => r.blocked !== undefined && r.open !== false);

export const blockedCount = (list: readonly { readonly blocked?: Blocked | undefined; readonly open?: boolean }[]): number => blockedRequests(list).length;

/** The top bar's words: "1 request blocked", "3 requests blocked". Null when nothing is. */
export function blockedIndicator(count: number): string | null {
  return count <= 0 ? null : `${count} ${count === 1 ? "request" : "requests"} blocked`;
}

/** "Hardening paused: 3 runs in a row produced no merged change", or null when the breaker has not tripped. */
export function breakerWords(b: HardeningBreaker | undefined | null): string | null {
  if (b == null || !b.tripped) return null;
  return `Hardening paused: ${b.streak} ${b.streak === 1 ? "run" : "runs"} in a row produced no merged change`;
}

/**
 * A run for a held request reads "Held: <reason>" rather than a green success. Only a run that ended well
 * is rewritten; a failed or running run keeps its own words.
 *
 * outcome: the run's outcome.
 * blocked: the item's block, if it has one.
 */
export function heldRunWords(outcome: string, blocked: Blocked | undefined | null): string | null {
  if (blocked == null) return null;
  const own = ["failed", "stalled", "running", "merged", "escalated", "cancelled"];
  return own.includes(outcome) ? null : blockWords(blocked).held;
}
