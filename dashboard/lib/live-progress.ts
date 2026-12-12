"use client";

/**
 * The live feed of a running step, read from the check run its reporter
 * writes (`factory/live: <role>`, see runner/src/commands/live.ts).
 *
 * The live record on the data ref says which check; the check's summary holds
 * a machine-readable block with the latest lines, spend and heartbeat. It is
 * polled every five seconds while the step runs, and only while the page is
 * visible.
 */
import { usePolled, type Loaded } from "./data";
import type { GitHubClient } from "./github";
import type { LiveFile } from "./types";
import { LIVE_HEARTBEAT_SEC } from "./phase";

export interface LiveLine {
  readonly at: string;
  readonly kind: "tool" | "say" | "result" | "error" | "done" | "phase";
  readonly text: string;
  readonly tool?: string;
}

export interface BuilderPhase {
  readonly name: "triage" | "spec" | "build";
  readonly at: string;
  readonly spendAtStart: number | null;
}

export interface LiveProgress {
  readonly builderPhases?: readonly BuilderPhase[];
  readonly role: string;
  readonly title: string | null;
  readonly startedAt: string;
  readonly heartbeatAt: string;
  readonly spentUsd: number | null;
  readonly capUsd: number | null;
  readonly finished: "success" | "neutral" | null;
  readonly lines: readonly LiveLine[];
  /** The Actions job, to read the raw log. */
  readonly url: string | null;
}

const OPEN = "<!-- bsf:live ";
const CLOSE = " -->";

/** The payload out of a check's summary, or null when it has none. */
export function parseLivePayload(summary: string | null | undefined): Omit<LiveProgress, "title" | "url"> | null {
  if (summary === null || summary === undefined) return null;
  const i = summary.indexOf(OPEN);
  const j = summary.indexOf(CLOSE, i + OPEN.length);
  if (i < 0 || j < 0) return null;
  try {
    const p = JSON.parse(summary.slice(i + OPEN.length, j)) as {
      schema?: string; role?: string; started_at?: string; heartbeat_at?: string; spent_usd?: number | null; cap_usd?: number | null;
      finished?: "success" | "neutral" | null; lines?: LiveLine[]; builder_phases?: BuilderPhase[];
    };
    if (p.schema !== "live-progress/1" || typeof p.role !== "string") return null;
    return {
      role: p.role,
      startedAt: p.started_at ?? "",
      heartbeatAt: p.heartbeat_at ?? p.started_at ?? "",
      spentUsd: typeof p.spent_usd === "number" ? p.spent_usd : null,
      capUsd: typeof p.cap_usd === "number" ? p.cap_usd : null,
      finished: p.finished ?? null,
      ...(Array.isArray(p.builder_phases) ? { builderPhases: p.builder_phases } : {}),
      lines: Array.isArray(p.lines) ? p.lines.filter((l) => typeof l?.text === "string") : [],
    };
  } catch {
    return null;
  }
}

/** A result line that reports a failure: shown as one, in amber, never as a tick. */
export function bad(l: LiveLine): boolean {
  if (l.kind !== "result") return false;
  if (/\b[1-9]\d* (failed|errors?)\b/i.test(l.text)) return true;
  if (/\b\d+ (failed|errors?)\b/i.test(l.text)) return false;
  return /\b(fail(ed|ing|ure)?|errors?|exit [1-9]\d*)\b/i.test(l.text);
}

/**
 * What a run has spent so far: the steps already settled, plus what the step
 * still running has spent on its live feed. Once a step finishes, its settle
 * adds it to the settled figure; until that is read the figure never falls
 * below what the step itself reported, and nothing is counted twice.
 * (Harness #54: the panel said "$0.00 spent so far" beside "$0.21 of $4.00
 * for this step".)
 */
export function spentSoFar(settledUsd: number | null | undefined, progress: LiveProgress | null): number | null {
  const step = progress?.spentUsd ?? 0;
  if ((settledUsd === null || settledUsd === undefined) && step === 0) return settledUsd ?? null;
  const settled = settledUsd ?? 0;
  return progress?.finished === null ? settled + step : Math.max(settled, step);
}

/** How fresh the feed is: quiet once the heartbeat is older than `LIVE_HEARTBEAT_SEC`, possibly stalled after 10 minutes. */
export function freshness(heartbeatAt: string, now: number): "fresh" | "quiet" | "stalled" {
  const age = now - Date.parse(heartbeatAt);
  if (!Number.isFinite(age) || age <= LIVE_HEARTBEAT_SEC * 1000) return "fresh";
  return age < 10 * 60_000 ? "quiet" : "stalled";
}

export function useLiveProgress(client: GitHubClient | null, live: LiveFile | null | undefined): Loaded<LiveProgress | null> {
  const id = live?.progress?.check_id ?? null;
  return usePolled(
    client === null || id === null
      ? null
      : async () => {
          const c = await client.checkRun(id);
          const p = parseLivePayload(c.output?.summary);
          return p === null ? null : { ...p, title: c.output?.title ?? null, url: c.details_url ?? c.html_url ?? null };
        },
    5_000,
    [client, id],
  );
}
