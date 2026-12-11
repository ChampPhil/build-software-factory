import type { AfterGatesReport, RetryReviewedReport } from "./run-lifecycle.js";

/**
 * Why a change is parked, written down at the moment the factory parks it.
 *
 * A change can sit in review for many reasons: its checks have not reported,
 * the sandbox could not check it, a person put a hold on it, the factory ran
 * out of tries. Before this existed each of those left the pull request saying
 * only "the factory has not finished", with no reason and no way out. A person
 * could not tell a change that was moving from one that was stuck.
 *
 * Every decision `finishRun` and `retryReviewedItem` can make is classified
 * below, and the classification is a `Record` over the decision's own type:
 * a new decision that is not classified does not compile. A decision that
 * parks must say what it waits for and what ends the wait (`waitingFor`),
 * which a test checks for every one.
 *
 * `waiting` is stored on the work item, and the dashboard reads it.
 */

/** What a decision does with the change. */
export type DecisionKind =
  /** The change stands still until something outside the factory's hands happens. */
  | "parks"
  /** The factory itself is doing the next thing (a builder attempt). It is still shown, so the page never goes quiet. */
  | "acts"
  /** The change is cleared or the run is over: nothing is being waited for. */
  | "ends";

/** Every decision `finishRun` can return, and what it does. Adding a decision here is required to compile. */
export const DECISION_KIND: Readonly<Record<AfterGatesReport["next"], DecisionKind>> = {
  verify: "parks",
  retry: "acts",
  escalate: "parks",
  clear: "ends",
  no_pr: "ends",
  timed_out: "parks",
  stood_down: "ends",
  wait_sandbox: "parks",
  requeued: "parks",
  awaiting_gates: "parks",
  reverify: "parks",
  nothing_to_change: "parks",
};

/** Why `finishRun` or a retry could not simply act. Each cause has its own words. */
export type WaitCause = "hold" | "budget" | "stopped_trying" | "needs_person" | "never_judged" | "unreadable" | "other";

/** What a person asking for a retry was told, as a cause, so each answer is classified too. */
export type RetryNothing = "checks_running" | "waiting_to_merge" | "revised_enough" | "held" | "unreadable";

/** Every answer a retry can give, and what it does to the change. */
export const RETRY_KIND: Readonly<Record<RetryReviewedReport["kind"], DecisionKind>> = {
  retried: "acts",
  reverified: "parks",
  nothing: "parks",
  not_reviewed: "ends",
};

/**
 * What a retry that did nothing leaves behind. `records`: the change is parked by
 * this answer, so it stores why. `already_recorded`: the state it names already
 * carries its own record (the checks running, the change cleared).
 */
export const RETRY_NOTHING: Readonly<Record<RetryNothing, "records" | "already_recorded">> = {
  checks_running: "already_recorded",
  waiting_to_merge: "already_recorded",
  revised_enough: "records",
  held: "records",
  unreadable: "records",
};

/** What a parked change waits for. Stored on the work item as `waiting`. */
export interface Waiting {
  /** The decision that parked it. */
  readonly state: string;
  /** What it is waiting for, in plain words. */
  readonly for: string;
  /** What ends the wait, in plain words. */
  readonly ends_when: string;
  /** When the factory decided to wait. */
  readonly since: string;
  /** True when the factory is doing the next thing itself, not waiting on anyone. */
  readonly acting?: true;
}

const make = (state: string, why: string, ends: string, at: string, acting = false): Waiting => ({
  state, for: why, ends_when: ends, since: at, ...(acting ? { acting: true as const } : {}),
});

/**
 * What a finished run's decision leaves the change waiting for, or null when it
 * leaves it waiting for nothing.
 *
 * @param report - the decision
 * @param at - when it was made
 * @param maxAttempts - the cap, so a retry reads "attempt 2 of 3"
 */
