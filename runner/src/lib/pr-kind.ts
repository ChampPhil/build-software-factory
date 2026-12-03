import type { Pipeline } from "./types.js";
import { SETTINGS_LABEL } from "./settings.js";

/**
 * What kind of pull request the factory is looking at, in one place.
 *
 * Every factory check used to work this out for itself: one by branch name,
 * one by label, one by the work item's pipeline. A sandbox amendment was a
 * branch-name pattern, not a kind, so a check that did not know the pattern
 * judged it as product work and asked for proof it could never have. Each
 * check now asks this, and a kind it has nothing to say about is "not
 * applicable" rather than a failure.
 */

/** The label every sandbox amendment PR carries. The branch name is the fallback for PRs opened before it existed. */
export const SANDBOX_LABEL = "factory:sandbox";
/** Marks an amendment the factory closed because main's sandbox already had what it adds. */
export const NOT_NEEDED_LABEL = "factory:not-needed";

/** A work item's pipeline, or one of the PR kinds that are not work items. */
export type PrKind = Pipeline | "setup" | "sandbox_amendment" | "settings" | "other";

export interface PrFacts {
  readonly headRef: string;
  readonly labels: readonly string[];
  /** The PR was opened by the factory's App (or another bot). */
  readonly authorIsBot: boolean;
  /** The pipeline of the work item the PR belongs to, when it has one. */
  readonly pipeline?: Pipeline | null;
  /** The sandbox manifest already exists on the default branch (first setup has landed). */
  readonly setupFinished?: boolean;
}

/**
 * The PR's kind.
 *
 * @param f - what the caller knows about the PR
 */
export function prKind(f: PrFacts): PrKind {
  if (f.labels.includes(SANDBOX_LABEL)) return "sandbox_amendment";
  if (f.labels.includes(SETTINGS_LABEL)) return "settings";
  if (f.headRef === "factory/setup" && f.setupFinished !== true) return "setup";
  if (f.headRef.startsWith("factory/setup-") && f.headRef !== "factory/setup-state" && f.authorIsBot) {
    return f.setupFinished === false ? "setup" : "sandbox_amendment";
  }
  if (f.pipeline !== undefined && f.pipeline !== null) return f.pipeline;
  return "other";
}

/** The factory's own PR checks. */
export type FactoryCheck = "gates" | "pr-report" | "policy";

/**
 * Whether a check has anything to judge on a PR of this kind, and what it
 * should say when it does not.
 *
 * A check that does not apply concludes neutral with that sentence. It never
 * stays pending and never fails.
 */
export function checkApplies(kind: PrKind, check: FactoryCheck): { readonly applies: true } | { readonly applies: false; readonly why: string } {
  if (check === "pr-report" && kind === "settings") {
    return { applies: false, why: "A settings change made from the dashboard carries its own summary; there is no work to prove." };
  }
  if (check === "pr-report" && kind === "other") {
    return { applies: false, why: "This pull request was not opened by the factory, so it has no factory report to check." };
  }
  return { applies: true };
}
