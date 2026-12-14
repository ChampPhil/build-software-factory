import type { FactoryStore } from "../lib/store.js";

/**
 * A request's history, and the one rule that stops a request that keeps failing.
 *
 * What a failed attempt taught belongs to the request (the issue a person
 * wrote), not to the attempt or to the work item that held it. A new work item
 * for the same issue, after a retry or a restart, starts from this history
 * instead of from nothing. The stop rule reads the same history, so every
 * pipeline stops after the same number of failed attempts.
 */

/** Failed attempts at one request, with no merge, before the factory stops and asks a person. */
export const DEFAULT_REQUEST_ATTEMPTS = 3;

/** The longest history kept; the oldest entries go first. */
const MAX_ENTRIES = 40;

/** What a reader gets: the newest entries, each clipped. */
const READER_ENTRIES = 12;

export const historyPath = (key: string): string => `request-history/${key}.json`;

export type HistoryKind =
  /** An attempt's change did not pass: the gates and the verifier's findings. */
  | "attempt_failed"
  /** A pull request ended: merged, closed by a person, or closed by the factory. */
  | "pr_closed"
  /** A trusted reviewer asked for a change. */
  | "reviewer_asked"
  /** The factory stopped trying. Attempts after this start a new count. */
  | "stopped";

export interface HistoryFinding {
  readonly check: string;
  readonly route?: string;
  readonly expected?: string;
  readonly observed: string;
}

export interface HistoryEntry {
  readonly at: string;
  readonly work_item: string;
  readonly kind: HistoryKind;
  readonly attempt?: number;
  readonly pr?: number | null;
  readonly head_sha?: string;
  /** The gates that did not pass, in their own words. */
  readonly gates?: readonly { readonly check: string; readonly title: string | null }[];
  /** What the verifier found, promise by promise. */
  readonly findings?: readonly HistoryFinding[];
  /** Plain words: why a PR closed, what a reviewer asked, why the factory stopped. */
  readonly note?: string;
}

export interface RequestHistory {
  readonly schema: "request-history/1";
  readonly request: string;
  readonly entries: readonly HistoryEntry[];
}

/**
 * The name a request's history is filed under: the issue the work item came
 * from, which stays the same across work items. An item with no source has
 * only itself.
 */
export function requestKey(item: { readonly id: string; readonly source?: { readonly ref?: string | null } }): string {
  const ref = item.source?.ref;
  const raw = typeof ref === "string" && ref.trim() !== "" ? ref.trim() : item.id;
  return raw.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120);
}

export async function readHistory(store: FactoryStore, item: { readonly id: string; readonly source?: { readonly ref?: string | null } }): Promise<RequestHistory> {
  const key = requestKey(item);
  // Absent is an empty history. One that is stored and cannot be read stops the step: starting from an empty one would write over what the request has learned.
  const stored = await store.data.readJson<RequestHistory>(historyPath(key));
  return stored?.schema === "request-history/1" && Array.isArray(stored.entries) ? stored : { schema: "request-history/1", request: key, entries: [] };
}

/**
 * The history with entries added. An attempt that failed on a commit already
 * recorded is not recorded twice (the retry path and the run both see it).
 */
export function withEntries(history: RequestHistory, add: readonly HistoryEntry[]): RequestHistory {
  const entries = [...history.entries];
  for (const e of add) {
    const dup = entries.some((o) => o.kind === e.kind && o.work_item === e.work_item && o.head_sha !== undefined && o.head_sha === e.head_sha);
    const dupPr = e.kind === "pr_closed" && entries.some((o) => o.kind === "pr_closed" && o.pr === e.pr && o.work_item === e.work_item);
    if (!dup && !dupPr) entries.push(e);
  }
  return { ...history, entries: entries.slice(-MAX_ENTRIES) };
}

/** The entries since the factory last stopped: the ones the stop rule counts. */
function sinceStop(history: RequestHistory): readonly HistoryEntry[] {
  const at = history.entries.map((e) => e.kind).lastIndexOf("stopped");
  return history.entries.slice(at + 1);
}

