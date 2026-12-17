/**
 * Purpose:
 *   Computes the unified list of runs shown on `/runs/` by combining optimistic just-sent requests,
 *   live in-flight jobs (`live/<runId>.json`), finished/failed run records (`runs/<runId>.json`),
 *   and active open ledger items (`running`, `queued`, `needs_info`, `escalated`, or PR-bearing)
 *   so `/runs/` never looks empty while work is starting, talking, queued, or retrying.
 *
 * Key terms:
 *   - Pending row (`source: "pending"`): A request submitted moments ago in this session before `factory-intake` has written `ledger.json`.
 *   - Live row (`source: "live"`): A job actively executing right now according to `live/<runId>.json` on `refs/factory/data`.
 *   - File row (`source: "file"`): A permanent run record (`runs/<runId>.json`) written when a run finishes or fails a step.
 *   - Ledger row (`source: "ledger"`): An open work item from `ledger.json` that has no live or finished run row yet (queued, waiting on an answer, starting, retrying after an error, or holding an open PR).
 *
 * Exports:
 *   - `ListedRun`: One normalized row of the Runs table.
 *   - `visibleRuns`: Pure function returning rows in display order without duplicates.
 */

import type { PendingRequest } from "./request";

/**
 * When a request that has no run record yet last began something: it entered its present state (running,
 * queued, waiting) at `updated_at`. `created_at` is when the request was first opened, which for a request
 * that was retried or answered is hours before the attempt in front of the person. One rule, so every row
 * reads the same time the same way.
 */
export function ledgerRowStart(item: { readonly created_at?: string; readonly updated_at?: string }): string {
  return item.updated_at ?? item.created_at ?? "";
}

export interface ListedRun {
  readonly id: string;
  readonly work_item: string;
  readonly pipeline: string;
  readonly outcome: string;
  readonly started_at: string;
  readonly duration_sec: number | null;
  readonly cost: number;
  readonly pr: number | null;
  /** Current station (`starting`, `brainstorm`, `triage`, `builder`, `queued`, etc.) when known. */
  readonly step?: string;
  /** Last step failure explanation when a run failed or requeued. */
  readonly reason?: string | null;
  /** Linked GitHub issue number when known (e.g. for `pending` or `ledger` rows). */
  readonly issue?: number | null;
  /** Optimistic title for a `pending` request before a `work-items/` file exists. */
  readonly title?: string;
  /** `pending`: just sent. `live`: running now. `file`: finished record. `ledger`: open ledger item with no run row yet. */
  readonly source: "pending" | "live" | "file" | "ledger";
}

/**
 * Returns a positive finite pull request number, or `null` when missing/zero/non-numeric.
 *
 * @param pr - Raw `pr` field from `ledger.json` or `runs/<id>.json`.
 * @returns Valid GitHub PR number or `null`.
 */
function pullNumber(pr: number | null | undefined): number | null {
  return typeof pr === "number" && Number.isFinite(pr) && pr > 0 ? pr : null;
}

/**
 * Computes the rows shown on the Runs page:
 *   1. Just-sent `pending` requests not yet recorded in `ledger.json`.
 *   2. Active `live` jobs from `refs/factory/data` `live/` (a live job whose run already has a finished
 *      record is not listed: the finished record wins), then `stalled` live jobs, listed as stopped.
 *   3. Open `ledger` items that are actively `running`, `needs_info`, `queued`, `escalated`, or have an open PR
 *      and do not already have an active `live` row (active/queued ledger state precedes historical run files,
 *      while PR-only ledger fallbacks come after finished run files so finished run metadata wins).
 *   4. Finished or failed `runs/<id>.json` files.
 *
 * @param input - Live records, finished run files, open ledger items, and optional session-pending requests.
 * @returns Ordered, deduplicated `ListedRun[]`.
 */
