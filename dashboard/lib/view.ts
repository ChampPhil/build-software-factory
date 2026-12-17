import { CLEAR_CHECK, type PausedInfo } from "@bsf/shared";
import type { GuardrailEntry } from "./guardrails";
import type { LedgerFile, LedgerOpenItem, LiveFile, Pipeline, RequestKindName, WorkItemDoc, RunFile, Blocked, RepoBlock } from "./types";
import { heldByRepo } from "./blocked";
import type { IssueSummary, PullSummary } from "./github";
import { inferKindFromTitle, type PendingRequest } from "./request";
import { plainText } from "./markdown";

/**
 * The words the dashboard uses for the factory's states, and the few
 * derivations every page needs: which things are waiting on a person, and
 * what a "request" is when its parts live in four different places (the
 * ledger, the work item file, the issue and the pull request).
 *
 * All of it is plain data in, plain data out, so it is tested without a
 * browser and every page says the same thing about the same state.
 */

export const PIPE: Readonly<Record<string, string>> = {
  product_work: "Product work",
  gardening: "Gardening",
  hardening: "Hardening",
  definition: "Practices",
  conflict: "Conflict fix",
};
export const pipeName = (p: string | null | undefined): string => (p == null ? "Unknown" : (PIPE[p] ?? p.replace(/_/g, " ")));

export const STATUS: Readonly<Record<string, string>> = {
  proposed: "Proposed",
  starting: "Picking this up",
  queued: "Queued",
  paused: "Paused",
  resuming: "Resuming…",
  running: "Running",
  in_review: "In review",
  in_review_ready: "Ready to merge",
  in_review_blocked: "In review",
  pr_open: "PR open",
  blocked: "Blocked",
  passed: "Passed",
  queued_to_merge: "Merging itself",
  merged: "Merged",
  escalated: "Stuck, needs you",
  duplicate: "Duplicate",
  rejected: "Turned down",
  dropped: "Dropped",
  waiting_trust: "Waiting for your OK",
  needs_info: "Question for you",
  in_conversation: "Talking it through",
  closed: "Closed",
  stalled: "Stopped responding",
  repairing: "Fixing sandbox",
  verify_failed: "Stalled: verification failed",
};
export const statusName = (s: string): string => STATUS[s] ?? s.replace(/_/g, " ");