export function waitingFor(report: AfterGatesReport, at: string, maxAttempts: number): Waiting | null {
  const next = report.next;
  switch (next) {
    case "clear":
    case "no_pr":
    case "stood_down":
      return null;
    case "verify":
      return make(next, "The checks on this change to finish.", "The checks report. The factory then clears the change or hands it to the builder.", at);
    case "retry":
      return make(next, `The builder is fixing what was found. This is attempt ${report.attempt} of ${maxAttempts}.`, "The builder pushes a new version and the checks run again on it.", at, true);
    case "awaiting_gates":
      return make(next, "The checks on this change to finish.", "The checks report. The factory then decides what happens next.", at);
    case "reverify":
      return make(
        next,
        report.rejudge === true ? "The checks are running again to look at the new proof. The code did not change." : "The verifier is running again, because it could not check this change last time.",
        "The verifier reports. No attempt is used up while it runs again.",
        at,
      );
    case "wait_sandbox":
      return make(
        next,
        "A repair to the sandbox. The sandbox could not check this change, and that is not the change's fault.",
        "The repair is merged. The change is then checked again by itself.",
        at,
      );
    case "requeued":
      return make(next, "A new run to start. The last one ended before it could build.", "The factory starts the run again within a few minutes.", at);
    case "nothing_to_change":
      return make(next, "You to say if this request is still wanted. The builder found nothing to change.", "You reply on the request. The builder looks again.", at);
    case "timed_out":
      return report.cause === "hold"
        ? make(next, "You. The pull request has the hold label, so the factory stopped acting on it.", "You remove the hold label and comment /retry.", at)
        : make(next, "The checks, which did not report in time.", "The checks report, or you comment /retry.", at);
    case "escalate":
      switch (report.cause) {
        case "budget":
          return make(next, "More money for the factory. It reached its spending limit.", "Someone raises the limit, then you comment /retry.", at);
        case "stopped_trying":
          return make(next, "You. The factory tried as many times as it is allowed.", "You say what should change, or comment /retry for another round.", at);
        case "needs_person":
          return make(next, "You. Something only you can give is missing, so the change could not be fully checked.", "You give it. The checks then run again.", at);
        case "never_judged":
          return make(next, "Someone to look at the factory. The verifier could not run its checks, so the change was never judged.", "The factory is fixed, then you comment /retry.", at);
        case "unreadable":
          return make(next, "Someone to look at the factory. A saved record could not be read.", "The record is repaired, then you comment /retry.", at);
        case "hold":
        case "other":
        case undefined:
          return make(next, "You. The factory stopped and needs a person to decide.", "You reply on the pull request or comment /retry.", at);
        default:
          return assertNever(report.cause);
      }
    default:
      return assertNever(next);
  }
}

/**
 * What a retry request leaves the change waiting for, or null when it changes
 * nothing about what the change waits for.
 *
 * @param kind - how the retry came out
 * @param cause - for `nothing`, why nothing was done
 * @param attempt - for `retried`, the attempt started
 * @param at - when
 * @param maxAttempts - the cap
 */
export function waitingAfterRetry(kind: RetryReviewedReport["kind"], cause: RetryNothing | undefined, attempt: number | undefined, at: string, maxAttempts: number): Waiting | null {
  switch (kind) {
    case "retried":
      return make("retry", `The builder is fixing what was found. This is attempt ${attempt ?? 2} of ${maxAttempts}.`, "The builder pushes a new version and the checks run again on it.", at, true);
    case "reverified":
      return make("reverify", "The verifier is running again, because it had not finished checking this change.", "The verifier reports. No attempt is used up while it runs again.", at);
    case "not_reviewed":
      return null;
    case "nothing":
      switch (cause) {
        case "checks_running":
        case "waiting_to_merge":
          return null;
        case "revised_enough":
          return make("revised_enough", "You. The factory already revised this change as many times as it does alone.", "You edit the pull request by hand, or open a new request.", at);
        case "held":
          return make("held", "You. The pull request has the hold label, so the factory stopped acting on it.", "You remove the hold label. The factory then carries on.", at);
        case "unreadable":
          return make("unreadable", "Someone to look at the factory. A saved record could not be read.", "The record is repaired, then you comment /retry.", at);
        case undefined:
          return null;
        default:
          return assertNever(cause);
      }
    default:
      return assertNever(kind);
  }
}

/**
 * The work item with its waiting record set, or removed when there is none.
 * Asking again for the same state keeps its first `since`, so a change that
 * keeps waiting for one thing does not look newly stuck.
 */
export function withWaiting<T extends object>(item: T, waiting: Waiting | null): T {
  const { waiting: before, ...rest } = item as T & { readonly waiting?: Waiting };
  if (waiting === null) return rest as unknown as T;
  const kept = before !== undefined && before.state === waiting.state && before.for === waiting.for ? before.since : waiting.since;
  return { ...rest, waiting: { ...waiting, since: kept } } as unknown as T;
}

function assertNever(x: never): never {
  throw new Error(`a decision was not classified: ${String(x)}`);
}
