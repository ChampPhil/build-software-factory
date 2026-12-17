import { isPausedItem, viewStatus } from "./paused";
import { plainStoredReason, type RunDoc, type StateDoc, type WorkItemDoc as ItemDoc } from "@bsf/shared";
import type {
  Blocked, DailyPoint, IndexFile, LedgerFile, LedgerOpenItem, PipelineMetrics, StoredRoleReport, WorkItemDoc,
} from "./types";

/**
 * What the dashboard shows, worked out from the records the factory really writes.
 *
 * The factory writes `state.json` (open work and recent runs), `items/<id>.json`, `runs/<id>.json`
 * and `budget.json`. Every panel is built from those, here, so a panel can never wait for a file
 * nothing writes. A figure these records cannot give (a revert rate, a count of merges that needed
 * no edits) is left out, not guessed.
 */

/** The queue and status list, from the open items and the pull requests waiting to merge. */
export function ledgerFromState(state: StateDoc | null): LedgerFile | null {
  if (state === null) return null;
  const open: LedgerOpenItem[] = state.open_items.map((i) => ({
    work_item: i.id,
    pipeline: i.pipeline,
    // A request waiting for a usage limit is queued in the records, but it is not waiting for a slot: it has its own name.
    status: viewStatus(i),
    ...(isPausedItem(i) ? { paused: i.paused } : {}),
    created_at: i.created_at,
    updated_at: i.updated_at,
    pr: i.pr,
    source_ref: i.issue === null ? null : `#${i.issue}`,
    last_error: i.blocked_reason,
  }));
  const merged = state.recent_runs
    .filter((r) => r.outcome === "passed" && r.pr !== null)
    .map((r) => ({ work_item: r.work_item, status: "merged", pr: r.pr, ...(r.ended_at === null ? {} : { merged_at: r.ended_at }) }));
  return {
    schema: "state/1",
    updated_at: state.updated_at,
    open,
    recent: merged,
    merge_queue: state.merge_queue.map((pr) => ({ pr, eligible_at: state.updated_at })),
  };
}

const DAY = 86_400_000;

function percentile(sorted: readonly number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/**
 * The figures page, from the last 30 days of runs.
 *
 * A run that passed counts as merged work. The typical and slowest times are the 50th and 90th
 * percent of those runs' durations. The monthly budget comes from the settings, so it is passed in.
 */
export function indexFromState(state: StateDoc | null, monthlyBudgetUsd: number | null, now: Date = new Date()): IndexFile | null {
  if (state === null) return null;
  const cutoff = now.getTime() - 30 * DAY;
  const window = state.recent_runs.filter((r) => Date.parse(r.started_at) >= cutoff);
  const passed = window.filter((r) => r.outcome === "passed");
  const durations = passed.map((r) => r.duration_sec).sort((a, b) => a - b);
  const byPipeline: Record<string, PipelineMetrics> = {};
  for (const r of window) {
    const cur = byPipeline[r.pipeline] ?? {};
    byPipeline[r.pipeline] = {
      runs: (cur.runs ?? 0) + 1,
      merged: (cur.merged ?? 0) + (r.outcome === "passed" ? 1 : 0),
      spend_usd: Math.round(((cur.spend_usd ?? 0) + r.cost_usd) * 100) / 100,
    };
  }
  const days = new Map<string, { runs: number; merged: number; spend_usd: number }>();
  for (const r of window) {
    const day = r.started_at.slice(0, 10);
    const cur = days.get(day) ?? { runs: 0, merged: 0, spend_usd: 0 };
    days.set(day, { runs: cur.runs + 1, merged: cur.merged + (r.outcome === "passed" ? 1 : 0), spend_usd: Math.round((cur.spend_usd + r.cost_usd) * 100) / 100 });
  }
  const daily: DailyPoint[] = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v }));
  const p50 = percentile(durations, 0.5);
  const p90 = percentile(durations, 0.9);
  return {
    schema: "state/1",
    updated_at: state.updated_at,
    metrics: {
      window_days: 30,
      runs: window.length,
      merged: passed.length,
      escalated: window.filter((r) => r.outcome === "failed" || r.outcome === "blocked").length,
      ...(p50 === undefined ? {} : { cycle_time_p50_sec: p50 }),
      ...(p90 === undefined ? {} : { cycle_time_p90_sec: p90 }),
      spend_usd: Math.round(window.reduce((n, r) => n + r.cost_usd, 0) * 100) / 100,
      ...(monthlyBudgetUsd === null ? {} : { budget_usd: monthlyBudgetUsd }),
      by_pipeline: byPipeline,
    },
    daily,
    recent_runs: state.recent_runs.map((r) => r.id),
  };
}

