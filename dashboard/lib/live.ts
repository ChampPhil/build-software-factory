/**
 * The one live source: the document the runner writes to `refs/factory/live/<runId>` (`live/2`).
 * Every page reads that, through this mapping. There is no second feed to keep in step with it.
 */
import type { LiveDoc } from "@bsf/shared";
import type { LiveFile } from "./types";
import { LIVE_HEARTBEAT_SEC } from "./phase";

export interface FeedLine {
  readonly at: string;
  readonly kind: string;
  readonly text: string;
  readonly tool?: string;
}

/** A run's live document as the pages' record of a run that is going. */
export function liveFile(d: LiveDoc): LiveFile {
  return {
    schema: "live/1",
    run: d.id,
    work_item: d.work_item ?? d.id,
    pipeline: d.pipeline ?? "product_work",
    step: d.step ?? "starting",
    ...(d.attempt !== undefined ? { attempt: d.attempt } : {}),
    ...(d.max_attempts !== undefined ? { of: d.max_attempts } : {}),
    started_at: d.started_at ?? d.updated_at,
    updated_at: d.updated_at,
    heartbeat_at: d.updated_at,
    cost_usd_so_far: d.spent_usd,
    ...(d.actions_run_id != null ? { actions_run: d.actions_run_id } : {}),
    feed: d,
  };
}

/** A line that reports a failure: shown as one, never as a tick. */
export function bad(l: FeedLine): boolean {
  if (l.kind === "error") return true;
  if (l.kind !== "result") return false;
  if (/\b[1-9]\d* (failed|errors?)\b/i.test(l.text)) return true;
  if (/\b\d+ (failed|errors?)\b/i.test(l.text)) return false;
  return /\b(fail(ed|ing|ure)?|errors?|exit [1-9]\d*)\b/i.test(l.text);
}

/** How fresh the feed is: quiet once the heartbeat is older than `LIVE_HEARTBEAT_SEC`, possibly stalled after 10 minutes. */
export function freshness(heartbeatAt: string, now: number): "fresh" | "quiet" | "stalled" {
  const age = now - Date.parse(heartbeatAt);
  if (!Number.isFinite(age) || age <= LIVE_HEARTBEAT_SEC * 1000) return "fresh";
  return age < 10 * 60_000 ? "quiet" : "stalled";
}