export interface CheckLike {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

/**
 * The one place that decides what an in-review pull request is called.
 * "Ready to merge" only when it is not a draft and the factory's combined check succeeded.
 */
export function statusLabel(
  item: { readonly status: string },
  pull: { readonly draft: boolean } | null | undefined,
  checks: readonly CheckLike[] | null | undefined,
): string {
  if (item.status !== "in_review" && item.status !== "pr_open") return statusName(item.status);
  if (pull == null || checks == null) return item.status === "pr_open" ? "PR open" : "In review";
  if (pull.draft) return "In review: still a draft";
  const clear = checks.find((x) => x.name === CLEAR_CHECK);
  if (clear === undefined || clear.status !== "completed") return `In review: waiting on ${CLEAR_CHECK}`;
  if (clear.conclusion !== "success") return `In review: ${CLEAR_CHECK} (${(clear.conclusion ?? "no result").replace(/_/g, " ")})`;
  return "Ready to merge";
}

/**
 * An issue the workflow tooling (gh-aw) files about its own failures. It is
 * the factory's health, not a request: it must not appear among requests or
 * questions, and a person must never be offered "Let the factory start it".
 */
export function isGhAwIssue(i: { readonly title: string; readonly labels: readonly { readonly name: string }[]; readonly body?: string | null }): boolean {
  return i.labels.some((l) => l.name === "agentic-workflows") || i.title.startsWith("[aw] ") || (i.body ?? "").includes("gh-aw-agentic-workflow");
}

/** Issues the factory itself raised about its own health: gh-aw failures and factory_health items. */
export function isFactoryHealthIssue(i: { readonly title: string; readonly labels: readonly { readonly name: string }[]; readonly body?: string | null }): boolean {
  return isGhAwIssue(i) || i.labels.some((l) => l.name === "factory:health");
}

export type Tone = "you" | "stop" | "busy" | "done" | "calm" | "";
export function toneOf(status: string): Tone {
  switch (status) {
    case "needs_info":
    case "in_conversation":
    case "in_review":
    case "waiting_trust":
    case "blocked":
      return "you";
    case "escalated":
    case "stalled":
    case "verify_failed":
      return "stop";
    case "paused":
      return "calm";
    case "starting":
    case "running":
    case "resuming":
    case "repairing":
    case "queued_to_merge":
      return "busy";
    case "merged":
    case "pr_open":
    case "passed":
      return "done";
    default:
      return "";
  }
}

export const OPEN_STATUSES: readonly string[] = ["proposed", "starting", "queued", "paused", "running", "in_review", "pr_open", "blocked", "queued_to_merge", "escalated", "waiting_trust", "needs_info", "in_conversation"];
export const NEEDS_STATUSES: readonly string[] = ["needs_info", "in_conversation", "in_review", "pr_open", "blocked", "escalated", "waiting_trust"];

/**
 * How long a run may go without finishing before the dashboard stops calling it "running" and asks a
 * person. A builder step alone may take 75 minutes and a request has up to three attempts, so this
 * is deliberately generous: three hours. The runner's own reaper uses six.
 */
export const STALL_MS = 3 * 3_600_000;
export const CLOSED_STATUSES: readonly string[] = ["duplicate", "rejected", "dropped", "closed"];

export const OUTCOME: Readonly<Record<string, string>> = {
  running: "Running",
  queued: "Queued",
  paused: "Paused",
  needs_info: "Question for you",
  draft_pr: "Opened a PR",
  pr_open: "PR open",
  passed: "Passed",
  blocked: "Blocked",
  merged: "Merged",
  escalated: "Handed to you",
  duplicate: "Duplicate",
  failed: "Failed",
  stalled: "Stopped responding",
  cancelled: "Cancelled",
  rejected: "Turned down",
  no_action: "Nothing to do",
  asked: "Asked a question",
  talked: "Talked it through",
  in_conversation: "Talking it through",
};
export const outcomeName = (o: string): string => OUTCOME[o] ?? o.replace(/_/g, " ");
export function outcomeTone(o: string): Tone {
  if (o === "merged" || o === "passed" || o === "pr_open") return "done";
  if (o === "failed" || o === "escalated" || o === "stalled") return "stop";
  if (o === "needs_info" || o === "in_conversation" || o === "blocked") return "you";
  if (o === "running") return "busy";
  if (o === "paused") return "calm";
  return "";
}

export const STEP: Readonly<Record<string, string>> = {
  starting: "Picking this up",
  sandbox: "Starting the sandbox",
  build: "Building",
  check: "Checking the work",
  queued: "Waiting for a slot",
  paused: "Paused for a usage limit",
  talk: "Conversation",
  triage: "Reading the request",
  brainstorm: "Talking it through",
  reproduce: "Reproducing the bug",
  spec: "Writing the spec",
  builder: "Building",
  verifier: "Checking it in the sandbox",
  briefer: "Writing the briefing",
  setup: "Setting up",
  other: "Other work",
  garden: "Nightly audit",
  hardener: "Hardening",
  scorer: "Scoring",
  gate: "At the gates",
  merge: "Merging",
};
export const stepName = (s: string): string => STEP[s] ?? s;

/** What each factory workflow is called to a person; the file names are for the runner. */
const WORKFLOW: Readonly<Record<string, string>> = {
  chat: "Chief of Staff",
  work: "Build a request",
  check: "Check pull request",
  schedule: "Scheduled maintenance",
  audit: "Audit",
  conflicts: "Fix conflicts",
  drop: "Drop a request",
  garden: "Nightly tidy",
  gates: "Gates",
  intake: "Read requests",
  merge: "Merge",
  policy: "Protect files",
  recompile: "Recompile workflows",
  review: "Self-review",
  rollup: "Write figures",
  run: "Build a request",
  setup: "Setup",
  sync: "Sync main",
  "brainstorm": "Talk it through",
  triage: "Read a request",
};

/**
 * The plain-English name of a factory workflow, from its run name or its file path.
 *
 * Anything unknown is kept as a readable version of its own name.
 *
 * raw: the workflow's name or path as GitHub reports it.
 */
export function workflowName(raw: string): string {
  const key = (raw.split("/").pop() ?? raw).replace(/\.ya?ml$/, "").replace(/^factory-/, "");
  return WORKFLOW[key] ?? key.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase());
}
/** A step's short name on a trail. */
export const stationName = (step: string, _requestKind?: string | null): string => STEP_SHORT[step] ?? step;
export const STEP_SHORT: Readonly<Record<string, string>> = {
  starting: "Start", queued: "Queue", sandbox: "Start sandbox", build: "Build", check: "Check",
};
/**
 * The steps of a run, as the runner does them: start the sandbox, build, check. Talking it through
 * happens in the chat before a run exists, so it is not a step. Every kind of work takes the same ones.
 */
