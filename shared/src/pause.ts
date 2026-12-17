import type { PausedInfo } from "./types.js";

/** The waits, in hours, when a tool gave no reset time: 1, then 2, then 4, then 8 (and 8 after that). */
export const GROWING_GAPS_HOURS: readonly number[] = [1, 2, 4, 8];

/** The gap for the nth stop in a row. */
export function growingGapHours(hits: number): number {
  return GROWING_GAPS_HOURS[Math.min(Math.max(hits, 1), GROWING_GAPS_HOURS.length) - 1]!;
}

/**
 * When a paused item is due again, in ms since the epoch. A saved time wins. A missing time means the growing
 * gaps, counted from the item's last change. The runner starts it then, and the dashboard says it in words from the same rule.
 */
export function pausedDueAt(item: { readonly paused: PausedInfo; readonly updated_at: string }): number {
  if (item.paused.until !== null) return Date.parse(item.paused.until);
  return Date.parse(item.updated_at) + growingGapHours(item.paused.hits) * 3600_000;
}
