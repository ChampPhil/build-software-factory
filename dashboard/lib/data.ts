"use client";

import type { ChatDoc, LiveDoc, StateDoc } from "@bsf/shared";
import type { BudgetFile, StepRecord } from "./spend";
import type { AuditFile } from "./audit";
import { isFactoryHealthIssue } from "./view";
import { verdictOf } from "./truth";
import { routingCandidates } from "./routing";
import { FACTORY_YAML } from "./settings";

import { questionFrom, type Waiting } from "./questions";
import { readFirstRequest, type FirstRequest } from "./request";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Summary } from "./talk";
import { GitHubClient, GitHubHttpError, type Auth, type PullSummary, type IssueSummary, type PullDetail, type PullFile, type CheckRunSummary, type WorkflowSummary, type WorkflowRunSummary } from "./github";
import type { IssueComment } from "./questions";
import { demoFetch, isDemo } from "./demo";
import { parseAudit, parseGuardrailList, type GardenAudit, type GuardrailEntry } from "./guardrails";
import type {
  IndexFile, LedgerFile, LiveFile, ActivityDoc, RunFile, BaselinesFile, CoverageFile,
  ReviewFile, StoredRoleReport, WorkItemDoc, StandingGoalsFile, LedgerOpenItem, RepoBlock,
} from "./types";

/**
 * Reading the factory's records, with the refresh rates the spec asks for:
 * the index every 60s, the ledger every 15s on the pages that show open work,
 * and the live status files every 5s.
 *
 * Polling stops when the tab is hidden. A dashboard left open on a second
 * monitor should not spend the user's rate limit all day.
 */

export type Loaded<T> =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly data: T; readonly at: Date }
  | { readonly state: "error"; readonly error: string; readonly retry: () => void };

export function useClient(auth: Auth | null): GitHubClient | null {
  const [client, setClient] = useState<GitHubClient | null>(null);
  // The two fields rather than the object: a caller that rebuilds an equal
  // `auth` on every render would otherwise make a new client each time, and
  // every poller downstream would restart.
  const token = auth?.token ?? null;
  const repo = auth?.repo ?? null;
  useEffect(() => {
    // Demo mode hands the same client a stand-in for GitHub, so every page runs its real code.
    setClient(
      token === null || repo === null
        ? null
        : new GitHubClient({ token, repo }, isDemo(token, repo) ? demoFetch() : undefined),
    );
  }, [token, repo]);
  return client;
}

function useVisible(): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const onChange = (): void => setVisible(!document.hidden);
    onChange();
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