export function pathFor(_pipeline: string, _requestKind?: string | null): readonly string[] {
  return ["sandbox", "build", "check"];
}

/** Where a step sits on the trail. A run that has not reported its step yet is at the first. */
export const trailAt = (step: string): number => pathFor("").indexOf(step === "starting" ? "sandbox" : step);

export const SOURCE: Readonly<Record<string, string>> = {
  issue: "an issue",
  issue_comment: "an issue comment",
  review_comment: "a review comment",
  pr: "a pull request",
  schedule: "the nightly schedule",
  ci_failure: "a CI failure on main",
  dashboard: "the dashboard",
  review: "the factory's self-review",
  conflict: "a merge conflict",
  correction: "a correction someone made",
  practice: "a practice",
};

/** "#42" → 42. Anything else, including a URL or a Slack thread, is not an issue on this repository. */
export function issueOf(ref: string | null | undefined): number | null {
  const m = /^#(\d+)$/.exec((ref ?? "").trim());
  return m === null ? null : Number(m[1]);
}

const LABEL_PIPE: Readonly<Record<string, Pipeline>> = {
  "factory:product-work": "product_work",
  "factory:gardening": "gardening",
  "factory:hardening": "hardening",
  "factory:definition": "definition",
  "factory:conflict": "conflict",
};
export function pipelineOfLabels(labels: readonly { readonly name: string }[]): Pipeline | null {
  for (const l of labels) {
    const p = LABEL_PIPE[l.name];
    if (p !== undefined) return p;
  }
  return null;
}
const has = (labels: readonly { readonly name: string }[], name: string): boolean => labels.some((l) => l.name === name);
export const isFactoryPull = (p: PullSummary): boolean => p.labels.some((l) => l.name.startsWith("factory:"));

/** People whose issues start work by themselves. Everyone else's issues are left alone. */
export const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"] as const;
export const isTrusted = (association: string): boolean => (TRUSTED as readonly string[]).includes(association);

/* ------------------------------------------------------------------ requests */

/** A request as a person thinks of it: one thing they asked for, whatever pieces it is made of. */
export interface Request {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly pipeline: Pipeline;
  readonly request_kind?: RequestKindName;
  readonly pr: number | null;
  readonly issue: number | null;
  readonly priority: "high" | "normal";
  readonly created_at: string | null;
  readonly merged_at: string | null;
  readonly open: boolean;
  readonly doc: WorkItemDoc | null;
  readonly requeues?: number;
  readonly last_error?: string | null;
  readonly pending?: PendingRequest;
  /** Set while the factory holds the request (see `lib/blocked.ts`). */
  readonly blocked?: Blocked;
  /** Set while the request waits for a usage limit to reset (its status then reads `paused`). */
  readonly pause?: { readonly paused: PausedInfo; readonly updated_at: string };
}

/** The title a person would recognise: the work item's own, else the issue's, else the id. */
export function titleOf(doc: WorkItemDoc | null | undefined, issue: IssueSummary | undefined, id: string): string {
  const raw = doc?.title ?? issue?.title ?? null;
  if (raw === null || raw.trim() === "") return `Request ${id}`;
  // Issue forms prefix the kind, which the page already says another way.
  return raw.replace(/^\[(Feature|Bug|Harden|Tidy|Hardening|Gardening|Settings)\]\s*/i, "");
}

/**
 * Every request the factory knows about, newest first: just-sent optimistic requests not yet in
 * `ledger.json`, open ones from the ledger, and recently finished ones. The ledger's own fields win
 * over the work item file because the ledger is rewritten on every transition.
 */