/** Failed attempts at this request since the last stop, with no merge between. */
export function failedAttempts(history: RequestHistory): number {
  const recent = sinceStop(history);
  const merged = recent.map((e) => (e.kind === "pr_closed" && e.note?.startsWith("merged") === true ? 1 : 0)).lastIndexOf(1);
  return recent.slice(merged + 1).filter((e) => e.kind === "attempt_failed").length;
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

/** A short phrase for what failed in an entry. */
function whatFailed(e: HistoryEntry): string {
  const found = (e.findings ?? []).map((f) => `${f.check}${f.route === undefined ? "" : ` on ${f.route}`}: ${clip(f.observed, 160)}`);
  const gates = (e.gates ?? []).map((g) => `${g.check}: ${g.title ?? "failed"}`);
  return (found.length > 0 ? found : gates).slice(0, 3).join("; ");
}

/**
 * The plain-words reason the factory stops, in a person's terms: how many
 * times it tried, and what failed. `now` is the attempt that just failed.
 */
export function stopReason(history: RequestHistory, now: HistoryEntry, limit: number): string {
  const tried = failedAttempts(withEntries(history, [now]));
  const latest = whatFailed(now);
  return (
    `tried ${tried} time${tried === 1 ? "" : "s"} and none was merged (the limit is ${limit})` +
    (latest === "" ? "" : `. The last time it failed on: ${latest}`) +
    ". Change the request, or ask it to try again"
  );
}

/**
 * Whether this request has used up its attempts. The attempt that just failed
 * counts. One rule for every pipeline.
 */
export function shouldStop(history: RequestHistory, now: HistoryEntry, limit: number): boolean {
  return failedAttempts(withEntries(history, [now])) >= limit;
}

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 200);
/** Same promise, same reason: the check, and where it failed or else what was seen. */
const sameThing = (a: HistoryFinding, b: HistoryFinding): boolean => a.check === b.check && (a.route !== undefined && b.route !== undefined ? a.route === b.route : norm(a.observed) === norm(b.observed));

/** The findings that already failed in an earlier attempt of this request. */
export function repeatedFindings(history: RequestHistory, findings: readonly HistoryFinding[]): readonly HistoryFinding[] {
  const earlier = sinceStop(history).filter((e) => e.kind === "attempt_failed").flatMap((e) => e.findings ?? []);
  return findings.filter((f) => earlier.some((o) => sameThing(o, f)));
}

/** The promises that failed before, for the verifier to check first. Newest first, no duplicates. */
export function earlierFailures(history: RequestHistory): readonly (HistoryFinding & { readonly times_failed: number })[] {
  const out: (HistoryFinding & { times_failed: number })[] = [];
  for (const e of [...sinceStop(history)].reverse()) {
    if (e.kind !== "attempt_failed") continue;
    for (const f of e.findings ?? []) {
      const same = out.find((o) => sameThing(o, f));
      if (same !== undefined) same.times_failed += 1;
      else out.push({
        ...f,
        ...(f.expected === undefined ? {} : { expected: clip(f.expected, 500) }),
        observed: clip(f.observed, 500),
        times_failed: 1,
      });
    }
  }
  return out.slice(0, 10);
}

/** The failures, in the shape the builder's gate-failure file already carries. */
export function failureHistory(history: RequestHistory, exceptHead?: string): readonly { attempt: number; head_sha: string; items: { check: string; title: string | null }[]; findings: HistoryFinding[] }[] {
  return history.entries
    .filter((e) => e.kind === "attempt_failed" && e.head_sha !== exceptHead)
    .slice(-6)
    .map((e) => ({
      attempt: e.attempt ?? 0,
      head_sha: e.head_sha ?? "",
      items: (e.gates ?? []).map((g) => ({ check: g.check, title: g.title })),
      findings: (e.findings ?? []).map((f) => ({ ...f })),
    }));
}

/** What every role reads at the start of an attempt: the newest entries, clipped. */
export function condense(history: RequestHistory): { readonly earlier: readonly Record<string, unknown>[]; readonly note: string } | null {
  if (history.entries.length === 0) return null;
  const earlier = history.entries.slice(-READER_ENTRIES).map((e) => ({
    when: e.at,
    what: e.kind,
    ...(e.attempt === undefined ? {} : { attempt: e.attempt }),
    ...(e.pr == null ? {} : { pr: e.pr }),
    ...(e.kind === "attempt_failed" ? { failed_on: whatFailed(e) } : {}),
    ...(e.note === undefined ? {} : { note: clip(e.note, 400) }),
  }));
  return {
    note: "What earlier attempts at this same request found, oldest first. Do not repeat an approach that already failed.",
    earlier,
  };
}
