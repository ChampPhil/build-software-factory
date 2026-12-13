/**
 * Every limit, retry count, wait and threshold that changes what a person
 * experiences, with its default and what it means.
 *
 * These are defined in one place and set in `factory.yaml` under `limits:`.
 * The schema (`schema/factory.json`) lists the same names with the same
 * defaults and the same meanings; a test fails when the two disagree, and
 * when code reads a limit that is not here. Numbers that are purely internal
 * (buffer sizes, parse caps) stay in the code that uses them.
 *
 * `loadFactory` hands the file's values to {@link useLimits} once, so every
 * reader in the process sees what the person chose, and a process that never
 * loaded a file sees the defaults.
 */

export interface LimitSpec {
  readonly default: number;
  /** One line, in plain words: what changing it does. Also the schema's description. */
  readonly means: string;
  readonly min: number;
}

export const LIMITS = {
  retry_cap: { default: 3, min: 1, means: "How many times one work item is tried before the factory stops and asks a person." },
  request_attempts: { default: 3, min: 1, means: "Failed attempts at one request, in any pipeline, with no merge, before the factory stops and asks a person. It also stops the nightly hardening run after this many failures in a row." },
  revisions: { default: 3, min: 0, means: "How many times a reviewer's change request is acted on before the factory stops and asks a person." },
  reverifies: { default: 2, min: 0, means: "How many times the verifier is run again when it could not run its checks, before the factory stops and asks a person. No attempt is used up by these." },
  sandbox_repair_attempts: { default: 2, min: 1, means: "How many times the factory tries to repair its sandbox for one problem before it puts the problem to a person." },
  min_step_allowance_usd: { default: 0.5, min: 0, means: "The least a step is given to spend when there is money left. Below this an agent cannot do anything useful." },
  least_step_allowance_usd: { default: 0.05, min: 0, means: "Under this much left, nothing starts: it would not pay for one request." },
  files_per_tidy_pr: { default: 20, min: 1, means: "The most files one tidy-up pull request touches. Keeps each one small enough to review." },
  conflict_retry_minutes: { default: 60, min: 1, means: "How long a conflict rebuild that did not replace its pull request waits before the factory tries it again on an unchanged default branch." },
  progress_publish_seconds: { default: 30, min: 5, means: "How often a running step's progress line is updated on its check." },
  progress_heartbeat_seconds: { default: 120, min: 10, means: "How often a running step says it is still alive, so a person can tell it from a stuck one." },
  progress_comment_seconds: { default: 120, min: 10, means: "How often a running step's progress comment on the request is updated." },
  amendment_give_up_minutes: { default: 180, min: 10, means: "A sandbox repair that has not landed after this long has ended without landing." },
  amendment_ended_minutes: { default: 30, min: 1, means: "Once no sandbox repair is running or open, it is counted as ended this long after it was started." },
  mining_correction_threshold: { default: 0.4, min: 0, means: "How strongly a message must read as a correction before it is kept as one. Lower keeps more; higher keeps only clear ones." },
  mining_strong_confidence: { default: 0.7, min: 0, means: "A message this clearly a correction skips the model's check and is kept at once." },
  hardening_review_hours: { default: 48, min: 1, means: "How often hardening reviews everything captured since last time, across the whole repository: hook messages, PR comments and pushes onto factory branches." },
} as const satisfies Readonly<Record<string, LimitSpec>>;

export type LimitName = keyof typeof LIMITS;

let overrides: Partial<Record<LimitName, number>> = {};

/** Take the limits a factory.yaml sets. Names it does not know and values that are not numbers in range are ignored. */
export function useLimits(fromFile: unknown): void {
  const next: Partial<Record<LimitName, number>> = {};
  if (typeof fromFile === "object" && fromFile !== null) {
    for (const name of Object.keys(LIMITS) as LimitName[]) {
      const v = (fromFile as Record<string, unknown>)[name];
      if (typeof v === "number" && Number.isFinite(v) && v >= LIMITS[name].min) next[name] = v;
    }
  }
  overrides = next;
}

/** The limit in force: what factory.yaml says, else the default. */
export function limit(name: LimitName): number {
  return overrides[name] ?? LIMITS[name].default;
}