function docIssueNumber(doc: WorkItemDoc | null | undefined): number | null {
  const v = (doc as unknown as { issue?: unknown } | null | undefined)?.issue;
  return typeof v === "number" ? v : null;
}

export function requestsFrom(
  ledger: LedgerFile | null,
  docs: Readonly<Record<string, WorkItemDoc>>,
  issues: readonly IssueSummary[] = [],
  pending: readonly PendingRequest[] = [],
): readonly Request[] {
  const byIssue = new Map(issues.map((i) => [i.number, i]));
  const knownIssues = new Set<number>();
  if (ledger !== null) {
    for (const o of ledger.open) {
      const doc = docs[o.work_item];
      const n = issueOf(o.source_ref ?? doc?.source?.ref) ?? docIssueNumber(doc);
      if (n !== null) knownIssues.add(n);
    }
    for (const r of ledger.recent) {
      const doc = docs[r.work_item];
      const n = issueOf(doc?.source?.ref) ?? docIssueNumber(doc);
      if (n !== null) knownIssues.add(n);
    }
  }

  const out: Request[] = [];
  for (const p of pending) {
    if (knownIssues.has(p.issue)) continue;
    out.push({
      id: `issue-${p.issue}`,
      title: p.title,
      status: "starting",
      pipeline: p.pipeline,
      request_kind: p.kind,
      pr: null,
      issue: p.issue,
      priority: "normal",
      created_at: p.created_at,
      merged_at: null,
      open: true,
      doc: null,
      pending: p,
    });
  }

  if (ledger === null) return out;
  const seen = new Set<string>();
  for (const o of ledger.open) {
    seen.add(o.work_item);
    const doc = docs[o.work_item] ?? null;
    const issue = issueOf(o.source_ref ?? doc?.source?.ref) ?? docIssueNumber(doc);
    const issueObj = issue === null ? undefined : byIssue.get(issue);
    const rk = o.request_kind ?? doc?.request_kind ?? inferKindFromTitle(doc?.title ?? issueObj?.title ?? "");
    const rq = o.requeues ?? doc?.requeues;
    out.push({
      id: o.work_item,
      title: titleOf(doc, issueObj, o.work_item),
      status: o.status,
      pipeline: o.pipeline,
      ...(o.paused !== undefined && o.updated_at !== undefined ? { pause: { paused: o.paused, updated_at: o.updated_at } } : {}),
      ...(rk === undefined ? {} : { request_kind: rk }),
      pr: o.pr ?? doc?.pr ?? null,
      issue,
      priority: o.priority ?? "normal",
      created_at: o.created_at ?? doc?.created_at ?? null,
      merged_at: null,
      open: true,
      doc,
      ...(rq === undefined ? {} : { requeues: rq }),
      ...((o.blocked ?? doc?.blocked) === undefined ? {} : { blocked: (o.blocked ?? doc?.blocked)! }),
      ...(o.last_error !== undefined || doc?.last_error !== undefined ? { last_error: o.last_error ?? doc?.last_error ?? null } : {}),
    });
  }
  for (const r of ledger.recent) {
    if (seen.has(r.work_item)) continue;
    seen.add(r.work_item);
    const doc = docs[r.work_item] ?? null;
    const issue = issueOf(doc?.source?.ref) ?? docIssueNumber(doc);
    const issueObj = issue === null ? undefined : byIssue.get(issue);
    const rk = doc?.request_kind ?? inferKindFromTitle(doc?.title ?? issueObj?.title ?? "");
    out.push({
      id: r.work_item,
      title: titleOf(doc, issueObj, r.work_item),
      status: r.status,
      pipeline: doc?.pipeline ?? "product_work",
      ...(rk === undefined ? {} : { request_kind: rk }),
      pr: r.pr ?? doc?.pr ?? null,
      issue,
      priority: "normal",
      created_at: doc?.created_at ?? null,
      merged_at: r.merged_at ?? null,
      open: false,
      doc,
    });
  }
  return out;
}

/** Ids worth opening the work item file for, capped so a long history costs a fixed number of reads. */
export function requestIds(ledger: LedgerFile | null, cap = 40): readonly string[] {
  if (ledger === null) return [];
  const ids = [...ledger.open.map((o) => o.work_item), ...ledger.recent.map((r) => r.work_item)];
  return [...new Set(ids)].slice(0, cap);
}