export function visibleRuns(input: {
  readonly live: readonly {
    readonly run: string;
    readonly work_item: string;
    readonly pipeline: string;
    readonly step?: string;
    readonly started_at: string;
    readonly cost_usd_so_far?: number;
  }[];
  readonly files: readonly {
    readonly id: string;
    readonly work_item: string;
    readonly pipeline: string;
    readonly outcome: string;
    readonly started_at: string;
    readonly duration_sec?: number;
    readonly cost_usd: number;
    readonly pr?: number | null;
  }[];
  readonly open: readonly {
    readonly work_item: string;
    readonly pipeline: string;
    readonly status?: string;
    readonly pr?: number | null;
    readonly created_at?: string;
    readonly updated_at?: string;
    readonly source_ref?: string | null;
    readonly requeues?: number;
    readonly last_error?: string | null;
  }[];
  readonly pending?: readonly PendingRequest[];
  /** Live runs that stopped reporting (see `settleLive`). Listed with outcome `stalled`, never as running. */
  readonly stalled?: readonly {
    readonly run: string;
    readonly work_item: string;
    readonly pipeline: string;
    readonly step?: string;
    readonly started_at: string;
    readonly cost_usd_so_far?: number;
  }[];
}): readonly ListedRun[] {
  const rows: ListedRun[] = [];
  const openRefs = new Set(
    input.open.flatMap((o) => (typeof o.source_ref === "string" && o.source_ref.trim() !== "" ? [o.source_ref.trim()] : [])),
  );

  for (const p of input.pending ?? []) {
    if (openRefs.has(`#${p.issue}`)) continue;
    rows.push({
      id: `issue-${p.issue}`,
      work_item: `issue-${p.issue}`,
      pipeline: p.pipeline,
      outcome: "running",
      step: "starting",
      started_at: p.created_at,
      duration_sec: null,
      cost: 0,
      pr: null,
      issue: p.issue,
      title: p.title,
      source: "pending",
    });
  }

  const fileIds = new Set(input.files.map((f) => f.id));

  // A finished record always outranks a live file for the same run: a status file an older runner never
  // deleted must not hide how the run really ended.
  for (const l of input.live) {
    if (fileIds.has(l.run)) continue;
    rows.push({
      id: l.run,
      work_item: l.work_item,
      pipeline: l.pipeline,
      outcome: "running",
      ...(l.step === undefined ? {} : { step: l.step }),
      started_at: l.started_at,
      duration_sec: null,
      cost: l.cost_usd_so_far ?? 0,
      pr: null,
      source: "live",
    });
  }

  // A run that stopped reporting is listed as stopped, not running.
  for (const l of input.stalled ?? []) {
    if (fileIds.has(l.run)) continue;
    rows.push({
      id: l.run,
      work_item: l.work_item,
      pipeline: l.pipeline,
      outcome: "stalled",
      ...(l.step === undefined ? {} : { step: l.step }),
      started_at: l.started_at,
      duration_sec: null,
      cost: l.cost_usd_so_far ?? 0,
      pr: null,
      source: "live",
    });
  }

  for (const r of input.files) {
    const pr = r.pr ?? null;
    // A finished run that opened a PR is not a failure. The work is waiting.
    rows.push({
      id: r.id,
      work_item: r.work_item,
      pipeline: r.pipeline,
      outcome: r.outcome === "failed" && pr !== null ? "draft_pr" : r.outcome,
      started_at: r.started_at,
      duration_sec: r.duration_sec ?? null,
      cost: r.cost_usd,
      pr,
      source: "file",
    });
  }

  // Anything already drawn, by work item, so the ledger does not repeat an item already covered by live or run files
  // UNLESS the item is currently queued/running/waiting again after an earlier run file.
  const liveWorkItems = new Set([...input.live, ...(input.stalled ?? [])].map((l) => l.work_item));
  const shownWorkItems = new Set(rows.map((r) => r.work_item));

  for (const item of input.open) {
    if (liveWorkItems.has(item.work_item)) continue;
    const pr = pullNumber(item.pr);
    const issueMatch = /^#(\d+)$/.exec((item.source_ref ?? "").trim());
    const issue = issueMatch === null ? null : Number(issueMatch[1]);

    // A request waiting for a usage limit is not an opened pull request, whatever it has open: it is paused.
    if (item.status === "paused" && !shownWorkItems.has(item.work_item)) {
      shownWorkItems.add(item.work_item);
      rows.unshift({
        id: item.work_item,
        work_item: item.work_item,
        pipeline: item.pipeline,
        outcome: "paused",
        step: "paused",
        started_at: ledgerRowStart(item),
        duration_sec: null,
        cost: 0,
        pr,
        ...(issue === null ? {} : { issue }),
        source: "ledger",
      });
      continue;
    }

    if (!shownWorkItems.has(item.work_item) && pr !== null) {
      shownWorkItems.add(item.work_item);
      rows.push({
        id: item.work_item,
        work_item: item.work_item,
        pipeline: item.pipeline,
        outcome: "draft_pr",
        started_at: ledgerRowStart(item),
        duration_sec: null,
        cost: 0,
        pr,
        ...(issue === null ? {} : { issue }),
        source: "ledger",
      });
      continue;
    }

    // Surface pre-PR open items so `queued`, `running` (before live/<id>.json lands), `needs_info`, and `escalated`
    // items are never invisible on `/runs/`.
    if (item.status === "running") {
      rows.unshift({
        id: item.work_item,
        work_item: item.work_item,
        pipeline: item.pipeline,
        outcome: "running",
        step: "starting",
        started_at: ledgerRowStart(item),
        duration_sec: null,
        cost: 0,
        pr,
        ...(issue === null ? {} : { issue }),
        ...(item.last_error == null ? {} : { reason: item.last_error }),
        source: "ledger",
      });
    } else if (item.status === "queued" && !shownWorkItems.has(item.work_item)) {
      shownWorkItems.add(item.work_item);
      const hadError = (item.requeues ?? 0) > 0 && item.last_error != null;
      rows.unshift({
        id: item.work_item,
        work_item: item.work_item,
        pipeline: item.pipeline,
        outcome: hadError ? "failed" : "queued",
        step: "queued",
        started_at: ledgerRowStart(item),
        duration_sec: null,
        cost: 0,
        pr,
        ...(issue === null ? {} : { issue }),
        ...(item.last_error == null ? {} : { reason: item.last_error }),
        source: "ledger",
      });
    } else if ((item.status === "needs_info" || item.status === "in_conversation") && !shownWorkItems.has(item.work_item)) {
      shownWorkItems.add(item.work_item);
      rows.unshift({
        id: item.work_item,
        work_item: item.work_item,
        pipeline: item.pipeline,
        outcome: item.status,
        step: "talk",
        started_at: ledgerRowStart(item),
        duration_sec: null,
        cost: 0,
        pr,
        ...(issue === null ? {} : { issue }),
        source: "ledger",
      });
    } else if (item.status === "escalated" && !shownWorkItems.has(item.work_item) && fileIds.size === 0) {
      shownWorkItems.add(item.work_item);
      rows.push({
        id: item.work_item,
        work_item: item.work_item,
        pipeline: item.pipeline,
        outcome: "escalated",
        started_at: ledgerRowStart(item),
        duration_sec: null,
        cost: 0,
        pr,
        ...(issue === null ? {} : { issue }),
        ...(item.last_error == null ? {} : { reason: item.last_error }),
        source: "ledger",
      });
    }
  }

  return rows;
}