export function usePolled<T>(
  load: (() => Promise<T>) | null,
  everyMs: number,
  deps: readonly unknown[] = [],
): Loaded<T> {
  const [result, setResult] = useState<Loaded<T>>({ state: "loading" });
  const visible = useVisible();
  const tick = useRef(0);
  // `load` is a new closure on every render. Keeping it in a ref, and keying
  // the effect on the caller's `deps` instead, stops each result from starting
  // the next request. Each call site lists what its `load` depends on.
  const loadRef = useRef(load);
  loadRef.current = load;
  const hasLoad = load !== null;

  const run = useCallback(async () => {
    const current = loadRef.current;
    if (current === null) return;
    const mine = ++tick.current;
    try {
      const data = await current();
      if (tick.current === mine) setResult({ state: "ready", data, at: new Date() });
    } catch (err) {
      if (tick.current !== mine) return;
      const message =
        err instanceof GitHubHttpError ? err.human : ((err as Error).message ?? "Something went wrong.");
      setResult({ state: "error", error: message, retry: () => void run() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps]);

  useEffect(() => {
    if (!hasLoad) {
      tick.current += 1;
      setResult({ state: "loading" });
      return;
    }
    void run();
    if (!visible) return;
    const id = setInterval(() => void run(), everyMs);
    return () => clearInterval(id);
  }, [run, everyMs, visible, hasLoad]);

  return result;
}

/** One row on the settings screen. It has a name and where it was read. No value. */
export interface WaitingSetting {
  readonly name: string;
  readonly where: string;
  readonly decision: "missing" | "use" | "fake" | "ignore" | "replace" | "sandbox";
  readonly client: boolean;
}

/** The file the settings screen reads. It has no secret values. */
export interface WaitingSettings {
  readonly names: readonly WaitingSetting[];
  readonly dynamic: readonly string[];
  readonly sign_in: readonly string[];
  readonly waiting: number;
}

/**
 * The settings that are waiting on a decision.
 *
 * client: the signed-in dashboard, or null before sign-in.
 * version: bumps after a save so the list is read again.
 * Returns the wait file, or null when this repository has not scanned yet.
 */
export function useWaitingSettings(client: GitHubClient | null, version: number): Loaded<WaitingSettings | null> {
  const load = client === null ? null : () => client.fileFromRef<WaitingSettings>("env/wait.json");
  return usePolled(load, 15_000, [client?.repo, version]);
}

export function useIndex(client: GitHubClient | null, version = 0): Loaded<IndexFile | null> {
  const load = client === null ? null : () => client.fileFromRef<IndexFile>("index.json");
  return usePolled(load, 60_000, [client?.repo, version]);
}

/**
 * The runner's monthly spend ledger, `budget.json` on the factory data ref.
 *
 * Same read as index.json and ledger.json. Null when the file is not there
 * yet. The Spend page uses it so an empty `recent_runs` list cannot hide
 * charges that were written here, including setup.
 *
 * client: the signed-in GitHub client, or null before sign-in.
 */
/** The latest audit's verdict, as `bsf audit` records it. */
export function useAuditFile(client: GitHubClient | null, version = 0): Loaded<AuditFile | null> {
  const load = client === null ? null : () => client.fileFromRef<AuditFile>("audit.json").catch(() => null);
  return usePolled(load, 60_000, [client?.repo, version]);
}

export function useBudget(client: GitHubClient | null, version = 0): Loaded<BudgetFile | null> {
  const load = client === null ? null : () => client.fileFromRef<BudgetFile>("budget.json");
  return usePolled(load, 60_000, [client?.repo, version]);
}

/** The block that covers every request, when GitHub is refusing to start jobs (`blocks/repo.json`). */
export function useRepoBlock(client: GitHubClient | null, version = 0): Loaded<RepoBlock | null> {
  const load = client === null ? null : () => client.fileFromRef<RepoBlock>("blocks/repo.json").catch(() => null);
  return usePolled(load, 30_000, [client?.repo, version]);
}

export function useLedger(client: GitHubClient | null, fast = false, version = 0): Loaded<LedgerFile | null> {
  const load = client === null ? null : () => client.fileFromRef<LedgerFile>("ledger.json");
  return usePolled(load, fast ? 15_000 : 60_000, [client?.repo, fast, version]);
}

/**
 * Polls active run records (`live/<runId>.json` on `refs/factory/data`), falling back to legacy
 * `refs/factory/live/*` refs when no files are listed under `live/` on the data ref.
 *
 * @param client - Signed-in GitHub client, or `null` before sign-in.
 * @param version - Bumped after user actions or data-ref ETag changes for immediate refresh.
 * @returns Loaded array of active `LiveFile` records.
 */
export function useLive(client: GitHubClient | null, version = 0): Loaded<readonly LiveFile[]> {
  const load =
    client === null
      ? null
      : async (): Promise<readonly LiveFile[]> => {
          const names = await client.listFromRef("live").catch(() => [] as readonly string[]);
          if (names.length > 0) {
            const files = await Promise.all(
              names
                .filter((name) => name.endsWith(".json"))
                .map((name) => client.fileFromRef<LiveFile>(`live/${name}`).catch(() => null)),
            );
            return files.filter((f): f is LiveFile => f !== null);
          }
          // Legacy fallback for fixtures or older runners still writing `refs/factory/live/<runId>`.
          const refs = await client.liveRefs().catch(() => []);
          const files = await Promise.all(
            refs
              .filter((r) => !r.ref.includes("/live/chat_") && !r.ref.includes("/live/warm_"))
              .map(async (r) => {
                const raw = await client.fileFromRef<Record<string, unknown>>("status.json", r.ref).catch(() => null);
                if (!raw) return null;
                if (raw["kind"] === "chat") return null;
                const workItem = typeof raw["work_item"] === "string" ? raw["work_item"] : null;
                const runId = typeof raw["run"] === "string" ? raw["run"] : (typeof raw["id"] === "string" ? raw["id"] : null);
                if (!workItem || !runId) return null;
                return {
                  ...raw,
                  run: runId,
                  work_item: workItem,
                  pipeline: typeof raw["pipeline"] === "string" ? raw["pipeline"] : "product_work",
                  step: typeof raw["step"] === "string" ? raw["step"] : (typeof raw["stage"] === "string" ? raw["stage"] : "running"),
                  started_at: typeof raw["started_at"] === "string" ? raw["started_at"] : (typeof raw["updated_at"] === "string" ? raw["updated_at"] : ""),
                } as unknown as LiveFile;
              }),
          );
          return files.filter((f): f is LiveFile => f !== null);
        };
  return usePolled(load, 5_000, [client?.repo, version]);
}

export function useGuardrails(client: GitHubClient | null): Loaded<{
  /** The list, or null when the repository has none yet. */
  readonly list: readonly GuardrailEntry[] | null;
  readonly baselines: BaselinesFile | null;
  readonly coverage: CoverageFile | null;
  /** The last whole-codebase check, or null when none has run. */
  readonly audit: GardenAudit | null;
}> {
  const load =
    client === null
      ? null
      : async () => {
          // The list, the old cases and the coverage floor are files in the repo, changed by reviewed
          // PRs. The last audit is the factory's own record, on the data ref.
          const [listFile, baselines, coverage, audit] = await Promise.all([
            client.textFromRepo(".factory/guardrails/guardrails.yaml"),
            client.fileFromRepo<BaselinesFile>(".factory/guardrails/baselines.json"),
            client.fileFromRepo<CoverageFile>(".factory/guardrails/coverage.json"),
            client.fileFromRef<unknown>("garden/audit.json"),
          ]);
          return { list: parseGuardrailList(listFile?.text ?? null), baselines, coverage, audit: parseAudit(audit) };
        };
  return usePolled(load, 60_000, [client?.repo]);
}

/**
 * What the Improvement page needs: the recent reviews.
 *
 * Polled slowly, because a review happens every few days, not every minute,
 * and only the most recent few are read in full: a factory a year old would
 * otherwise fetch hundreds of files to draw one page.
 */
export function useImprovement(client: GitHubClient | null): Loaded<{
  readonly reviews: readonly ReviewFile[];
}> {
  const load =
    client === null
      ? null
      : async () => {
          const reviewNames = await client.listFromRef("reviews");
          const reviews = await Promise.all(
            reviewNames.slice(0, 10).map((n) => client.fileFromRef<ReviewFile>(`reviews/${n}`)),
          );
          return { reviews: reviews.filter((r): r is ReviewFile => r !== null) };
        };
  return usePolled(load, 300_000, [client?.repo]);
}

/** What each step of a finished run showed. The files never change once written. */
export function useActivity(client: GitHubClient | null, paths: readonly string[]): Loaded<readonly ActivityDoc[]> {
  const load =
    client === null
      ? null
      : async () => {
          const found = await Promise.all(paths.map((p) => client.fileFromRef<ActivityDoc>(p)));
          return found.filter((d): d is ActivityDoc => d !== null && d.schema === "activity/1");
        };
  return usePolled(load, 3_600_000, [client?.repo, paths.join("|")]);
}

export function useRun(client: GitHubClient | null, id: string | null): Loaded<RunFile | null> {
  const load =
    client === null || id === null ? null : () => client.fileFromRef<RunFile>(`runs/${id}.json`);
  return usePolled(load, 60_000, [client?.repo, id]);
}

/** What the verifier kept as proof for a work item: screenshots, recordings, logs. */
export function useVerifierReport(client: GitHubClient | null, workItem: string | null): Loaded<StoredRoleReport | null> {
  const load =
    client === null || workItem === null
      ? null
      : () => client.fileFromRef<StoredRoleReport>(`reports/${workItem}/verifier.json`);
  return usePolled(load, 60_000, [client?.repo, workItem]);
}

/** The roles whose stored reports carry proof media, in the order a reviewer reads them. */
export const PROOF_ROLES = ["verifier", "builder", "hardener", "briefer"] as const;

/**
 * Every stored report with proof for a request: the verifier's, then the
 * builder's and the hardener's. The dashboard plays each one's recordings,
 * because GitHub only plays videos uploaded to it and the PR shows a poster.
 *
 * client: the signed-in GitHub client, or null before sign-in.
 * workItem: the request's id, or null when it has none.
 */
export function useProofReports(client: GitHubClient | null, workItem: string | null): Loaded<readonly { readonly role: string; readonly report: StoredRoleReport }[]> {
  const load =
    client === null || workItem === null
      ? null
      : async () => {
          const found = await Promise.all(
            PROOF_ROLES.map(async (role) => ({ role, report: await client.fileFromRef<StoredRoleReport>(`reports/${workItem}/${role}.json`).catch(() => null) })),
          );
          return found.filter((f): f is { role: (typeof PROOF_ROLES)[number]; report: StoredRoleReport } => f.report !== null);
        };
  return usePolled(load, 60_000, [client?.repo, workItem]);
}

/**
 * The evidence manifest the verifier and builder wrote for a request (`reports/<id>/manifest.json`), or null when none was written.
 *
 * client: the signed-in GitHub client, or null before sign-in.
 * workItem: the request's id, or null when it has none.
 */
export function useProofManifest(client: GitHubClient | null, workItem: string | null): Loaded<unknown> {
  const load = client === null || workItem === null ? null : () => client.fileFromRef<unknown>(`reports/${workItem}/manifest.json`).catch(() => null);
  return usePolled(load, 60_000, [client?.repo, workItem]);
}

/**
 * The failing verifier lines for a set of requests, keyed by work item id.
 *
 * Reads `reports/<id>/verifier.json` for each id and keeps only the lines the verifier marked FAIL
 * (see `verdictOf`). A request whose report is missing or has no failing line is simply absent. Null
 * load, so no read at all, when `ids` is empty; callers treat that as "nothing to wait for".
 *
 * client: the signed-in GitHub client, or null before sign-in.
 * ids: work items to read, usually in-review requests whose pull request is still a draft.
 */
export function useVerdicts(client: GitHubClient | null, ids: readonly string[]): Loaded<Readonly<Record<string, readonly string[]>>> {
  const key = ids.join(",");
  const load =
    client === null || ids.length === 0
      ? null
      : async () => {
          const reports = await Promise.all(ids.map(async (id) => [id, await client.fileFromRef<StoredRoleReport>(`reports/${id}/verifier.json`).catch(() => null)] as const));
          return Object.fromEntries(reports.flatMap(([id, r]) => {
            const failures = verdictOf(r).failures;
            return failures.length === 0 ? [] : [[id, failures] as const];
          }));
        };
  return usePolled(load, 60_000, [client?.repo, key]);
}

/** What the factory asked, for each item waiting on an answer. Keyed by issue number. */
export function useQuestions(
  client: GitHubClient | null,
  waiting: readonly Waiting[],
): Loaded<Readonly<Record<number, string | null>>> {
  const issues = waiting.flatMap((w) => (w.issue === null ? [] : [w.issue]));
  const load =
    client === null || issues.length === 0
      ? null
      : async () => {
          const entries = await Promise.all(
            issues.map(async (n) => [n, questionFrom(await client.issueComments(n))] as const),
          );
          return Object.fromEntries(entries);
        };
  return usePolled(load, 30_000, [client?.repo, issues.join(",")]);
}

/** The first request setup left, offered only while the factory has done nothing yet. */
export function useFirstRequest(client: GitHubClient | null, empty: boolean): Loaded<FirstRequest | null> {
  const load =
    client === null || !empty
      ? null
      : async () => readFirstRequest(await client.fileFromRepo<unknown>(".factory/first-request.json"));
  return usePolled(load, 120_000, [client?.repo, empty]);
}

/** The factory's settings, as the Factory page's controls read them. Bump `version` to read again after a change. */
export function useFactorySettings(client: GitHubClient | null, version = 0): Loaded<string | null> {
  const load = client === null ? null : async () => (await client.textFromRepo(FACTORY_YAML))?.text ?? null;
  return usePolled(load, 120_000, [client?.repo, version]);
}

/** Who the factory acts for: everyone with write access. Null when the token cannot list them. */
export function useWriters(client: GitHubClient | null): Loaded<readonly { login: string; role: string }[] | null> {
  const load =
    client === null
      ? null
      : async () => {
          try { return await client.writers(); } catch { return null; }
        };
  return usePolled(load, 300_000, [client?.repo]);
}

/** Routing detail for each open work item, keyed by id. */
export function useRouting(client: GitHubClient | null, open: readonly LedgerOpenItem[]): Loaded<Readonly<Record<string, WorkItemDoc>>> {
  const ids = routingCandidates(open);
  const load =
    client === null || ids.length === 0
      ? null
      : async () => {
          const docs = await Promise.all(ids.map((id) => client.fileFromRef<WorkItemDoc>(`work-items/${id}.json`)));
          return Object.fromEntries(docs.flatMap((d) => (d === null ? [] : [[d.id, d] as const])));
        };
  return usePolled(load, 60_000, [client?.repo, ids.join(",")]);
}

export function useStandingGoals(client: GitHubClient | null): Loaded<StandingGoalsFile | null> {
  const load = client === null ? null : () => client.fileFromRef<StandingGoalsFile>("standing-goals.json");
  return usePolled(load, 60_000, [client?.repo]);
}

/**
 * The conversation the factory has been having about a request.
 *
 * Shown in the dashboard so answering is a reply in a thread rather than
 * typing into a box with no idea what was already said. The log lives on the
 * data ref; a request that was never asked about has none, and that is not an
 * error — it just means this is the first thing anybody said.
 */
export interface BrainstormFile {
  readonly work_item: string;
  readonly turns: readonly { readonly at: string; readonly who: "factory" | "person"; readonly text: string }[];
  readonly understood: string | null;
  readonly open: readonly string[];
  readonly closed_at?: string;
  /** The job holding the conversation open, and when it last said so. */
  readonly holder?: string;
  readonly heartbeat_at?: string;
  readonly issue?: number;
  readonly state?: "writing" | "waiting" | "parking" | "parked" | "agreed" | "stopped";
  /** Every version of what the factory proposed to build, oldest first. */
  readonly summaries?: readonly Summary[];
  readonly agreed?: { readonly version: number; readonly by: string; readonly at: string };
  readonly spent_usd?: number;
}

/**
 * How long a heartbeat is worth trusting. The holder refreshes it on every
 * poll, so a gap this long means that job is gone rather than busy.
 * HEARTBEAT_STALE_MS in the runner, kept the same here on purpose.
 */
const HEARTBEAT_STALE_MS = 90_000;

/**
 * Is a job listening right now?
 *
 * The difference the person feels. Live, their reply is answered in seconds by
 * the session that asked the question. Not live, their comment starts a run,
 * which takes minutes to wake up. Those are two different experiences and the
 * interface has no business showing them the same way.
 */
export function conversationLive(b: BrainstormFile | null, now: Date = new Date()): boolean {
  if (b === null || b.closed_at !== undefined) return false;
  if (b.holder === undefined || b.heartbeat_at === undefined) return false;
  const beat = Date.parse(b.heartbeat_at);
  if (Number.isNaN(beat)) return false;
  // A heartbeat from the future is a clock disagreement, not liveness.
  return beat <= now.getTime() + 5_000 && now.getTime() - beat < HEARTBEAT_STALE_MS;
}

export function useBrainstorm(client: GitHubClient | null, workItem: string | null, version = 0): Loaded<BrainstormFile | null> {
  const load =
    client === null || workItem === null
      ? null
      : () => client.fileFromRef<BrainstormFile>(`brainstorms/${workItem}.json`);
  // Faster than the other polls: while a conversation is live the person is
  // sitting there waiting for a reply, and thirty seconds of nothing reads as
  // broken even when the answer arrived in five.
  return usePolled(load, 5_000, [client?.repo, workItem, version]);
}


/**
 * The comments of an issue being talked on, asked for every two seconds with
 * the last ETag so an unchanged issue costs nothing. Slower once nothing there
 * is expected to move.
 *
 * @param live - True while the conversation is open.
 */
export function useTalkComments(client: GitHubClient | null, n: number | null, live: boolean, version = 0): Loaded<readonly IssueComment[]> {
  const seen = useRef<{ key: string; etag: string | null; comments: readonly IssueComment[] } | null>(null);
  const load =
    client === null || n === null
      ? null
      : async (): Promise<readonly IssueComment[]> => {
          const key = `${client.repo}#${n}`;
          const have = seen.current?.key === key ? seen.current : null;
          const r = await client.issueCommentsSince(n, have?.etag ?? null);
          if (r.unchanged) return have?.comments ?? [];
          seen.current = { key, etag: r.etag, comments: r.comments };
          return r.comments;
        };
  return usePolled(load, live ? 2_000 : 20_000, [client?.repo, n, version]);
}

/** Whether the signed-in person may steer the factory here. */
export function useCanWrite(client: GitHubClient | null): Loaded<boolean> {
  const load = client === null ? null : () => client.canWrite();
  return usePolled(load, 600_000, [client?.repo]);
}

/* ------------------------------------------------------------------ GitHub's side of the factory */

/** Open pull requests. Bump `version` after an action to read again straight away. */
export function usePulls(client: GitHubClient | null, version = 0): Loaded<readonly PullSummary[]> {
  const load = client === null ? null : () => client.pulls("open");
  return usePolled(load, 30_000, [client?.repo, version]);
}

/** Open issues, without the pull requests GitHub lists among them. */
/** Open issues that are requests: the factory's own health issues are left out (see useHealthIssues). */
export function useIssues(client: GitHubClient | null, version = 0): Loaded<readonly IssueSummary[]> {
  const load = client === null ? null : async () => (await client.issues()).filter((i) => i.pull_request === undefined && !isFactoryHealthIssue(i));
  return usePolled(load, 30_000, [client?.repo, version]);
}

/** Issues about the factory's own health: workflow failures filed by gh-aw and factory_health items. */
export function useHealthIssues(client: GitHubClient | null, version = 0): Loaded<readonly IssueSummary[]> {
  const load = client === null ? null : async () => (await client.issues()).filter((i) => i.pull_request === undefined && isFactoryHealthIssue(i));
  return usePolled(load, 60_000, [client?.repo, version]);
}

export function usePull(client: GitHubClient | null, n: number | null, version = 0): Loaded<PullDetail | null> {
  const load =
    client === null || n === null
      ? null
      : async () => {
          try { return await client.pull(n); } catch (e) { if (e instanceof GitHubHttpError && e.status === 404) return null; throw e; }
        };
  return usePolled(load, 30_000, [client?.repo, n, version]);
}

export function usePullFiles(client: GitHubClient | null, n: number | null, version = 0): Loaded<readonly PullFile[]> {
  const load = client === null || n === null ? null : () => client.pullFiles(n);
  return usePolled(load, 120_000, [client?.repo, n, version]);
}

/** The checks on a commit. Empty rather than an error when the token cannot read checks. */
export function useCheckRuns(client: GitHubClient | null, sha: string | null): Loaded<readonly CheckRunSummary[]> {
  const load =
    client === null || sha === null
      ? null
      : async () => {
          try { return await client.checkRuns(sha); } catch { return []; }
        };
  return usePolled(load, 30_000, [client?.repo, sha]);
}

/** The comments on an issue or pull request, oldest first. */
export function useIssueComments(client: GitHubClient | null, n: number | null, version = 0): Loaded<readonly IssueComment[]> {
  const load = client === null || n === null ? null : () => client.issueComments(n);
  return usePolled(load, 20_000, [client?.repo, n, version]);
}

/**
 * Fetches one GitHub issue by number so `/request/?issue=N` renders immediately after submission
 * even before the repository-wide `useIssues` poll refreshes.
 *
 * @param client - Signed-in GitHub client, or `null` before sign-in.
 * @param n - GitHub issue number, or `null` when the request already has a `wi_...` work item.
 * @param version - Bumped after user actions.
 * @returns Loaded `IssueSummary | null`.
 */
export function useIssue(client: GitHubClient | null, n: number | null, version = 0): Loaded<IssueSummary | null> {
  const load = client === null || n === null ? null : () => client.issue(n);
  return usePolled(load, 15_000, [client?.repo, n, version]);
}

/** The work item files for a set of ids, keyed by id. A missing file is simply absent. */
export function useWorkItems(client: GitHubClient | null, ids: readonly string[]): Loaded<Readonly<Record<string, WorkItemDoc>>> {
  const key = ids.join(",");
  const load =
    client === null
      ? null
      : async () => {
          const docs = await Promise.all(ids.map((id) => client.fileFromRef<WorkItemDoc>(`work-items/${id}.json`).catch(() => null)));
          return Object.fromEntries(docs.flatMap((d) => (d === null ? [] : [[d.id, d] as const])));
        };
  return usePolled(load, 60_000, [client?.repo, key]);
}

/** Active v2 live stream documents (`refs/factory/live/*`), polled every 5 seconds. */
export function useLiveStreams(client: GitHubClient | null, version = 0): Loaded<readonly LiveDoc[]> {
  const load = client === null ? null : () => client.listLiveStreams();
  return usePolled(load, 5_000, [client?.repo, version]);
}

/** Run files for a set of ids, in the order given. */
export function useRunFiles(client: GitHubClient | null, ids: readonly string[]): Loaded<readonly RunFile[]> {
  const key = ids.join(",");
  const load =
    client === null
      ? null
      : async () => {
          const runs = await Promise.all(ids.map((id) => client.fileFromRef<RunFile>(`runs/${id}.json`).catch(() => null)));
          return runs.filter((r): r is RunFile => r !== null);
        };
  return usePolled(load, 60_000, [client?.repo, key]);
}

/**
 * The most recent step records (`steps/<Actions run id>/*.json`), the ledger
 * of what was actually spent. The folders are named by the Actions run that
 * charged them, not the factory's run id, so they are listed rather than
 * derived; newest (highest id) first.
 */
export function useRecentStepRecords(client: GitHubClient | null, limit = 60): Loaded<readonly StepRecord[]> {
  const load =
    client === null
      ? null
      : async () => {
          const dirs = await client.listDirsFromRef("steps").catch(() => [] as readonly string[]);
          const ids = [...dirs].filter((d) => /^\d+$/.test(d)).sort((a, b) => Number(b) - Number(a)).slice(0, limit);
          const perRun = await Promise.all(
            ids.map(async (id) => {
              const names = await client.listFromRef(`steps/${id}`).catch(() => [] as readonly string[]);
              const docs = await Promise.all(names.map((n) => client.fileFromRef<StepRecord>(`steps/${id}/${n}`).catch(() => null)));
              return docs.filter((d): d is StepRecord => d !== null);
            }),
          );
          return perRun.flat();
        };
  return usePolled(load, 60_000, [client?.repo, limit]);
}

/** Every step record for the given runs (`steps/<run>/*.json`), the ledger of what was actually spent. */
export function useStepRecords(client: GitHubClient | null, runIds: readonly string[]): Loaded<readonly StepRecord[]> {
  const key = runIds.join(",");
  const load =
    client === null
      ? null
      : async () => {
          const perRun = await Promise.all(
            runIds.map(async (id) => {
              const names = await client.listFromRef(`steps/${id}`).catch(() => [] as readonly string[]);
              const docs = await Promise.all(names.map((n) => client.fileFromRef<StepRecord>(`steps/${id}/${n}`).catch(() => null)));
              return docs.filter((d): d is StepRecord => d !== null);
            }),
          );
          return perRun.flat();
        };
  return usePolled(load, 60_000, [client?.repo, key]);
}

/**
 * The factory's workflows and their recent runs on GitHub Actions. Null when
 * the token cannot read Actions, which is a thing to say once on the Factory
 * page rather than an error on every page.
 */
/**
 * The sentence for a setup run that is still going, or null when setup is idle.
 *
 * The job name on the run is that sentence. Several computers at once are
 * joined, so the briefing says the same thing the setup chat says. A run
 * whose jobs cannot be read still says that setup is running.
 *
 * client: the signed-in GitHub client, or null before sign-in.
 * runs: recent workflow runs, or null while those are still loading.
 */
export function useSetupSentence(client: GitHubClient | null, runs: readonly WorkflowRunSummary[] | null): Loaded<string | null> {
  const setup = (runs ?? []).find((r) => r.status !== "completed" && /factory-setup/.test(`${r.path ?? ""} ${r.name}`));
  const load =
    client === null || runs === null
      ? null
      : async () => {
          if (setup === undefined) return null;
          try {
            const jobs = await client.workflowJobs(setup.id);
            const live = jobs.filter((j) => j.status !== "completed").map((j) => j.name);
            return live.length > 0 ? live.join(" ") : "Setup is running.";
          } catch {
            return "Setup is running.";
          }
        };
  return usePolled(load, 60_000, [client?.repo, setup?.id ?? 0, runs === null ? "loading" : "ready"]);
}

export function useActions(client: GitHubClient | null, version = 0): Loaded<{
  readonly workflows: readonly WorkflowSummary[];
  readonly runs: readonly WorkflowRunSummary[];
} | null> {
  const load =
    client === null
      ? null
      : async () => {
          try {
            const [workflows, runs] = await Promise.all([client.workflows(), client.workflowRuns()]);
            return { workflows: workflows.filter((w) => /factory-/.test(w.path)), runs };
          } catch {
            return null;
          }
        };
  return usePolled(load, 30_000, [client?.repo, version]);
}

interface RequestWaiting {
  readonly status?: string;
  readonly waiting?: { readonly for: string; readonly ends_when: string; readonly since: string; readonly state: string; readonly acting?: boolean };
}

export function useRequestWaiting(client: GitHubClient | null, workItem: string | null): Loaded<RequestWaiting | null> {
  const load = client === null || workItem === null ? null : () => client.fileFromRef<RequestWaiting>(`work-items/${workItem}.json`).catch(() => null);
  return usePolled(load, 30_000, [client?.repo, workItem]);
}

/** Single atomic `state.json` poll every 10s (replaces double polling of index + ledger). */
export function useFactoryState(client: GitHubClient | null, version = 0): Loaded<StateDoc | null> {
  const load = client === null ? null : () => client.fileFromRef<StateDoc>("state.json").catch(() => null);
  return usePolled(load, 10_000, [client?.repo, version]);
}

/** Poll one Chief-of-Staff chat thread (`chats/<chatId>.json`). */
export function useChatThread(client: GitHubClient | null, chatId: string | null, version = 0): Loaded<ChatDoc | null> {
  const load = client === null || chatId === null ? null : () => client.fileFromRef<ChatDoc>(`chats/${chatId}.json`).catch(() => null);
  return usePolled(load, 5_000, [client?.repo, chatId, version]);
}

/** Poll an ephemeral live stream (`refs/factory/live/<id>`) at 1.5s (chat) or 4s (work). */
export function useLiveStream(client: GitHubClient | null, id: string | null, fast = false): Loaded<LiveDoc | null> {
  const load = client === null || id === null ? null : () => client.readLiveStream(id).catch(() => null);
  return usePolled(load, fast ? 1_500 : 4_000, [client?.repo, id, fast]);
}