const ORDER = ["starting", "needs_info", "in_conversation", "blocked", "escalated", "in_review", "pr_open", "waiting_trust", "proposed", "running", "queued_to_merge", "paused", "queued", "merged", "duplicate", "rejected", "dropped", "closed"];
export function sortRequests(list: readonly Request[]): readonly Request[] {
  const rank = (s: string): number => {
    const i = ORDER.indexOf(s);
    return i === -1 ? ORDER.length : i;
  };
  const time = (r: Request): number => Date.parse(r.merged_at ?? r.created_at ?? "") || 0;
  return [...list].sort((a, b) => rank(a.status) - rank(b.status) || time(b) - time(a));
}

export type RequestFilter = "open" | "needs" | "running" | "merged" | "closed" | "all";

/**
 * Which requests are waiting on a person and which have a run going, worked out once from the
 * same records the Briefing reads, so every page counts the same things.
 *
 * needing: ids of requests that appear on the Waiting on you list (a question, a change to merge, a
 *   stuck or stalled request, a draft whose checks failed, someone new asking).
 * running: ids of requests with a live run that is still making progress.
 */
export interface Signals {
  readonly needing: ReadonlySet<string>;
  readonly running: ReadonlySet<string>;
}

/** No signals at all: used before the records have loaded, and in tests that only care about status. */
export const NO_SIGNALS: Signals = { needing: new Set(), running: new Set() };

/** True when this request is on the Waiting on you list. The one definition the Briefing, Requests tabs and nav share. */
export const needsYou = (r: Pick<Request, "id">, s: Signals): boolean => s.needing.has(r.id);

/** Statuses that mean the factory itself is working or about to. */
const WORKING_STATUSES: readonly string[] = ["starting", "running", "queued", "queued_to_merge"];

/**
 * True when the factory is working on this request: the ledger says so, or a live run that is still
 * making progress exists. A request that needs a person is never also "in progress".
 */
export const inFlight = (r: Pick<Request, "id" | "status">, s: Signals): boolean =>
  !s.needing.has(r.id) && (s.running.has(r.id) || WORKING_STATUSES.includes(r.status));

export const REQUEST_FILTERS: readonly { readonly id: RequestFilter; readonly label: string; readonly fits: (r: Request, s: Signals) => boolean }[] = [
  { id: "open", label: "Open", fits: (r) => r.open },
  { id: "needs", label: "Needs you", fits: (r, s) => needsYou(r, s) },
  { id: "running", label: "In progress", fits: (r, s) => inFlight(r, s) },
  { id: "merged", label: "Merged", fits: (r) => r.status === "merged" },
  { id: "closed", label: "Closed", fits: (r) => !r.open && r.status !== "merged" },
  { id: "all", label: "All", fits: () => true },
];

/* ------------------------------------------------------------------ waiting on you */

export type Need =
  | { readonly kind: "question"; readonly item: LedgerOpenItem; readonly issue: number | null }
  | { readonly kind: "review"; readonly pull: PullSummary; readonly item: LedgerOpenItem | null }
  | { readonly kind: "practice"; readonly pull: PullSummary }
  /** A draft pull request the verifier failed, with the factory no longer working on it. `failures` are the failing lines, quoted. */
  | { readonly kind: "failed"; readonly item: LedgerOpenItem; readonly pull: PullSummary; readonly failures: readonly string[] }
  /** A run that stopped reporting progress. `live` is its status file, or null when the ledger says running and no file exists. */
  | { readonly kind: "stalled"; readonly item: LedgerOpenItem; readonly live: LiveFile | null }
  | { readonly kind: "escalated"; readonly item: LedgerOpenItem; readonly pull: PullSummary | null }
  | { readonly kind: "trust"; readonly item: LedgerOpenItem; readonly issue: number | null }
  | { readonly kind: "outside"; readonly issue: IssueSummary }
  | { readonly kind: "ask"; readonly issue: IssueSummary }
  /** A request the factory holds: a reason, and the one action that clears it. */
  | { readonly kind: "blocked"; readonly item: LedgerOpenItem; readonly blocked: Blocked }
  | { readonly kind: "guardrail"; readonly guardrail: GuardrailEntry };

