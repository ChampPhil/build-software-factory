/**
 * Purpose:
 *   Decides what is true about the factory's runs when its records disagree. The runner writes a
 *   small "live" file for each run in progress; an older runner never deletes it when the run ends,
 *   so the file can claim a run is still going for hours after the run finished and its pull request
 *   opened. This module is the one place that reconciles live files against finished run records and
 *   the ledger, so the Briefing, Requests, Runs and request pages all say the same thing.
 *
 * Key terms:
 *   - Live file (`LiveFile`): `live/<runId>.json` on `refs/factory/data`, a run's current step.
 *   - Active run: a live file that is still believable: its run has not finished, its request is still
 *     in a working state in the ledger, and it started less than `STALL_MS` ago.
 *   - Stalled run: a live file for a request the ledger still calls running, but older than `STALL_MS`.
 *     It is shown as needing a person, never as a spinner.
 *   - Verdict: the pass and fail lines a verifier wrote into its report.
 *   - Signals: which requests are waiting on a person and which are being worked on (see `view.ts`).
 *
 * Exports:
 *   - `LIVE_STATUSES`: ledger statuses in which a live file is believable.
 *   - `settleLive`: splits live files into active and stalled, dropping the ones that are over.
 *   - `verdictOf`: the failing and passing lines of a stored verifier report.
 *   - `workItemOfNeed`, `signalsFrom`: which requests the Waiting on you list names, and which are running.
 *   - `titleKnown`: whether a request's real title has arrived, so a page never shows a raw id.
 */

import type { IssueSummary } from "./github";
import type { LedgerFile, LiveFile, StoredRoleReport, WorkItemDoc } from "./types";
import { STALL_MS, type Need, type Signals } from "./view";
import { plainText } from "./markdown";

/** Ledger statuses in which a run is expected to be reporting. Any other status means the run is over. */
export const LIVE_STATUSES: readonly string[] = ["starting", "running", "needs_info", "queued", "queued_to_merge"];

/** The result of `settleLive`: the runs to draw as running, and the ones to ask a person about. */
export interface SettledLive {
  readonly active: readonly LiveFile[];
  readonly stalled: readonly LiveFile[];
}

/**
 * Splits the live files into runs that are really going and runs that are not.
 *
 * Rules, in order. A live file is dropped when its run has a finished record (finished wins), or when
 * the ledger shows its request in review, merged, closed or stuck (the run is over). Of several live
 * files for one request only the newest is kept. A file older than `STALL_MS` for a request still
 * marked running is stalled; an old file for a request that is only waiting on an answer is dropped,
 * because the question card already says so.
 *
 * input.live: every `live/*.json` read from the data ref.
 * input.finishedRunIds: ids of runs that have a finished record (the index's `recent_runs`).
 * input.ledger: `ledger.json`, or null when there is none yet, in which case only age is judged.
 * input.now: the clock, for tests.
 */
export function settleLive(input: {
  readonly live: readonly LiveFile[];
  readonly finishedRunIds: readonly string[];
  readonly ledger: LedgerFile | null;
  readonly now?: Date;
}): SettledLive {
  const finished = new Set(input.finishedRunIds);
  const open = new Map((input.ledger?.open ?? []).map((o) => [o.work_item, o] as const));
  const done = new Set((input.ledger?.recent ?? []).map((r) => r.work_item));
  const clock = (input.now ?? new Date()).getTime();

  const believable = input.live.filter((l) => {
    if (finished.has(l.run)) return false;
    if (input.ledger === null) return true;
    const item = open.get(l.work_item);
    if (item !== undefined) return LIVE_STATUSES.includes(item.status);
    return !done.has(l.work_item);
  });

  const newest = new Map<string, LiveFile>();
  for (const l of believable) {
    const have = newest.get(l.work_item);
    if (have === undefined || (Date.parse(l.started_at) || 0) > (Date.parse(have.started_at) || 0)) newest.set(l.work_item, l);
  }

  const active: LiveFile[] = [];
  const stalled: LiveFile[] = [];
  for (const l of newest.values()) {
    // Stopped means stopped reporting: a long run that still speaks is not stalled.
    const heard = Date.parse(l.heartbeat_at ?? l.updated_at ?? l.started_at);
    const old = Number.isFinite(heard) && clock - heard > STALL_MS;
    if (!old) active.push(l);
    else if (open.get(l.work_item)?.status !== "needs_info") stalled.push(l);
  }
  return { active, stalled };
}

