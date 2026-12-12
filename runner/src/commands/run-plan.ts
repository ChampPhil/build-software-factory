import type { Pipeline } from "../lib/types.js";

/**
 * `bsf run plan` and `bsf run after-gates` — which roles run, in what order,
 * and what happens when a gate fails (doc 06).
 *
 * `factory-run` is a deterministic workflow: it calls each role as a
 * `workflow_call` job sequenced with `needs:`. A GitHub workflow cannot decide
 * at runtime which jobs exist, so the jobs are all declared and each one's
 * `if:` reads this plan. That keeps the sequence in one tested place instead
 * of spread across eleven YAML conditions.
 */

export type Role = "builder" | "verifier" | "hardener" | "scorer";

/**
 * The role sequence per pipeline.
 *
 * One builder session settles intent, plans and builds (`bsf phase`
 * marks `triage`, `spec` then `build` as it moves through them, all inside
 * this one role): there is no separate triage, reproduce or spec role or job
 * any more, for any pipeline. A request is talked through and agreed before
 * its run is even dispatched (`factory-talk`); the builder's own triage phase
 * only settles scope and duplicates against the now-closed conversation, and
 * never asks the person anything.
 */
const SEQUENCE: Readonly<Record<Pipeline, readonly Role[]>> = {
  product_work: ["builder", "verifier"],
  // The nightly run (`bsf garden`, in factory-garden) files the work; each item
  // it files is then built (the builder's own spec phase writes its promises)
  // and verified like any other.
  gardening: ["builder", "verifier"],
  hardening: ["hardener", "builder", "verifier"],
  conflict: ["builder", "verifier"],
  // A definition change comes from a /practice comment; the builder writes the
  // change itself, and a trusted human approves the PR.
  definition: ["builder"],
  // Never dispatched: a person decides what a problem with the factory needs.
  factory_health: [],
};

/**
 * The live-status order for a pipeline, ending at the gates and the merge.
 *
 * A step file moves the live step forward along this list only, so a
 * hardening run that starts at the hardener does not jump backward when an
 * earlier name shows up in another pipeline's sequence.
 *
 * @param pipeline - the work item's pipeline
 */
export function rolesInOrder(pipeline: string): readonly string[] {
  const seq = SEQUENCE[pipeline as Pipeline] ?? [];
  return [...seq, "gate", "merge"];
}

export interface PlanInput {
  readonly pipeline: Pipeline;
  readonly attempt: number;
  readonly maxAttempts?: number;
  /** Set when this attempt follows a gate failure. */
  readonly lastFailure?: { readonly gate: "static" | "verification"; readonly summary: string };
  /** A revision asked for by a human on the PR. */
  readonly revision?: boolean;
}

export interface Plan {
  readonly roles: readonly Role[];
  readonly skipped: readonly Role[];
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly escalate: boolean;
  readonly reason: string;
}

export function planRun(input: PlanInput): Plan {
  const maxAttempts = input.maxAttempts ?? 3;
  const full = SEQUENCE[input.pipeline];

  if (input.attempt > maxAttempts) {
    return {
      roles: [],
      skipped: full,
      attempt: input.attempt,
      maxAttempts,
      escalate: true,
      reason: `attempt ${input.attempt} is past the cap of ${maxAttempts}: escalate to a human rather than spend another run`,
    };
  }

  // A later attempt does not re-triage or re-spec: the intent has not changed,
  // only the code. Re-running them would spend two models to reach the same
  // plan, and worse, might reach a different one mid-flight.
  if (input.attempt > 1 || input.revision === true) {
    const roles: readonly Role[] = full.filter((r) => r === "builder" || r === "verifier");
    return {
      roles,
      skipped: full.filter((r) => !roles.includes(r)),
      attempt: input.attempt,
      maxAttempts,
      escalate: false,
      reason:
        input.revision === true
          ? "a revision changes the code, not the intent: the builder applies it and the verifier re-checks"
          : `attempt ${input.attempt} after a ${input.lastFailure?.gate ?? "gate"} failure: the builder fixes and the verifier re-checks`,
    };
  }

  return {
    roles: full,
    skipped: [],
    attempt: input.attempt,
    maxAttempts,
    escalate: false,
    reason: `first attempt at a ${input.pipeline} run`,
  };
}

/* --------------------------------------------------------------- after gates */

export interface AfterGatesInput {
  readonly staticGate: "passed" | "failed" | "skipped";
  readonly verificationGate: "passed" | "failed" | "skipped" | "not_run";
  readonly attempt: number;
  readonly maxAttempts?: number;
  readonly failureSummary?: string;
  /** The gate the aggregate says failed (static, formal, verification or agent), when it says. */
  readonly failedGate?: string;
}

export type AfterGates =
  | { readonly next: "verify"; readonly reason: string }
  | { readonly next: "retry"; readonly attempt: number; readonly reason: string }
  | { readonly next: "escalate"; readonly reason: string }
  | { readonly next: "clear"; readonly reason: string };

/**
 * Both gates pass → cleared. Either fails → back to the builder, up to the
 * cap, then a human. The cap is per work item, not per gate, so a run cannot
 * get six attempts by failing each gate three times.
 */
export function afterGates(input: AfterGatesInput): AfterGates {
  const max = input.maxAttempts ?? 3;

  if (input.staticGate === "failed" || input.verificationGate === "failed") {
    // Named by what a person sees, never by the gate's internal name.
    const which = input.failedGate === "formal" ? "the proofs" : input.staticGate === "failed" ? "the code checks" : input.failedGate === "agent" ? "the review of what was made" : "the tests";
    if (input.attempt >= max) {
      return {
        next: "escalate",
        reason: `${which} failed on attempt ${input.attempt} of ${max}: a human takes it from here`,
      };
    }
    return {
      next: "retry",
      attempt: input.attempt + 1,
      reason: `${which} failed${input.failureSummary === undefined ? "" : `: ${input.failureSummary}`}`,
    };
  }

  if (input.staticGate === "passed" && input.verificationGate === "not_run") {
    return { next: "verify", reason: "static gate passed; verification has not run yet" };
  }

  // A skipped gate is one that was already decided for this commit, which is
  // a pass that is not being paid for twice — not an unknown.
  const staticOk = input.staticGate === "passed" || input.staticGate === "skipped";
  const verifyOk = input.verificationGate === "passed" || input.verificationGate === "skipped";
  if (staticOk && verifyOk) {
    return { next: "clear", reason: "both gates are satisfied on this commit" };
  }

  return {
    next: "verify",
    reason: `static ${input.staticGate}, verification ${input.verificationGate}: run what is outstanding`,
  };
}

export { SEQUENCE as ROLE_SEQUENCE };