/**
 * Everything that is waiting on a person, in the order it is worth their time:
 * a question first, because a person answering is the only thing holding that
 * request; then finished work to merge; then work that stopped; then strangers
 * asking; then guardrails the factory proposes.
 *
 * A request whose verifier failed on a draft pull request, and a run that stopped reporting progress,
 * are waiting on a person too: nothing else will move them. `live` and `verdicts` are optional, so a
 * caller that has not read them yet still gets the rest of the list.
 *
 * input.live: the live runs, already split into those making progress and those stalled (see `settleLive`).
 * input.verdicts: the failing verifier lines for a work item, by id (see `verdictOf`). Absent or empty means none failed.
 * input.now: the clock, for tests.
 */
export function needsFrom(input: {
  readonly ledger: LedgerFile | null;
  readonly pulls: readonly PullSummary[];
  readonly issues: readonly IssueSummary[];
  /** The guardrails waiting for a person (status proposed). */
  readonly proposed: readonly GuardrailEntry[];
  readonly live?: { readonly active: readonly LiveFile[]; readonly stalled: readonly LiveFile[] };
  readonly verdicts?: Readonly<Record<string, readonly string[]>>;
  /** Blocks read from work item files, by id, for a ledger that does not carry them. */
  readonly blocks?: Readonly<Record<string, Blocked>>;
  /** A cause that stops every request: each one that is waiting to start is listed as held by it. */
  readonly repoBlock?: RepoBlock | null;
  readonly now?: Date;
}): readonly Need[] {
  const open = input.ledger?.open ?? [];
  const byPr = new Map(open.flatMap((o) => (o.pr == null ? [] : [[o.pr, o] as const])));
  const out: Need[] = [];
  for (const item of open) {
    const own = item.blocked ?? input.blocks?.[item.work_item];
    const blocked = own ?? (input.repoBlock != null && item.status === "queued" ? heldByRepo(input.repoBlock) : undefined);
    if (blocked !== undefined) out.push({ kind: "blocked", item, blocked });
  }
  for (const item of open.filter((o) => o.status === "needs_info" || o.status === "in_conversation")) {
    out.push({ kind: "question", item, issue: issueOf(item.source_ref) });
  }
  const factory = input.pulls.filter(isFactoryPull);
  const queued = new Set((input.ledger?.merge_queue ?? []).map((m) => m.pr));
  for (const pull of factory) {
    if (has(pull.labels, "factory:definition")) continue;
    // Out of draft and cleared is the runner's hand-off: the gates passed and
    // the pipeline wants a person. One in the merge queue merges itself.
    if (!pull.draft && has(pull.labels, "factory:cleared") && !queued.has(pull.number)) {
      out.push({ kind: "review", pull, item: byPr.get(pull.number) ?? null });
    }
  }
  // A draft the verifier failed, with no run working on it, will not move by itself.
  const working = new Set((input.live?.active ?? []).map((l) => l.work_item));
  for (const item of open.filter((o) => o.status === "in_review" && o.pr != null)) {
    const pull = factory.find((p) => p.number === item.pr);
    const failures = input.verdicts?.[item.work_item] ?? [];
    if (pull !== undefined && pull.draft && !working.has(item.work_item) && failures.length > 0) out.push({ kind: "failed", item, pull, failures });
  }
  for (const pull of factory.filter((p) => has(p.labels, "factory:definition"))) out.push({ kind: "practice", pull });
  for (const item of open.filter((o) => o.status === "escalated")) {
    out.push({ kind: "escalated", item, pull: item.pr == null ? null : (factory.find((p) => p.number === item.pr) ?? null) });
  }
  // A run that stopped reporting: its status file is old, or the ledger says running and no status file exists past the stall limit.
  const stalledItems = new Set<string>();
  for (const live of input.live?.stalled ?? []) {
    const item = open.find((o) => o.work_item === live.work_item);
    if (item === undefined || stalledItems.has(item.work_item)) continue;
    stalledItems.add(item.work_item);
    out.push({ kind: "stalled", item, live });
  }
  const clock = (input.now ?? new Date()).getTime();
  for (const item of open.filter((o) => (o.status === "running" || o.status === "starting") && !working.has(o.work_item) && !stalledItems.has(o.work_item))) {
    const began = Date.parse(item.created_at ?? "");
    if (Number.isFinite(began) && clock - began > STALL_MS) out.push({ kind: "stalled", item, live: null });
  }
  const trustIssues = new Set<number>();
  for (const item of open.filter((o) => o.status === "waiting_trust")) {
    const issue = issueOf(item.source_ref);
    if (issue !== null) trustIssues.add(issue);
    out.push({ kind: "trust", item, issue });
  }
  const known = new Set(open.flatMap((o) => (issueOf(o.source_ref) === null ? [] : [issueOf(o.source_ref)!])));
  for (const issue of input.issues) {
    if (issue.pull_request !== undefined) continue;
    if (isTrusted(issue.author_association)) continue;
    if (trustIssues.has(issue.number) || known.has(issue.number)) continue;
    out.push({ kind: "outside", issue });
  }
  // A question to the factory (factory:ask) that nobody has answered yet is waiting on the factory, but the person
  // who asked it should see it is still open rather than assume it was handled.
  for (const issue of input.issues) {
    if (issue.pull_request !== undefined || !has(issue.labels, "factory:ask")) continue;
    if ((issue.comments ?? 0) > 0) continue;
    out.push({ kind: "ask", issue });
  }
  for (const guardrail of input.proposed.filter((g) => g.status === "proposed")) out.push({ kind: "guardrail", guardrail });
  return out;
}