/** The part of a request's record the request page reads, from `items/<id>.json`. */
export function workItemFromItem(item: ItemDoc): WorkItemDoc {
  const blocked: Blocked | undefined =
    // A sandbox that could not be fixed says so in its own words, under the request's own status.
    item.blocked_reason === null || item.blocked_reason === "" || item.repair !== undefined
      ? undefined
      : { kind: "person", who: "you", reason: plainStoredReason(item.blocked_reason), action: "Review in chat or on the pull request.", since: item.updated_at, ref: null };
  return {
    id: item.id,
    created_at: item.created_at,
    pipeline: item.pipeline,
    title: item.title,
    body: item.spec_markdown,
    status: item.status,
    pr: item.pr,
    parent: null,
    source: { kind: item.chat_id ? "chat" : item.issue !== null ? "issue" : item.pipeline === "gardening" || item.pipeline === "hardening" ? "schedule" : "factory", ref: item.issue === null ? null : `#${item.issue}`, actor: "" },
    ...(blocked === undefined ? {} : { blocked }),
  };
}

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const dirName = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * The proof a finished run kept, shaped as the per-role reports the proof views read.
 *
 * The verifier's report holds what it wrote about the change as one line per check (a line that
 * begins FAIL or PASS is read as a verdict) and the files it kept. The builder's holds its own
 * summary and files. Only the last attempt is shown: it is the one that became the change.
 */
export function reportsFromRun(run: RunDoc | null): readonly { readonly role: string; readonly report: StoredRoleReport }[] {
  const last = run?.attempts[run.attempts.length - 1];
  if (run === null || last === undefined) return [];
  const out: { role: string; report: StoredRoleReport }[] = [];
  const stored = run.ended_at ?? run.started_at;
  const filesOf = (role: "builder" | "verifier" | "presenter") => {
    const media = last.media.filter((m) => m.role === role);
    const prefix = media[0] === undefined ? "" : dirName(media[0].path);
    return {
      prefix,
      blocks: media.map((m) => ({ type: "file" as const, file: m.path.startsWith(`${prefix}/`) ? baseName(m.path) : m.path, caption: m.caption ?? m.name })),
    };
  };
  const verifier = filesOf("verifier");
  const verifierLines = last.verifier_breakdown.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (last.verifier_verdict !== "skip" || verifier.blocks.length > 0) {
    out.push({
      role: "verifier",
      report: {
        role: "verifier",
        attempt: last.attempt,
        media_prefix: verifier.prefix,
        stored_at: stored,
        report: {
          problems: last.verifier_verdict === "fail" ? [{ what: verifierLines[0] ?? "The independent check failed.", blocks: true, next: "retry" }] : [],
          blocks: [...verifier.blocks, ...verifierLines.map((text) => ({ type: "text", text }))],
        },
      },
    });
  }
  const builder = filesOf("builder");
  const presenter = filesOf("presenter");
  if (last.builder_report.trim() !== "" || builder.blocks.length > 0 || presenter.blocks.length > 0) {
    out.push({
      role: "builder",
      report: {
        role: "builder",
        attempt: last.attempt,
        media_prefix: builder.prefix || presenter.prefix,
        stored_at: stored,
        report: {
          summary: last.builder_report.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "").slice(0, 3),
          blocks: [...builder.blocks, ...presenter.blocks],
        },
      },
    });
  }
  return out;
}
