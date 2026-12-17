import type { HarnessDriverId, PausedInfo, UsageLimit } from "@bsf/shared";
import { GROWING_GAPS_HOURS, pausedSentence, resumeAt } from "../harness/limits.js";

/** After this many limit stops with no progress in between, the factory stops waiting. */
export const MAX_PAUSE_HITS = 5;
/** A pause longer than this stops too. */
export const MAX_PAUSE_MS = 24 * 3600_000;

const TOOL_NAME: Record<HarnessDriverId, string> = {
  "claude-code": "Claude",
  codex: "Codex",
  copilot: "Copilot",
  antigravity: "Antigravity",
  opencode: "The coding tool",
};

export type PauseDecision =
  | { readonly kind: "pause"; readonly paused: PausedInfo }
  | { readonly kind: "stop"; readonly reason: string };

/**
 * What to do when a usage limit stops the work.
 * `prev` is how the work was paused before this run. `progressed` says this run changed something since then,
 * which starts the count again: the limit only counts against work that keeps stopping without getting anywhere.
 */
export function decidePause(opts: {
  readonly prev: PausedInfo | undefined;
  readonly limit: UsageLimit;
  readonly driver: HarnessDriverId;
  readonly progressed: boolean;
  readonly now: Date;
}): PauseDecision {
  const keep = opts.prev !== undefined && !opts.progressed;
  const hits = keep ? opts.prev!.hits + 1 : 1;
  const firstHitAt = keep ? opts.prev!.first_hit_at : opts.now.toISOString();
  const stop = stopReason(opts.driver, hits, firstHitAt, opts.now);
  if (stop !== null) return { kind: "stop", reason: stop };
  const until = resumeAt(opts.limit, hits, opts.now);
  return { kind: "pause", paused: { until, reason_plain: pausedSentence(opts.driver, until, opts.now), hits, first_hit_at: firstHitAt } };
}

/** The one plain message when the wait has gone on too long, or null while waiting is still reasonable. */
export function stopReason(driver: HarnessDriverId, hits: number, firstHitAt: string, now: Date): string | null {
  const tool = TOOL_NAME[driver];
  if (hits >= MAX_PAUSE_HITS) {
    return `${tool}'s usage limit stopped this ${MAX_PAUSE_HITS} times in a row without it getting anywhere, so the factory stopped waiting. One thing to do: check how much of your ${tool} plan is left, or pick another tool in Settings, then reply here to start again.`;
  }
  if (now.getTime() - Date.parse(firstHitAt) > MAX_PAUSE_MS) {
    return `${tool}'s usage limit has been reached for more than a day, so the factory stopped waiting. One thing to do: check how much of your ${tool} plan is left, or pick another tool in Settings, then reply here to start again.`;
  }
  return null;
}

/** When a paused item is due again. A missing time means the growing gaps (1, 2, 4, then 8 hours) counted from the last change. */
export function dueAt(item: { readonly paused: PausedInfo; readonly updated_at: string }): number {
  if (item.paused.until !== null) return Date.parse(item.paused.until);
  const gap = GROWING_GAPS_HOURS[Math.min(Math.max(item.paused.hits, 1), GROWING_GAPS_HOURS.length) - 1]!;
  return Date.parse(item.updated_at) + gap * 3600_000;
}