/* ------------------------------------------------------------------ words */

export function ago(iso: string | null | undefined, now: Date = new Date()): string {
  if (iso == null) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.round((now.getTime() - t) / 1000);
  if (s < -60) return `in ${span(-s)}`;
  if (s < 45) return "just now";
  return `${span(s)} ago`;
}
function span(s: number): string {
  const m = Math.round(s / 60);
  if (m < 60) return m <= 1 ? "a minute" : `${m} minutes`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? "an hour" : `${h} hours`;
  const d = Math.round(h / 24);
  if (d < 14) return d === 1 ? "a day" : `${d} days`;
  const w = Math.round(d / 7);
  if (d < 60) return `${w} weeks`;
  return `${Math.round(d / 30)} months`;
}

/** "3 min", "1 h 20 min": for how long something took. */
export function dur(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return "";
  if (sec < 60) return `${Math.max(1, Math.round(sec))} s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r === 0 ? `${h} h` : `${h} h ${r} min`;
}

export function since(iso: string | null | undefined, now: Date = new Date()): string {
  if (iso == null) return "";
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : dur(Math.max(1, (now.getTime() - t) / 1000));
}

export function usd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "$0.00";
  // Money was spent: it must not read as nothing.
  if (n > 0 && n < 0.005) return "under $0.01";
  return n >= 100 ? `$${Math.round(n).toLocaleString("en-US")}` : `$${n.toFixed(2)}`;
}

export type BillingMode = "api_key" | "subscription" | "credits";

/**
 * Formats a run or live cost consistently across Chat, Runs, Spend, and Request views.
 * For subscription harnesses, shows "Included" plus the API-equivalent estimate when > $0.
 */
export function formatCost(
  costUsd: number | null | undefined,
  billingMode?: string | null,
  opts?: { readonly compact?: boolean },
): string {
  const n = typeof costUsd === "number" && Number.isFinite(costUsd) ? costUsd : 0;
  if (billingMode === "subscription") {
    if (n > 0) return opts?.compact ? `Included (~${usd(n)})` : `Included · ~${usd(n)} est.`;
    return "Included";
  }
  if (billingMode === "credits") {
    if (n > 0) return opts?.compact ? `Credits (~${usd(n)})` : `Copilot credits · ~${usd(n)} est.`;
    return "Copilot credits";
  }
  return usd(n);
}

/**
 * A cost as a person should read it on this plan: real money on an API key, otherwise what the plan covers.
 *
 * costUsd: the recorded figure.
 * billingMode: the plan ("api_key", "subscription", "credits"); anything else reads as real money.
 * suffix: the word after a real amount, such as "spent"; left off on a plan, where nothing was spent.
 */
export function costWords(costUsd: number | null | undefined, billingMode: string | null | undefined, suffix = ""): string {
  if (billingMode === "subscription" || billingMode === "credits") return formatCost(costUsd, billingMode, { compact: true });
  return suffix === "" ? usd(costUsd) : `${usd(costUsd)} ${suffix}`;
}

export function pct(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return "";
  return `${(n * 100).toFixed(digits)}%`;
}

export function clock(iso: string | null | undefined): string {
  if (iso == null) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date();
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(" ", " ").toLowerCase();
  if (d.toDateString() === today.toDateString()) return time;
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

export function day(iso: string | null | undefined): string {
  if (iso == null) return "";
  // A bare date is a calendar day, not midnight UTC, so it must not shift a day west of Greenwich.
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00Z` : iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** A local clock time for a cron hour stored in UTC. */
export function hourLocal(utcHour: number, ref: Date = new Date()): string {
  const d = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate(), utcHour));
  return d.toLocaleTimeString("en-US", { hour: "numeric" }).replace(" ", " ").toLowerCase();
}