/** The lines a verifier reported as failed and as passed, with their FAIL / PASS labels removed. */
export interface Verdict {
  readonly failures: readonly string[];
  readonly passes: readonly string[];
}

const FAIL_LINE = /^\s*(?:[-*\u2022]\s*)?(?:FAIL(?:ED)?|\u2717|\u2718|\u274c)\b\s*[:\-\u2013\u2014]?\s*(.*)$/i;
const PASS_LINE = /^\s*(?:[-*\u2022]\s*)?(?:PASS(?:ED)?|OK|\u2713|\u2714|\u2705)\b\s*[:\-\u2013\u2014]?\s*(.*)$/i;

/** Every piece of text in a report block: captions, titles, bodies. File names and block types are left out. */
function textsOf(block: Readonly<Record<string, unknown>>): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(block)) {
    if (key === "type" || key === "file" || key === "poster") continue;
    if (typeof value === "string") out.push(...value.split("\n"));
    else if (Array.isArray(value)) for (const v of value) if (typeof v === "string") out.push(...v.split("\n"));
  }
  return out;
}

/**
 * Reads the pass and fail lines out of a stored verifier report.
 *
 * The verifier writes a caption or text line per acceptance check, beginning with `FAIL` or `PASS`.
 * A report with no such lines has no verdict, which is not the same as passing.
 *
 * report: `reports/<work item>/verifier.json`, or null when there is none.
 */
export function verdictOf(report: StoredRoleReport | null): Verdict {
  const failures: string[] = [];
  const passes: string[] = [];
  for (const block of report?.report.blocks ?? []) {
    for (const line of textsOf(block)) {
      const fail = FAIL_LINE.exec(line);
      if (fail !== null) {
        const words = plainText(fail[1] ?? "");
        if (words !== "") failures.push(words);
        continue;
      }
      const pass = PASS_LINE.exec(line);
      if (pass !== null) {
        const words = plainText(pass[1] ?? "");
        if (words !== "") passes.push(words);
      }
    }
  }
  return { failures, passes };
}

/** The work item id a Waiting on you entry is about, or null when it is about an issue or pull request with no request behind it. */
export function workItemOfNeed(n: Need): string | null {
  switch (n.kind) {
    case "question":
    case "failed":
    case "stalled":
    case "escalated":
    case "trust":
    case "blocked":
      return n.item.work_item;
    case "review":
      return n.item?.work_item ?? null;
    default:
      return null;
  }
}

/**
 * Which requests are waiting on a person and which are being worked on right now.
 *
 * needs: the Waiting on you list from `needsFrom`.
 * active: the believable live runs from `settleLive`.
 */
export function signalsFrom(needs: readonly Need[], active: readonly LiveFile[]): Signals {
  const needing = new Set<string>();
  for (const n of needs) {
    const id = workItemOfNeed(n);
    if (id !== null) needing.add(id);
  }
  return { needing, running: new Set(active.map((l) => l.work_item)) };
}

/**
 * True when a request's real title is available: its work item file or its issue has been read. While
 * this is false a page shows a placeholder bar, never "Request wi_01M8…".
 *
 * doc: the work item file, if read.
 * issue: the GitHub issue, if read.
 */
export function titleKnown(doc: Pick<WorkItemDoc, "title"> | null | undefined, issue: Pick<IssueSummary, "title"> | null | undefined): boolean {
  return ((doc?.title ?? issue?.title ?? "").trim() !== "");
}