/** "1:00 am (06:00 UTC)": the local time first, the UTC hour in the style the workflow file uses. */
export function hourLabel(utcHour: number, ref: Date = new Date()): string {
  const local = hourLocal(utcHour, ref).replace(/^(\d+)/, "$1:00");
  return `${local} (${String(utcHour).padStart(2, "0")}:00 UTC)`;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
/** Small counts as words at the start of a sentence, the way a person writes them. */
export const countWord = (n: number): string => WORDS[n] ?? n.toLocaleString("en-US");

/** A greeting line that says when it is, for the top of the briefing. */
export function whenLine(now: Date = new Date()): string {
  const dayName = now.toLocaleDateString("en-US", { weekday: "long" });
  const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(" ", " ").toLowerCase();
  return `${dayName}, ${time}.`;
}

/** The runs that belong to one request, newest first. */
export function runsFor(runs: readonly RunFile[], workItem: string): readonly RunFile[] {
  return runs.filter((r) => r.work_item === workItem).sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
}

/**
 * How many runs a request has had, counting one still going: a run writes its
 * run file only when it ends, so its live record is all there is until then.
 * (The Runs tab said 0 beside "Reading the request · 11 min so far".)
 */
export function runCount(recorded: readonly { readonly id: string }[], going: readonly { readonly run: string; readonly work_item: string }[], workItem: string): number {
  return runTotals(recorded.map((r) => ({ id: r.id, cost_usd: 0 })), going, workItem).count;
}

/**
 * A request's runs and what they have spent, a run still going included: its
 * settled steps are on its live record until its run file is written.
 * (The details said "$0.00 over 0 runs" while a run was building.)
 */
export function runTotals(
  recorded: readonly { readonly id: string; readonly cost_usd: number }[],
  going: readonly { readonly run: string; readonly work_item: string; readonly cost_usd_so_far?: number | undefined }[],
  workItem: string,
): { readonly count: number; readonly spentUsd: number; readonly going: boolean } {
  const ids = new Set(recorded.map((r) => r.id));
  let spentUsd = recorded.reduce((n, r) => n + r.cost_usd, 0);
  let live = false;
  for (const g of going) {
    if (g.work_item !== workItem || ids.has(g.run)) continue;
    ids.add(g.run);
    live = true;
    spentUsd += g.cost_usd_so_far ?? 0;
  }
  return { count: ids.size, spentUsd, going: live };
}

/** A run's id, short enough to say: "run-0031" stays, a ULID loses its prefix. */
export const shortRun = (id: string): string => id.replace(/^run_/, "").toLowerCase();

/** The summary lines at the top of a factory pull request body, before the first heading. */
export function summaryOf(body: string | null | undefined, max = 5): readonly string[] {
  if (body == null) return [];
  const lines: string[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#") && lines.length > 0) break;
    if (line === "" || line.startsWith("#") || line.startsWith("<!--") || line.startsWith("|") || line.startsWith("```")) continue;
    // A description written as a block quote starts every line with ">"; bullets and numbers are marks too.
    const bare = line.replace(/^(>\s*)+/, "").replace(/^[-*]\s+/, "").replace(/^\d+[.)]\s+/, "");
    const clean = plainText(bare);
    if (clean !== "") lines.push(clean);
    if (lines.length >= max) break;
  }
  return lines;
}
