import { scopeOf, scopesOverlap, filesNamedIn } from "../lib/scope.js";
import { setStatus } from "./live.js";
import * as say from "../lib/messages.js";
import { setPhase, withPhase, phasesAtFinish, type PhaseEntry } from "./phase.js";
import { BUDGET_REASON, BUDGET_REMEDY, budgetComment, budgetGateReason, budgetReason, type BudgetStop } from "../lib/budget-stop.js";
import { closePullWithReason, notFound } from "../lib/github.js";
import { runId as newRunId } from "../lib/ids.js";
import { FactoryStore, LEDGER, json, livePath, runPath, workItemPath, type Ledger } from "../lib/store.js";
import { readOrSay, ifBroken } from "../lib/factory-fault.js";
import { appendTurn } from "./brainstorm.js";
import { reportsHolding } from "./sandbox-reports.js";
import type { GitHub } from "../lib/github.js";
import { afterGates, rolesInOrder, type AfterGates } from "./run-plan.js";
import {
  DEFAULT_REQUEST_ATTEMPTS, failedAttempts, failureHistory, historyPath, readHistory, repeatedFindings, requestKey, stopReason, withEntries,
  type HistoryEntry,
} from "./request-history.js";
import { GATE_CHECKS, GATES_CHECK } from "./gates-run.js";
import { ulidTime } from "./intake-run.js";
import { clearRepoBlockOnStart, coversRepo, explainFailure, gatherEvidence, kindOfWho, setRepoBlock, type Explanation, type FailureEvidence } from "./explain-failure.js";
import { acceptanceSection, type AcceptanceSection } from "../lib/acceptance.js";
import type { Complete } from "./chief-of-staff.js";
import { agentGate, failureKind, verifierOutcomeOrFault, type VerifierOutcome } from "./verdict.js";
import { LIMITS, limit } from "../lib/limits.js";
import { waitingAfterRetry, waitingFor, withWaiting, type RetryNothing, type WaitCause } from "./waiting.js";

/**
 * A work item's life through one factory-run: started, gated, then cleared,
 * retried or escalated.
 *
 * Before this existed nothing moved an item off `queued`, so every intake and
 * every rollup dispatched it again, each new run cancelled the one before it
 * in the work item's concurrency group, and the running count — read from the
 * live files nobody wrote — was always zero.
 */

export const gateFailuresPath = (workItem: string): string => `gate-failures/${workItem}.json`;

type Status = "queued" | "running" | "in_review" | "escalated" | "needs_info" | "rejected" | "duplicate";

interface WorkItemDoc {
  readonly id: string;
  readonly pipeline: string;
  readonly request_kind?: string;
  readonly status: string;
  readonly runs?: readonly string[];
  readonly pr?: number | null;
  readonly previous_prs?: readonly number[];
  readonly requeues?: number;
  /** How many times in a row the verifier could not run its checks on the current commit; capped by MAX_REVERIFY. */
  readonly reverifies?: number;
  /** How many times a reviewer's change request has been acted on; capped by MAX_REVISIONS. */
  readonly revisions?: number;
  /** How many times the sweep has run the gates again because they never reported. */
  readonly gate_reruns?: number;
  readonly last_error?: string | null;
  readonly source?: { readonly ref?: string | null };
  readonly [k: string]: unknown;
}

/** Where a run parks what the gates' own workflow needs to finish it (fix 6). */
export const handoffPath = (runId: string): string => `handoff/${runId}.json`;

export interface Handoff {
  readonly run: string;
  readonly work_item: string;
  readonly pr: number;
  readonly attempt: number;
  readonly build_result: string;
  readonly steps: readonly StepReportDoc[];
  /** When the run parked here to wait for the gates; the sweep reads it to notice gates that never reported. */
  readonly parked_at?: string;
  /** When the run started and its Actions run: its live record is reaped once that Actions run ends, often before the gates do. */
  readonly started_at?: string | undefined;
  readonly actions_run?: number | undefined;
}

/** The ledger's open list with one item's status, PR, and failure metadata updated. */
export function withStatus(ledger: Ledger, item: WorkItemDoc, status: Status, pr: number | null, now: string): Ledger {
  const extra = {
    ...(typeof item.request_kind === "string" ? { request_kind: item.request_kind } : {}),
    ...(typeof item.requeues === "number" ? { requeues: item.requeues } : {}),
    ...(item.last_error !== undefined ? { last_error: item.last_error } : {}),
  };
  const open = ledger.open.some((o) => o.work_item === item.id)
    ? ledger.open.map((o) =>
        o.work_item === item.id
          ? { ...o, status, ...(pr === null ? {} : { pr }), ...extra }
          : o,
      )
    : [
        ...ledger.open,
        { work_item: item.id, pipeline: item.pipeline, status, ...(pr === null ? {} : { pr }), ...extra },
      ];
  return { ...ledger, updated_at: now, open };
}

/* ------------------------------------------------------------------- start */

export interface StartRunReport {
  /** Empty when the run did not claim the item. */
  readonly runId: string;
  readonly status: Status | "not_claimed";
  readonly reason?: string;
}

/**
 * Mark the item running and record the run as live, or mark it escalated when
 * the plan said this attempt is past the cap. An item that is not queued or
 * running is left alone: a dispatch that raced a human's decision loses.
 */
export async function startRun(opts: {
  readonly gh: GitHub;
  readonly workItem: string;
  readonly attempt: number;
  readonly escalate: boolean;
  readonly firstStep: string;
  readonly now: string;
  readonly runId?: string;
  /** GITHUB_RUN_ID, so the reaper can ask Actions whether the run is still going. */
  readonly actionsRun?: number;
  /** "conflict": rebuild an item whose PR conflicts with main. */
  readonly reason?: string;
  /** For a rebuild: the PR found conflicting. */
  readonly pr?: number;
}): Promise<StartRunReport> {
  const store = new FactoryStore(opts.gh);
  const item = await store.get<WorkItemDoc>(workItemPath(opts.workItem), "work-item");
  if (item === null) throw new Error(`${opts.workItem} is not on the data ref`);
  const id = opts.runId ?? newRunId(Date.parse(opts.now));
  // Attempt 1 claims a queued item; a retry continues one already running.
  // Anything else means another run or a person has it, and two dispatches of
  // the same item (an intake racing a rollup) must not both start.
  // A conflict rebuild starts from an item that already has its PR: waiting
  // for review, or escalated because an earlier rebuild could not finish.
  const claimable =
    opts.reason === "conflict"
      ? opts.attempt === 1 && (item.status === "in_review" || item.status === "escalated") && typeof item.pr === "number"
      : opts.attempt === 1 ? item.status === "queued" : item.status === "running";
  if (opts.reason === "conflict" && opts.pr !== undefined && opts.pr > 0 && item.pr !== opts.pr) {
    return { runId: "", status: "not_claimed", reason: `${opts.workItem} has moved on from #${opts.pr} to #${String(item.pr)}, so this rebuild is not needed` };
  }
  if (!claimable && !opts.escalate) {
    return { runId: "", status: "not_claimed", reason: `${opts.workItem} is ${item.status}, so attempt ${opts.attempt} does not start it` };
  }
  const status: Status = opts.escalate ? "escalated" : "running";
  const ledger = await store.ledger(opts.now);
  // A hold that only time clears ends when the factory starts the item again.
  const { blocked: held, ...unheld } = item as WorkItemDoc & { blocked?: { who?: string } };
  // The run has the item: whatever it was parked for is over.
  const next: WorkItemDoc = withWaiting({ ...(held?.who === "wait" ? unheld : item), status, runs: [...(item.runs ?? []), id], last_error: null }, null);
  const live = {
    schema: "live/1",
    run: id,
    work_item: item.id,
    pipeline: item.pipeline,
    step: opts.firstStep,
    attempt: opts.attempt,
    started_at: opts.now,
    ...(opts.actionsRun === undefined ? {} : { actions_run: opts.actionsRun }),
    phase: { name: "starting_up", since: opts.now },
    phases: [{ name: "starting_up", at: opts.now, ended_at: null }],
  };

  await store.put(
    [
      { path: workItemPath(item.id), content: json(next) },
      { path: LEDGER, content: json(withStatus(ledger, next, status, null, opts.now)) },
      ...(opts.escalate ? [] : [{ path: livePath(id), content: json(live) }]),
    ],
    `run ${id}: ${item.id} ${status} (attempt ${opts.attempt})`,
  );
  // A job started, so GitHub is starting jobs: a repo-wide refusal from an earlier run is over.
  await clearRepoBlockOnStart(opts.gh, String(opts.actionsRun ?? "")).catch(() => undefined);
  // The issue stops saying "queued" once a run has it (fix 3).
  const issue = issueNumber(item.source?.ref);
  if (issue !== null && !opts.escalate && opts.attempt === 1) {
    await opts.gh.send("DELETE", `repos/${opts.gh.repo}/issues/${issue}/labels/${encodeURIComponent("factory:queued")}`).catch(() => undefined);
    await opts.gh.send("DELETE", `repos/${opts.gh.repo}/issues/${issue}/labels/${encodeURIComponent("factory:awaiting-maintainer")}`).catch(() => undefined);
  }
  return { runId: id, status };
}

/* ------------------------------------------------------------- after gates */

export interface GateCheck {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly title: string | null;
  readonly summary: string | null;
  readonly text: string | null;
}

/**
 * The checks that read the code without running the app: static rules and
 * formal proofs. A failure of either goes back to the builder the same way.
 */
const CODE_CHECKS: readonly string[] = [...GATE_CHECKS.static, ...GATE_CHECKS.formal];

/** The two gate verdicts afterGates decides on, from a commit's check runs. */
export function gateVerdicts(checks: readonly GateCheck[]): {
  readonly staticGate: "passed" | "failed" | "skipped";
  readonly verificationGate: "passed" | "failed" | "skipped" | "not_run";
} {
  const failed = (c: GateCheck) => c.conclusion === "failure" || c.conclusion === "timed_out" || c.conclusion === "cancelled";
  const of = (names: readonly string[]) => checks.filter((c) => names.includes(c.name));
  const agg = checks.find((c) => c.name === GATES_CHECK);
  const staticChecks = of(CODE_CHECKS);
  const verifyChecks = checks.filter((c) => c.name.startsWith("factory/gate-") && !CODE_CHECKS.includes(c.name));
  // A policy failure the builder caused (an undeclared test edit, a path its
  // pipeline may not touch) is the builder's to fix, like a static rule. One
  // that only waits on a person's approval is in progress, not failed.
  const policy = checks.find((c) => c.name === "factory/policy");
  const staticGate =
    staticChecks.some(failed) || (policy !== undefined && failed(policy))
      ? "failed"
      : staticChecks.length === 0 ? "skipped" : "passed";
  let verificationGate: "passed" | "failed" | "skipped" | "not_run" = verifyChecks.some(failed)
    ? "failed"
    : verifyChecks.length === 0
      ? "skipped"
      : "passed";
  // The aggregate is what branch protection reads. If it failed and no
  // individual gate says why, the change still did not pass.
  if (agg !== undefined && failed(agg) && staticGate !== "failed" && verificationGate !== "failed") {
    verificationGate = "failed";
  }
  return { staticGate, verificationGate };
}

const MAX_TEXT = 6000;

/**
 * What the independent verifier said about the last attempt, in the shape the
 * builder reads in `gate-failures.json`.
 *
 * verdict: what the verifier concluded.
 * findings: one entry per failed check, each with `evidence` turned into links and, for a small text probe, its contents.
 */
export interface VerifierSection {
  readonly verdict: string;
  readonly findings: readonly {
    readonly check: string;
    readonly route?: string;
    readonly expected: string;
    readonly observed: string;
    readonly evidence?: readonly { readonly file: string; readonly url: string; readonly text?: string }[];
  }[];
  /** What the acceptance judge said no to, with the captures; `gateFailures` writes it as a section of its own. */
  readonly acceptance?: AcceptanceSection;
}

/**
 * Turn the verifier's stored findings into what the builder reads: each
 * evidence file becomes a link on the media ref, and a small text probe (a
 * measurement the verifier saved) is included in full, because the builder
 * often cannot open a link but can always read a number.
 *
 * @param repo - owner/name, for the links
 * @param outcome - what the verifier's stored report says about this commit
 */
export function verifierSection(repo: string, outcome: VerifierOutcome): VerifierSection | null {
  if (outcome.stored === null || outcome.verdict === null) return null;
  const stored = outcome.stored;
  const acceptance = acceptanceSection(outcome.acceptance);
  const link = (file: string): string => {
    const path = `${stored.media_prefix}/${file}`.split("/").map(encodeURIComponent).join("/");
    return `https://github.com/${repo}/blob/${stored.media_commit ?? "HEAD"}/${path}?raw=true`;
  };
  return {
    verdict: outcome.verdict,
    ...(acceptance === null ? {} : { acceptance }),
    findings: outcome.findings.map((f) => ({
      check: f.check,
      ...(f.route === undefined ? {} : { route: f.route }),
      expected: f.expected,
      observed: f.observed,
      ...(f.evidence === undefined || f.evidence.length === 0
        ? {}
        : {
            evidence: f.evidence.map((file) => {
              const text = stored.inline[file];
              return { file, url: link(file), ...(text === undefined ? {} : { text: text.slice(0, 3000) }) };
            }),
          }),
    })),
  };
}

/**
 * One earlier attempt's failure, kept so the next attempt (and a person at the
 * end) can see what was already tried and whether the same thing keeps failing.
 */
export interface FailureHistoryEntry {
  readonly attempt: number;
  readonly head_sha: string;
  readonly items: readonly { readonly check: string; readonly title: string | null }[];
  readonly findings: readonly { readonly check: string; readonly route?: string; readonly observed: string }[];
}

/** The history entry for an attempt whose change did not pass. */
export function failureEntry(workItem: string, attempt: number, head: string, at: string, checks: readonly GateCheck[], verifier: VerifierSection | null): HistoryEntry {
  return {
    at,
    work_item: workItem,
    kind: "attempt_failed",
    attempt,
    head_sha: head,
    gates: checks
      // A check with no conclusion has not finished: it is waiting, not failing, and listing it
      // under "what failed" told the builder and the person something untrue.
      .filter((c) => c.name.startsWith("factory/") && c.conclusion !== null && c.conclusion !== "success" && c.conclusion !== "neutral" && c.conclusion !== "skipped")
      .map((c) => ({ check: c.name, title: c.title })),
    findings: [
      ...(verifier?.findings ?? []).map((f) => ({ check: f.check, ...(f.route === undefined ? {} : { route: f.route }), observed: f.observed })),
      // What the acceptance judge said no to counts like any finding, so the same one failing again is noticed.
      ...(verifier?.acceptance?.items ?? []).map((i) => ({ check: `${i.surface === "" ? "" : `${i.surface}: `}${i.what}`, ...(i.where === undefined ? {} : { route: i.where }), observed: i.what })),
    ],
  };
}

/** The history entry that says the factory stopped trying, and why. */
export function stoppedEntry(workItem: string, attempt: number, at: string, why: string): HistoryEntry {
  return { at, work_item: workItem, kind: "stopped", attempt, note: why.slice(0, 500) };
}

/**
 * What the builder reads on its next attempt: every gate that did not pass, in
 * the gate's own words, what the independent verifier found when it ran the
 * change, and what earlier attempts already failed on.
 *
 * @param checks - the commit's factory check runs
 * @param headSha - the commit that failed
 * @param attempt - the attempt that failed
 * @param now - ISO time
 * @param extra.verifier - the verifier's findings for this commit, when it judged it
 * @param extra.history - earlier attempts' failures, oldest first
 * @param extra.finalAttempt - the next attempt is the last one before a person takes over
 */
export function gateFailures(
  checks: readonly GateCheck[],
  headSha: string,
  attempt: number,
  now: string,
  extra: { readonly verifier?: VerifierSection | null; readonly history?: readonly FailureHistoryEntry[]; readonly finalAttempt?: boolean; readonly repeated?: readonly { readonly check: string; readonly route?: string; readonly observed: string }[] } = {},
): unknown {
  // The acceptance section stands on its own in the file: the builder reads it apart from the verifier's findings.
  const { acceptance, ...verifier } = extra.verifier ?? { acceptance: undefined };
  return {
    head_sha: headSha,
    attempt,
    recorded_at: now,
    ...(extra.verifier == null ? {} : { verifier }),
    ...(acceptance === undefined ? {} : { acceptance }),
    ...(extra.history === undefined || extra.history.length === 0 ? {} : { history: extra.history }),
    ...(extra.repeated === undefined || extra.repeated.length === 0
      ? {}
      : {
          repeated_failures: extra.repeated,
          repeated_note: "These already failed in an earlier attempt, for the same reason. The same change will fail the same way: change the approach.",
        }),
    ...(extra.finalAttempt === true
      ? {
          final_attempt: true,
          note:
            "This is the last attempt before a person takes over. Patching the same approach again has not worked: " +
            "read `history`, and if the same check failed before, change the approach rather than the details.",
        }
      : {}),
    items: checks
      .filter((c) => c.name.startsWith("factory/") && c.conclusion !== null && c.conclusion !== "success" && c.conclusion !== "neutral" && c.conclusion !== "skipped")
      .map((c) => ({
        check: c.name,
        conclusion: c.conclusion,
        title: c.title,
        summary: c.summary,
        ...(c.text === null ? {} : { text: c.text.length > MAX_TEXT ? `${c.text.slice(0, MAX_TEXT)}\n…(truncated)` : c.text }),
      })),
  };
}

interface CheckRunsResponse {
  readonly check_runs: readonly {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
    readonly output?: { readonly title?: string | null; readonly summary?: string | null; readonly text?: string | null };
  }[];
}

export async function gateChecks(gh: GitHub, sha: string): Promise<readonly GateCheck[]> {
  const r = await gh.get<CheckRunsResponse>(`repos/${gh.repo}/commits/${sha}/check-runs?per_page=100`);
  return r.check_runs
    .filter((c) => c.name.startsWith("factory/"))
    .map((c) => ({
      name: c.name,
      status: c.status,
      conclusion: c.conclusion,
      title: c.output?.title ?? null,
      summary: c.output?.summary ?? null,
      text: c.output?.text ?? null,
    }));
}

/**
 * What a run concluded about its item once the gates had reported.
 *
 * next: what happens now. `reverify` means the verifier could not run its
 *   checks, so the change was never judged: the verifier runs again, and no
 *   attempt is used.
 * reason: why, in plain words.
 * pr: the pull request, if the run made one.
 * attempt: the attempt this report is about (for a retry, the next one).
 */
export interface AfterGatesReport {
  readonly next: AfterGates["next"] | "no_pr" | "timed_out" | "stood_down" | "wait_sandbox" | "requeued" | "awaiting_gates" | "reverify" | "nothing_to_change";
  readonly reason: string;
  readonly pr: number | null;
  readonly attempt: number;
  /**
   * With `reverify`: the verifier did run, but its verdict is older than this attempt. The
   * builder changed no code, only what it showed, so the same commit is judged again.
   */
  readonly rejudge?: true;
  /** Why the factory stopped or parked, when the decision alone does not say. The words a person reads come from it (`waitingFor`). */
  readonly cause?: WaitCause;
}

/**
 * Whether the agent gate is the only one that failed on this commit.
 *
 * `factory/gates` is the verdict over every gate; the static, formal and test gates
 * also report on their own. If the aggregate failed and none of those did, the
 * failing gate is the verifier's, and its own report says whether it rejected
 * the change or never got to judge it.
 *
 * @param checks - the commit's factory check runs
 */
export function agentOnlyFailure(checks: readonly GateCheck[]): boolean {
  const failed = (c: GateCheck): boolean => c.conclusion === "failure" || c.conclusion === "timed_out" || c.conclusion === "cancelled";
  const agg = checks.find((c) => c.name === GATES_CHECK);
  if (agg === undefined || !failed(agg)) return false;
  const others = checks.filter((c) => c.name !== GATES_CHECK && (c.name.startsWith("factory/gate-") || c.name === "factory/policy"));
  return !others.some(failed);
}

/** How many times the factory revises a change on a reviewer's request before a person takes it over. */
export const MAX_REVISIONS = LIMITS.revisions.default;

/** The label a person puts on a PR to stop the factory acting on it by itself. */
export const HOLD_LABEL = "factory:hold";

/** How many times the verifier may be run again, with no builder attempt used, before a person is told. */
export const MAX_REVERIFY = LIMITS.reverifies.default;

export interface FinishRunOptions {
  readonly gh: GitHub;
  readonly workItem: string;
  readonly runId: string;
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Failed attempts at one request, in any work item, before the factory stops (factory.yaml `limits.request_attempts`). */
  readonly requestAttempts?: number;
  /** The PR the builder opened or pushed to; 0 or absent when it made none. */
  readonly pr: number | null;
  readonly buildResult: string;
  readonly now: () => string;
  readonly waitMs: number;
  readonly pollMs: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The roles' StepReports for this run, read from its artifacts. */
  readonly steps?: readonly StepReportDoc[];
  /**
   * The Actions run of the gates workflow that called this. The verifier's
   * cost is charged under that run, not under the one that built the change,
   * so it is read from there too: without it the run's record had no
   * verifier step and no verifier cost.
   */
  readonly gatesRun?: string;
}

/**
 * Wait for the gates on the PR's head, then clear, retry or escalate, and end
 * the run's live record. Whatever happens, the item leaves `running`: a run
 * that ends without saying what became of its item is how a queue stalls.
 */
export async function finishRun(opts: FinishRunOptions): Promise<AfterGatesReport> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const store = new FactoryStore(opts.gh);
  const found = await store.get<WorkItemDoc>(workItemPath(opts.workItem), "work-item");
  if (found === null) throw new Error(`${opts.workItem} is not on the data ref`);
  let item: WorkItemDoc = found;
  const pr = opts.pr !== null && opts.pr > 0 ? opts.pr : null;

  // Finishing is the hand-over: settling cost, writing the record, starting the next step.
  const handedAt = opts.now();
  await setPhase(opts.gh, opts.runId, "handing_over", { at: handedAt }).catch(() => false);
  const live = await store.data.readJson<{ started_at?: string; actions_run?: number; cost_usd_so_far?: number; phases?: PhaseEntry[] }>(livePath(opts.runId)).catch(ifBroken("the run's live record", null, "Its start time and cost so far are left out of the run's record."));
  // A run that handed off to the gates' workflow comes back here once they
  // finish. Its item waits in review, not running.
  const handed = await store.data.readJson<Handoff>(handoffPath(opts.runId)).catch(ifBroken("the run's hand-over record", null, "The steps it carried are left out of the run's record."));
  const startedAt = live?.started_at ?? handed?.started_at;
  const actionsRun = live?.actions_run ?? handed?.actions_run;
  // The data ref is the one place a step's cost is recorded: `bsf budget
  // settle` writes steps/<run>/<role>-<attempt>.json in the same command that
  // charges the budget. The artifacts are evidence, and fill in only a role
  // the ref has no record of, so the two can no longer disagree.
  const raw = await stepsForRun(store, [
    opts.runId,
    actionsRun === undefined ? "" : String(actionsRun),
    // The verifier is charged under the gates workflow's run, not this one.
    opts.gatesRun !== undefined && opts.gatesRun !== opts.runId ? opts.gatesRun : "",
  ]);
  const carried = opts.steps ?? handed?.steps ?? [];
  // The reproduce step runs the triage workflow, so its report calls itself
  // triage; where `reproduce` is on the ref, that report is the same step.
  const recorded = (role: string): boolean => raw.some((r) => r.role === role || (role === "triage" && r.role === "reproduce"));
  const steps = stepsForRecord([...raw, ...carried.filter((c) => !recorded(stepRole(c.role)))]);
  // Only to be shown: a record that cannot find it still ends the run.
  const talked = await conversationOf(store, item).catch(ifBroken("what was said in this request", null, "It is left out of the run's record."));
  const activity = [...(talked?.activity ?? []), ...(await activityFor(store, [actionsRun ?? "", opts.gatesRun ?? ""]))].sort();
  // What the verifier concluded, for a record whose agent gate failed.
  let agentWhy: VerifierOutcome | null = null;
  // A role of this run that the proxy stopped at its cap, as its own job
  // recorded it. gh-aw ends such a job as a success, so nothing else says so.
  const built = await budgetStopOf(store, actionsRun ?? "", BUDGET_ROLES);
  let budget: string | null = built === null ? null : budgetReason(built.role, built.stop);
  const record = (report: AfterGatesReport, checks: readonly GateCheck[], commit: string | null, status: string) => ({
    path: runPath(opts.runId),
    content: json(
      runRecord({
        runId: opts.runId, workItem: item.id, pipeline: item.pipeline,
        startedAt: startedAt ?? opts.now(), endedAt: opts.now(), attempt: opts.attempt,
        report, itemStatus: status, steps, checks, commit, activity,
        phases: phasesAtFinish(live?.phases, report.next, handedAt, opts.now()),
        ...(talked === null ? {} : { conversation: talked.conversation }),
        ...(agentWhy === null ? {} : { verifier: agentWhy }),
      }),
    ),
  });

  // Triage (or a person) already decided what became of the item: needs
  // info, out of scope, a duplicate. There is nothing to gate and nothing to
  // retry; the run only ends its live record.
  if (item.status !== "running" && !(handed !== null && item.status === "in_review")) {
    const stood: AfterGatesReport = { next: "stood_down", reason: `${item.id} is ${item.status}`, pr, attempt: opts.attempt };
    await store.put(
      [
        ...endLive(opts.runId, item.id, live?.actions_run, opts.now()),
        record(stood, [], null, item.status),
      ],
      `run ${opts.runId}: ${item.id} stood down (${item.status})`,
    );
    return stood;
  }

  let report: AfterGatesReport;
  let failures: unknown = null;
  // The request's history with this run's failure added, stored with the run's result.
  let requestHistory: { path: string; content: string } | null = null;
  let finalChecks: readonly GateCheck[] = [];
  let finalHead: string | null = null;
  if (pr === null) {
    // No PR: the builder failed, or produced nothing. Another attempt is the
    // same as after a failed gate, and at the cap it is a human's.
    // A run whose build never ran (triage or an earlier step failed) did not
    // fail the item: put it back in the queue, say so on the issue, and stop
    // asking after two tries (fix 3). A build that ran and made nothing keeps
    // the attempt cap below.
    const buildRan = !["", "not run", "skipped", "refused"].includes(opts.buildResult);
    const requeues = item.requeues ?? 0;
    // An agent that said why it could not go on is the reason, in its words.
    // "The run ended before the build (skipped)" told a person nothing when
    // the brainstorm agent had said exactly what was missing.
    const said = await saidIncomplete(store, live?.actions_run === undefined ? "" : String(live.actions_run), ["brainstorm", "triage", "reproduce", "spec", "hardener", "builder"]);
    const ended = said === null ? `the run ended before the build (${opts.buildResult || "not run"})` : `the ${said.step} agent could not finish: ${said.detail}`;
    // A builder that ran, made no pull request and said there is nothing to
    // change has answered the request. Building it again asks the same
    // question for more money; the person who asked decides.
    const nothing = buildRan && said === null && opts.buildResult === "success" ? await saidNothing(store, actionsRun === undefined ? "" : String(actionsRun)) : null;
    report = budget !== null
      ? { next: "escalate", reason: budget, pr, attempt: opts.attempt, cause: "budget" }
      : nothing !== null
      ? issueNumber(item.source?.ref) === null
        ? { next: "escalate", reason: `the builder found nothing to change: ${nothing}`, pr, attempt: opts.attempt, cause: "other" }
        : { next: "nothing_to_change", reason: nothing, pr, attempt: opts.attempt }
      : !buildRan
      ? requeues < 2
        ? { next: "requeued", reason: ended, pr, attempt: opts.attempt }
        : { next: "escalate", reason: said === null ? `the run ended before the build twice (${opts.buildResult || "not run"})` : `${ended} (twice)`, pr, attempt: opts.attempt, cause: "other" }
      : opts.attempt >= opts.maxAttempts
        ? { next: "escalate", reason: said === null ? `the build made no PR (${opts.buildResult}) on attempt ${opts.attempt} of ${opts.maxAttempts}` : `${ended}, on attempt ${opts.attempt} of ${opts.maxAttempts}`, pr, attempt: opts.attempt, cause: "stopped_trying" }
        : { next: "retry", reason: said === null ? `the build made no PR (${opts.buildResult})` : ended, pr, attempt: opts.attempt + 1 };
  } else {
    // A run file exists once the pull request does, not only when the run
    // finishes. The finishing record overwrites this one.
    const opened = await ensureOpenedRun(store, item, opts.runId, pr, opts.now());
    // Link the PR to the item first: the gates' plan reads this link to
    // find the spec the verifier checks the change against.
    if (item.pr !== pr) {
      const at = opts.now();
      const ledger = await store.ledger(at);
      // A rebuild (the old PR conflicted with main) opened a new PR for the
      // same item: the old one is kept on the item, so an approval given there
      // can carry over, and closed with a pointer to the new one.
      const replaced = typeof item.pr === "number" ? item.pr : null;
      const previous = replaced === null ? item.previous_prs ?? [] : [...(item.previous_prs ?? []), replaced];
      const linked: WorkItemDoc = { ...item, pr, ...(previous.length === 0 ? {} : { previous_prs: previous }) };
      await store.put(
        [
          { path: workItemPath(item.id), content: json(linked) },
          {
            path: LEDGER,
            content: json({
              ...withStatus(ledger, item, "running", pr, at),
              merge_queue: ledger.merge_queue.filter((q) => replaced === null || q.pr !== replaced),
            }),
          },
          ...(opened === null ? [] : [opened]),
        ],
        `run ${opts.runId}: ${item.id} is PR #${pr}${replaced === null ? "" : ` (replaces #${replaced})`}`,
      );
      item = linked;
      if (replaced !== null) {
        // Say the real cause: GitHub knows whether the old branch conflicts.
        const old = await opts.gh.get<{ mergeable?: boolean | null }>(`repos/${opts.gh.repo}/pulls/${replaced}`).catch(ifBroken("the pull request this one replaces", null, "The comment says it was continued, not that it conflicted."));
        const conflicted = old?.mergeable === false;
        const why = conflicted ? "because this branch conflicted with main" : "where a later attempt of the same work continued";
        await opts.gh
          .send("POST", `repos/${opts.gh.repo}/issues/${replaced}/comments`, {
            body: `${conflicted ? "Rebuilt on the current main" : "Continued"} as #${pr}, ${why}. An approval given here carries to #${pr} when the new change adds the same lines and removes nothing new.`,
          })
          .catch(() => undefined);
        // The comment above says why; closing goes through the one helper.
        await closePullWithReason(opts.gh, replaced, `Replaced by #${pr}, ${why}.`);
      }
    } else if (opened !== null) {
      await store.put([opened], `run ${opts.runId}: PR #${pr} opened`);
    }
    // A hardening PR changes the files its correction named, and tests for
    // them. Anything else (rules, dependencies, config nobody asked for) is
    // a person's to decide, so the run stops here.
    const stray = item.pipeline === "hardening" ? await strayHardeningFiles(opts.gh, pr, item) : [];
    const strayReport: typeof report = {
      next: "escalate",
      reason: `this hardening PR changes files its correction did not name: ${stray.slice(0, 5).join(", ")}${stray.length > 5 ? ` and ${stray.length - 5} more` : ""}`,
      pr,
      attempt: opts.attempt,
      cause: "other",
    };
    const deadline = Date.parse(opts.now()) + opts.waitMs;
    let head = (await opts.gh.pull(pr)).head.sha;
    // A builder that never ran left this pull request as it was. Whatever its
    // gates say is about the old change, not the one this run was to make.
    const unbuilt = opts.buildResult === "refused";
    const stopped = unbuilt || stray.length > 0 || budget !== null;
    let checks = stopped ? [] : await gateChecks(opts.gh, head);
    for (; !stopped; ) {
      const agg = checks.find((c) => c.name === GATES_CHECK);
      if (agg !== undefined && agg.status === "completed") break;
      if (Date.parse(opts.now()) >= deadline) break;
      await sleep(opts.pollMs);
      head = (await opts.gh.pull(pr)).head.sha;
      checks = await gateChecks(opts.gh, head);
    }
    finalChecks = checks;
    finalHead = head;
    const agg = checks.find((c) => c.name === GATES_CHECK);
    if (plannedGates(agg?.summary).get("agent")?.passed === false) {
      // Only the explanation of the failure; an unreadable record is said by the read itself.
      agentWhy = (await verifierOutcomeOrFault(store, item.id, head)).outcome;
    }
    // The verifier's own stop is on the gates' check for the commit.
    budget ??= budgetGateReason(agg?.summary);
    if (budget !== null) {
      report = { next: "escalate", reason: budget, pr, attempt: opts.attempt, cause: "budget" };
    } else if (unbuilt) {
      report = { next: "escalate", reason: `the builder did not run, so the change this run was to make to PR #${pr} was not made: ${AGENT_NEVER_RAN}`, pr, attempt: opts.attempt, cause: "other" };
    } else if (stray.length > 0) {
      report = strayReport;
    } else if ((agg === undefined || agg.status !== "completed") && opts.waitMs <= 0) {
      // Hand off: the gates' own workflow finishes this run when they report,
      // so no job here sits billing minutes while it waits (fix 6).
      report = { next: "awaiting_gates", reason: `${GATES_CHECK} has not reported on ${head.slice(0, 7)} yet`, pr, attempt: opts.attempt };
    } else if (agg === undefined || agg.status !== "completed") {
      report = { next: "timed_out", reason: `${GATES_CHECK} did not report on ${head.slice(0, 7)} in ${Math.round(opts.waitMs / 60000)} min`, pr, attempt: opts.attempt };
    } else if (
      agg.conclusion !== "success" &&
      (item.reverifies ?? 0) < limit("reverifies") &&
      (await judgedBeforeThisAttempt(store, item.id, head, opts.attempt, opts.buildResult))
    ) {
      // The builder ran and pushed no new commit: its fix was new proof, not new code. The
      // gates on this commit judged the old proof, so deciding from them would throw the new
      // proof away. The same commit is judged again; no attempt is used.
      report = {
        next: "reverify",
        reason: `the builder changed no code on ${head.slice(0, 7)}, only what it showed, so the checks run again on the same commit to look at the new proof`,
        pr,
        attempt: opts.attempt,
        rejudge: true,
      };
    } else {
      const d = afterGates({ ...gateVerdicts(checks), attempt: opts.attempt, maxAttempts: opts.maxAttempts, ...failedGateWhy(agg.summary) });
      report = { next: d.next, reason: d.reason, pr, attempt: "attempt" in d ? d.attempt : opts.attempt, ...(d.next === "escalate" ? { cause: "stopped_trying" as const } : {}) };
      if (d.next === "retry" || d.next === "escalate") {
        // A verification the sandbox could not give is not the change's
        // failure. Rebuilding would spend the budget on the same verdict, so
        // the change waits for the repair and is verified again when it lands.
        // That holds only while the verifier and the judge found nothing of their own.
        // Lines no test runs, in tests that ran and passed, are the change's
        // own doing whatever else the sandbox could not give.
        const untested = checks.some((c) => c.name === "factory/gate-coverage" && c.conclusion === "failure") && checks.some((c) => c.name === "factory/gate-tests" && c.conclusion === "success");
        const stuck =
          gateVerdicts(checks).staticGate !== "failed" && !untested
            ? await reportsHolding(store, item.id, startedAt ?? opts.now()).catch(ifBroken("the sandbox reports filed during this run", [], "None are counted, so the change may go back to the builder for the sandbox's fault."))
            : [];
        // What the verifier itself concluded about this commit, if it did.
        // `fail` sends its findings to the builder; no verdict at all means
        // it never got to judge, which is not the change's fault.
        const read = await verifierOutcomeOrFault(store, item.id, head);
        const outcome = read.outcome;
        const kind = failureKind(agentOnlyFailure(checks), outcome);
        const reverifies = item.reverifies ?? 0;
        if (read.broke !== null) {
          // A stored record that cannot be read is not "never judged": verifying again would hide it.
          report = { next: "escalate", reason: read.broke, pr, attempt: opts.attempt, cause: "unreadable" };
          failures = gateFailures(checks, head, opts.attempt, opts.now());
        } else if (stuck.length > 0 && kind !== "change_rejected") {
          // Only when nothing concrete was found. A verifier or judge that rejected the
          // change named things the builder can fix, whatever the sandbox also lacked: an
          // open sandbox report must not hold those findings back. The report goes on
          // being worked on its own.
          report = {
            next: "wait_sandbox",
            reason: `the sandbox could not judge this change (${stuck.length} report${stuck.length === 1 ? "" : "s"} filed); it is verified again once the repair lands`,
            pr,
            attempt: opts.attempt,
          };
        } else if (kind === "needs_person") {
          // The verifier judged, and what is missing only a person can give (fix 1, Part D):
          // a builder retry or another verification cannot supply it.
          const needs = outcome.needs ?? [];
          report = {
            next: "escalate",
            reason: `the change could not be fully checked, and only you can give what is missing: ${needs.slice(0, 5).join("; ")}${needs.length > 5 ? ` and ${needs.length - 5} more` : ""}`,
            pr,
            attempt: opts.attempt,
            cause: "needs_person",
          };
          failures = gateFailures(checks, head, opts.attempt, opts.now(), { verifier: verifierSection(opts.gh.repo, outcome), history: [], finalAttempt: true });
        } else if (kind === "infrastructure" && reverifies < limit("reverifies")) {
          report = {
            next: "reverify",
            reason:
              `the verifier could not run its checks on ${head.slice(0, 7)}, so the change was not judged. ` +
              `Running the verifier again (${reverifies + 1} of ${limit("reverifies")}); no attempt is used`,
            pr,
            attempt: opts.attempt,
          };
        } else if (kind === "infrastructure") {
          report = {
            next: "escalate",
            reason: `the verifier could not run its checks on ${head.slice(0, 7)} after ${limit("reverifies") + 1} tries, so the change has never been judged; this is the factory's problem, not the change's`,
            pr,
            attempt: opts.attempt,
            cause: "never_judged",
          };
          failures = gateFailures(checks, head, opts.attempt, opts.now());
        } else {
          // What earlier attempts at this request learned is read from the
          // request's own history, whichever work item held them (fix 7).
          const verifier = verifierSection(opts.gh.repo, outcome);
          const earlierHistory = await readHistory(store, item);
          const thisFailure = failureEntry(item.id, opts.attempt, head, opts.now(), checks, verifier);
          const repeated = repeatedFindings(earlierHistory, thisFailure.findings ?? []);
          // One stop rule for every pipeline: after the same number of failed
          // attempts at one request with no merge, a person decides.
          const limit = opts.requestAttempts ?? DEFAULT_REQUEST_ATTEMPTS;
          const used = failedAttempts(withEntries(earlierHistory, [thisFailure]));
          const stopped = d.next === "retry" && used >= limit;
          if (stopped) report = { next: "escalate", reason: stopReason(earlierHistory, thisFailure, limit), pr, attempt: opts.attempt, cause: "stopped_trying" };
          const ending = stopped || d.next === "escalate";
          requestHistory = {
            path: historyPath(requestKey(item)),
            content: json(withEntries(earlierHistory, [thisFailure, ...(ending ? [stoppedEntry(item.id, opts.attempt, opts.now(), report.reason)] : [])])),
          };
          failures = gateFailures(checks, head, opts.attempt, opts.now(), {
            verifier,
            history: failureHistory(earlierHistory, head),
            finalAttempt: !ending && (d.next === "retry" && d.attempt >= opts.maxAttempts || used + 1 >= limit),
            repeated,
          });
        }
      }
    }
  }

  // A person who put the hold label on the PR has stopped the factory acting
  // on it by itself. Nothing is retried or re-verified; the item waits in
  // review and says why.
  if (pr !== null && (report.next === "retry" || report.next === "reverify")) {
    const held = await opts.gh.pull(pr).then((p) => p.labels.some((l) => l.name === HOLD_LABEL), () => false);
    if (held) {
      await opts.gh
        .send("POST", `repos/${opts.gh.repo}/issues/${pr}/comments`, {
          body: `The factory would ${report.next === "retry" ? "have a builder fix this change again" : "have run the verifier again"}, but this PR carries the \`${HOLD_LABEL}\` label, so it stopped. Remove the label and comment \`/retry\` to let it carry on.`,
        })
        .catch(() => undefined);
      report = { next: "timed_out", reason: `the PR is on hold (${HOLD_LABEL}); the factory stopped acting on it`, pr, attempt: opts.attempt, cause: "hold" };
      failures = null;
    }
  }

  if (report.next === "awaiting_gates" && pr !== null) {
    const doc: Handoff = { run: opts.runId, work_item: item.id, pr, attempt: opts.attempt, build_result: opts.buildResult, steps, parked_at: opts.now(), started_at: startedAt, actions_run: actionsRun };
    const now = opts.now();
    const ledger = await store.ledger(now);
    const opened = await ensureOpenedRun(store, item, opts.runId, pr, now);
    await store.put(
      [
        { path: workItemPath(item.id), content: json(withWaiting({ ...item, status: "in_review", pr }, waitingFor(report, now, opts.maxAttempts))) },
        { path: LEDGER, content: json(withStatus(ledger, item, "in_review", pr, now)) },
        { path: handoffPath(opts.runId), content: json(doc) },
        ...(opened === null ? [] : [opened]),
      ],
      `run ${opts.runId}: ${item.id} waits for the gates on PR #${pr}`,
    );
    await setPhase(opts.gh, opts.runId, "waiting_on_checks", { at: now, next: "the gates' verdict" }).catch(() => false);
    return report;
  }

  // The verifier could not run its checks, so the change has not been judged.
  // The run stays open (its handoff and live record are kept, because the
  // gates will report again and this runs again then), the item stays in
  // review, and the verifier is run again without using an attempt.
  if (report.next === "reverify" && pr !== null) {
    const at = opts.now();
    const ledger = await store.ledger(at);
    const waiting: WorkItemDoc = withWaiting({ ...item, status: "in_review", pr, reverifies: (item.reverifies ?? 0) + 1, last_error: null }, waitingFor(report, at, opts.maxAttempts));
    // The run stays open, and its record already says how each gate came out.
    const sofar = record(report, finalChecks, finalHead, "in_review");
    await store.put(
      [
        { path: workItemPath(item.id), content: json(waiting) },
        { path: LEDGER, content: json(withStatus(ledger, waiting, "in_review", pr, at)) },
        { path: sofar.path, content: json({ ...(JSON.parse(sofar.content) as object), outcome: "draft_pr", escalated: false }) },
      ],
      `run ${opts.runId}: ${item.id} ${report.rejudge === true ? "new proof on an unchanged commit" : "verifier did not run"}; verifying PR #${pr} again (${waiting.reverifies} of ${limit("reverifies")})`,
    );
    await setPhase(opts.gh, opts.runId, "waiting_on_checks", { at, next: report.rejudge === true ? "the checks, run again on the new proof" : "the verifier, run again" }).catch(() => false);
    const asker = issueNumber(item.source?.ref);
    if (asker !== null) await setStatus(opts.gh, asker, item.id, withSpend(roundHeadline(report), steps), new Date(at));
    const head = finalHead ?? (await opts.gh.pull(pr)).head.sha;
    await opts.gh.dispatchWorkflow("factory-reverify.yml", undefined, { pr_number: String(pr), head_sha: head }).catch(async (e: unknown) => {
      // A repo that has not installed the workflow yet must not hang: the
      // reason is said on the PR and a person can re-run the failed job.
      await opts.gh
        .send("POST", `repos/${opts.gh.repo}/issues/${pr}/comments`, {
          body:
            `The verifier could not run its checks on this commit, so the change has not been judged. The factory tried to run it again but could not (${(e as Error).message.split("\n")[0] ?? "dispatch failed"}). ` +
            "Re-run all jobs of the latest `factory-gates` run, or upgrade the factory so it can do this itself.",
        })
        .catch(() => undefined);
    });
    await opts.gh
      .send("POST", `repos/${opts.gh.repo}/issues/${pr}/comments`, {
        body: report.rejudge === true
          ? `**The builder fixed what it showed, not the code.** This commit's checks ran before that, so they are running again to look at the new proof (${waiting.reverifies} of ${limit("reverifies")}); no attempt has been used.`
          : `**The verifier could not run its checks on this commit**, so nothing is known about the change yet. It is being run again (${waiting.reverifies} of ${limit("reverifies")}); no attempt has been used.\n\n` +
            `Why it could not judge: ${report.reason}.`,
      })
      .catch(() => undefined);
    return report;
  }

  // Where the item goes. A run that timed out waiting is left in review with
  // its PR: the gates may still report, and merge reads them directly.
  const status: Status =
    report.next === "clear" || report.next === "verify" || report.next === "timed_out" || report.next === "wait_sandbox"
      ? "in_review"
      : report.next === "retry"
        ? "running"
        : report.next === "requeued"
          ? "queued"
          : report.next === "nothing_to_change"
            ? "needs_info"
            : "escalated";
  // Merge reads only PRs that are out of draft, so clearing is what hands the
  // PR to merge (or to a person, when its pipeline needs one). Before the run
  // is recorded as finished: if GitHub refuses, the run is still unfinished
  // and is finished later, never recorded as cleared behind a draft.
  if (pr !== null && report.next === "clear") await opts.gh.markReady(pr);
  // A step stopped part-way may have pushed to a pull request that was already
  // out of draft: unfinished work goes back to draft, where merge cannot reach it.
  if (pr !== null && budget !== null) await opts.gh.markDraft(pr);
  const now = opts.now();
  const ledger = await store.ledger(now);
  // New news about the item, so the one reminder it may get starts over.
  const unreminded = Object.fromEntries(Object.entries(item).filter(([k]) => k !== "nudged_at")) as unknown as WorkItemDoc;
  const next: WorkItemDoc = withWaiting({
    ...unreminded,
    status,
    ...(pr === null ? {} : { pr }),
    ...(report.next === "requeued" ? { requeues: (item.requeues ?? 0) + 1 } : {}),
    // A verdict, or a decision to stop, ends the run of verifier retries.
    reverifies: 0,
    gate_reruns: 0,
    ...(report.next === "requeued" || report.next === "escalate"
      ? { last_error: report.reason.slice(0, 500) }
      : { last_error: null }),
  }, waitingFor(report, now, opts.maxAttempts));
  await store.put(
    [
      { path: workItemPath(item.id), content: json(next) },
      { path: LEDGER, content: json(withStatus(ledger, next, status, pr, now)) },
      // A retry's live record goes only once the next attempt is dispatched,
      // so a dispatch GitHub refuses is made again (finishStalledRuns).
      ...(report.next !== "retry"
        ? endLive(opts.runId, item.id, live?.actions_run, now)
        : (live as { schema?: string } | null)?.schema === "live/1"
          ? [{ path: livePath(opts.runId), content: json({ ...live, finishing_at: now }) }]
          : []),
      ...(handed === null ? [] : [{ path: handoffPath(opts.runId), content: null }]),
      record(report, finalChecks, finalHead, status),
      ...(failures === null ? [] : [{ path: gateFailuresPath(item.id), content: json(failures) }]),
      ...(requestHistory === null ? [] : [requestHistory]),
    ],
    `run ${opts.runId}: ${item.id} ${report.next}`,
  );

  const asked = issueNumber(item.source?.ref);
  if (asked !== null) await setStatus(opts.gh, asked, item.id, withSpend(roundHeadline(report), steps), new Date(now));

  if (report.next === "retry") {
    const { dispatchRun } = await import("./dispatch-run.js");
    await dispatchRun({ gh: opts.gh, workItem: item.id, allow: ["running"], liveOk: true, inputs: { attempt: String(report.attempt), pr_number: String(pr ?? 0) } });
    await store.put(endLive(opts.runId, item.id, live?.actions_run, opts.now()), `run ${opts.runId}: attempt ${report.attempt} dispatched`);
    // Say, where the reviewer is looking, that the factory is not waiting for
    // them: what was rejected, and that it is already fixing it.
    if (pr !== null) {
      await opts.gh
        .send("POST", `repos/${opts.gh.repo}/issues/${pr}/comments`, {
          body: retryComment(report, opts.maxAttempts, failures as { verifier?: VerifierSection; items?: { check: string; title: string | null }[] } | null),
        })
        .catch(() => undefined);
    }
  }
  if (report.next === "requeued") {
    const issue = issueNumber(item.source?.ref);
    if (issue !== null) {
      const at = new Date(now);
      const hhmm = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")} UTC`;
      await opts.gh
        .send("POST", `repos/${opts.gh.repo}/issues/${issue}/comments`, {
          body: `I picked this up at ${hhmm} but could not finish the step (${report.reason}).${factoryFault(report.reason) ? ` ${NOT_YOURS}` : ""} Trying again in 5 minutes.`,
        })
        .catch(() => undefined);
      await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${issue}/labels`, { labels: ["factory:queued"] }).catch(() => undefined);
    }
  }
  if (pr !== null && (report.next === "clear" || report.next === "escalate")) {
    const label = report.next === "clear" ? "factory:cleared" : "factory:escalated";
    await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${pr}/labels`, { labels: [label] }).catch(() => undefined);
  }
  if (report.next === "nothing_to_change" && asked !== null) {
    const words = report.reason.replace(/@/g, "@\u200b").replace(/\s*\n\s*/g, " ");
    await opts.gh
      .send("POST", `repos/${opts.gh.repo}/issues/${asked}/comments`, {
        body: `**There was nothing to change,** so there is no pull request. In the builder's words:\n\n> ${words}\n\nClose this issue if you agree. If it missed something, reply here with what, and it looks again.`,
      })
      .catch(() => undefined);
  }
  // A reply or `/retry` can restart the item while this run is still ending;
  // saying afterwards that the factory stopped would then be false.
  const restarted = async (): Promise<boolean> => {
    const now = await store.get<WorkItemDoc>(workItemPath(item.id), "work-item").catch(ifBroken("the work item", null, "It is treated as not restarted."));
    return now !== null && (now.status !== "escalated" || (now.runs ?? []).at(-1) !== (item.runs ?? []).at(-1));
  };
  if (budget !== null && !(await restarted())) {
    const issue = issueNumber(item.source?.ref);
    // The gates job already told the pull request of a verifier's stop.
    for (const target of new Set([issue, built !== null || issue === null ? pr : null])) {
      if (target === null) continue;
      await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${target}/comments`, { body: budgetComment(budget, pr) }).catch(() => undefined);
    }
  } else if (report.next === "escalate" && !(await restarted())) {
    const target = pr ?? issueNumber(item.source?.ref);
    if (target !== null) {
      const body = await escalationBody(opts.gh, item.id, report.reason, failures, pr).catch(
        ifBroken("what the factory knows about this stop", `The factory stopped on this and needs a person: ${report.reason}.\n\n${whatNext(report.reason, pr)}`, "The comment gives the reason alone."),
      );
      await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${target}/comments`, { body }).catch(() => undefined);
    }
  }
  return report;
}

/**
 * The comment left on a PR when its gates failed and the factory is trying
 * again by itself: what was rejected, in the verifier's own findings where it
 * gave them, and which attempt is next. A reviewer should never have to guess
 * whether the factory has noticed.
 *
 * @param report - the retry decision
 * @param maxAttempts - the cap, so the comment says "attempt 2 of 3"
 * @param failures - the failure document the next attempt will read
 */
export function retryComment(
  report: AfterGatesReport,
  maxAttempts: number,
  failures: { verifier?: VerifierSection; items?: { check: string; title: string | null }[] } | null,
): string {
  const lines = [
    say.retryOpening(report.attempt - 1, report.attempt, maxAttempts),
    "",
  ];
  const findings = failures?.verifier?.findings ?? [];
  const judged = (failures as { acceptance?: AcceptanceSection } | null)?.acceptance?.items ?? [];
  if (findings.length > 0 || judged.length > 0) {
    if (findings.length > 0) {
      lines.push("The verifier ran the change in the real app and found:", "");
      for (const f of findings) {
        lines.push(`- **${f.check}**${f.route === undefined ? "" : ` (\`${f.route}\`)`}: expected ${f.expected.replace(/\.$/, "")}; saw ${f.observed.replace(/\.$/, "")}.`);
      }
    }
    if (judged.length > 0) {
      if (findings.length > 0) lines.push("");
      lines.push("The acceptance judge looked at what the change made and would not accept it:", "");
      for (const i of judged) lines.push(`- ${i.surface === "" ? "" : `**${i.surface}**: `}${i.what}`);
    }
    lines.push("", "The builder reads exactly these, reproduces each, and fixes the cause.");
  } else if ((failures?.items ?? []).length > 0) {
    lines.push("What failed:", "");
    for (const i of failures!.items!) lines.push(`- \`${i.check}\`: ${i.title ?? "failed"}`);
  } else {
    lines.push(report.reason);
  }
  return lines.join("\n");
}

/**
 * A factory change that was held or escalated and then passed its gates on its
 * own: after a sandbox repair the stuck branch is brought up to date and
 * verified again, which no factory run is waiting to see. Nothing else would
 * hand it to merge, so it stayed a draft with its stopped labels. When the
 * gates are green on its head, it is cleared as a run would have cleared it.
 */
export async function clearHeldChange(opts: {
  readonly gh: GitHub;
  readonly pr: number;
  readonly now: () => string;
}): Promise<string> {
  const store = new FactoryStore(opts.gh);
  const now = opts.now();
  const ledger = await store.ledger(now);
  const open = ledger.open.find((o) => o.pr === opts.pr);
  if (open === undefined) return say.notOurChange(opts.pr);
  if (open.status !== "in_review" && open.status !== "escalated") return say.notStopped(open.work_item, open.status);
  // Gates that pass on half-done work do not finish it. A verifier's own stop
  // is another matter: a later pass of the gates is the judgment it lacked.
  const last = (await store.get<WorkItemDoc>(workItemPath(open.work_item), "work-item"))?.runs?.at(-1);
  const summary = last === undefined ? "" : (await store.data.readJson<{ summary?: string }>(runPath(last)).catch(ifBroken("the last run's record", null, "Its summary is left out.")))?.summary ?? "";
  if (summary.toLowerCase().startsWith(BUDGET_REASON) && !summary.includes("the verifier step")) {
    return say.stoppedOnMoney(opts.pr);
  }
  const pull = await opts.gh.pull(opts.pr);
  const checks = await gateChecks(opts.gh, pull.head.sha);
  const agg = checks.find((c) => c.name === GATES_CHECK);
  if (agg === undefined || agg.status !== "completed" || agg.conclusion !== "success") {
    return say.checksNotPassed();
  }
  const names = new Set((pull.labels ?? []).map((l) => l.name));
  const stale = ["factory:escalated", "factory:in-progress"].filter((n) => names.has(n));
  if (!pull.draft && stale.length === 0 && names.has("factory:cleared")) return say.alreadyCleared(opts.pr);

  await opts.gh.markReady(opts.pr);
  for (const n of stale) {
    await opts.gh.send("DELETE", `repos/${opts.gh.repo}/issues/${opts.pr}/labels/${encodeURIComponent(n)}`).catch(() => undefined);
  }
  if (!names.has("factory:cleared")) {
    await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${opts.pr}/labels`, { labels: ["factory:cleared"] }).catch(() => undefined);
  }
  const doc = await store.get<WorkItemDoc>(workItemPath(open.work_item), "work-item");
  if (doc !== null && open.status === "escalated") {
    await store.put(
      [
        { path: workItemPath(open.work_item), content: json(withWaiting({ ...doc, status: "in_review" }, null)) },
        { path: LEDGER, content: json(withStatus(ledger, doc, "in_review", opts.pr, now)) },
      ],
      `${open.work_item} cleared: its gates passed after a sandbox repair`,
    );
  }
  return say.cleared(open.work_item, opts.pr);
}

/**
 * What asking to retry a change that is waiting in review came to.
 *
 * kind: `retried` (the builder was started again with what failed), `reverified`
 *   (the verifier had not judged the change, so it was run again), `nothing`
 *   (there is nothing to retry, and `reason` says why), or `not_reviewed` (the
 *   item is not waiting in review, so this is not the path for it).
 * attempt: the attempt started, for `retried`.
 * reason: the answer in plain words, for the person who asked.
 */
export interface RetryReviewedReport {
  readonly kind: "retried" | "reverified" | "nothing" | "not_reviewed";
  readonly attempt?: number;
  readonly reason: string;
  /** For `nothing`: why nothing was done. Each cause is classified in `RETRY_NOTHING`. */
  readonly cause?: RetryNothing;
}

/**
 * Retry a change that is waiting in review because its gates failed (or never
 * reported): the answer to "rerun" on a draft whose verification failed.
 *
 * Until this existed a retry meant "start attempt 1 of the item", and an item
 * in review does not start at attempt 1, so the person pressed Retry, got a
 * green run that did nothing, and was left to guess why. Retrying a reviewed
 * change means: hand what failed back to the builder, as the next attempt, on
 * the same PR. A change whose gates pass is told so rather than re-run.
 *
 * A person asking is allowed past the cap: past it, the count starts again at
 * attempt 2 so a fresh round of three tries is possible.
 *
 * @param opts.gh - repository client
 * @param opts.workItem - the item
 * @param opts.maxAttempts - the retry cap
 * @param opts.now - clock
 */
export async function retryReviewedItem(opts: {
  readonly gh: GitHub;
  readonly workItem: string;
  readonly maxAttempts: number;
  readonly now: () => string;
  /**
   * A trusted reviewer's change request to act on. With it the change is
   * revised whatever state its gates are in, up to the revisions limit times.
   */
  readonly feedback?: { readonly by: string; readonly text: string; readonly url?: string };
}): Promise<RetryReviewedReport> {
  const store = new FactoryStore(opts.gh);
  const item = await store.get<WorkItemDoc>(workItemPath(opts.workItem), "work-item");
  if (item === null) throw new Error(`${opts.workItem} is not on the data ref`);
  const pr = typeof item.pr === "number" && item.pr > 0 ? item.pr : null;
  // A change that stopped for a person still has its pull request: retrying it
  // is the next step on that pull request too, not a new build from attempt 1.
  if ((item.status !== "in_review" && item.status !== "escalated") || pr === null) {
    return { kind: "not_reviewed", reason: `${item.id} is ${item.status}${pr === null ? " and has no PR" : ""}` };
  }
  const head = (await opts.gh.pull(pr)).head.sha;
  const checks = await gateChecks(opts.gh, head);
  const agg = checks.find((c) => c.name === GATES_CHECK);
  const asked = opts.feedback;
  // A change this answer leaves parked says why on the item, so the pull request never goes quiet.
  const park = async (cause: RetryNothing, reason: string): Promise<RetryReviewedReport> => {
    const waiting = waitingAfterRetry("nothing", cause, undefined, opts.now(), opts.maxAttempts);
    if (waiting !== null) {
      await store.put([{ path: workItemPath(item.id), content: json(withWaiting(item, waiting)) }], `${item.id}: waiting (${cause})`).catch(ifBroken("the work item's waiting note", undefined, "The pull request does not say why it waits."));
    }
    return { kind: "nothing", reason, cause };
  };
  // A reviewer's change request is about a change whose gates may well be
  // green, so the state of the gates does not decide whether it is acted on.
  if (asked === undefined && (agg === undefined || agg.status !== "completed")) {
    return park("checks_running", say.retryChecksRunning());
  }
  if (asked === undefined && agg !== undefined && (agg.conclusion === "success" || agg.conclusion === "neutral" || agg.conclusion === "skipped")) {
    return park("waiting_to_merge", say.retryWaitingToMerge());
  }
  if (asked !== undefined && (item.revisions ?? 0) >= limit("revisions")) {
    return park("revised_enough", say.retryRevisedEnough(limit("revisions")));
  }
  if ((await opts.gh.pull(pr)).labels.some((l) => l.name === HOLD_LABEL)) {
    return park("held", say.retryHeldByLabel(HOLD_LABEL));
  }

  const read = await verifierOutcomeOrFault(store, item.id, head);
  if (read.broke !== null) return park("unreadable", read.broke);
  const outcome = read.outcome;
  if (asked === undefined && failureKind(agentOnlyFailure(checks), outcome) !== "change_rejected") {
    // The builder is only handed a change the verifier rejected. Here it did
    // not: it never judged, or it could not finish checking. A builder has
    // nothing to fix (seen live: it made no commit, no check ran again, and the
    // request went straight back to stopped), so the verifier runs again.
    {
      const at = opts.now();
      const back: WorkItemDoc = withWaiting({ ...item, status: "in_review", reverifies: 0, last_error: null }, waitingAfterRetry("reverified", undefined, undefined, at, opts.maxAttempts));
      await store.put(
        [
          { path: workItemPath(item.id), content: json(back) },
          { path: LEDGER, content: json(withStatus(await store.ledger(at), back, "in_review", pr, at)) },
        ],
        `${item.id}: checked again after a person asked`,
      );
    }
    await opts.gh.dispatchWorkflow("factory-reverify.yml", undefined, { pr_number: String(pr), head_sha: head });
    return { kind: "reverified", reason: `the verifier had not finished checking ${head.slice(0, 7)}, so it is being run again` };
  }

  const lastRun = (item.runs ?? []).at(-1);
  // A run still waiting on its gates left a handoff that says which attempt it
  // was. One that finished has a record, which carries the attempt on its
  // gates and steps rather than at the top.
  const parked = lastRun === undefined ? null : await store.data.readJson<Handoff>(handoffPath(lastRun)).catch(ifBroken("the hand-over record of the last run", null, "The attempt is counted from the run's own record instead."));
  const last =
    lastRun === undefined || parked !== null
      ? null
      : await store.data
          .readJson<{ steps?: { attempt?: number }[]; gates?: { attempt?: number }[] }>(runPath(lastRun))
          .catch(ifBroken("the last run's record", null, "The attempt is counted as the first."));
  const failedAttempt = Math.max(1, parked?.attempt ?? last?.gates?.[0]?.attempt ?? last?.steps?.[0]?.attempt ?? 1);
  const next = failedAttempt + 1 > opts.maxAttempts ? 2 : failedAttempt + 1;
  const at = opts.now();
  const ledger = await store.ledger(at);
  const earlierHistory = await readHistory(store, item);
  const verifier = verifierSection(opts.gh.repo, outcome);
  const thisFailure = failureEntry(item.id, failedAttempt, head, at, checks, verifier);
  const history = failureHistory(earlierHistory, head);
  const marks: HistoryEntry[] =
    asked === undefined
      ? [thisFailure]
      : [{ at, work_item: item.id, kind: "reviewer_asked", pr, note: `${asked.by}: ${asked.text.slice(0, 600)}` }];
  const base = gateFailures(checks, head, failedAttempt, at, {
    verifier,
    history,
    finalAttempt: asked === undefined && next >= opts.maxAttempts,
  }) as Record<string, unknown>;
  const failures =
    asked === undefined
      ? base
      : {
          ...base,
          reviewer: { by: asked.by, text: asked.text.slice(0, 4000), ...(asked.url === undefined ? {} : { url: asked.url }) },
          note:
            `A trusted reviewer, @${asked.by}, asked for changes on this PR. What they said is in \`reviewer.text\`. ` +
            "Make what they ask on this same PR and nothing else: do not start the work over, and answer each point in the report's `focus`.",
        };
  const running: WorkItemDoc = withWaiting({
    ...item,
    status: "running",
    reverifies: 0,
    last_error: null,
    ...(asked === undefined ? {} : { revisions: (item.revisions ?? 0) + 1 }),
  }, waitingAfterRetry("retried", undefined, next, at, opts.maxAttempts));
  await store.put(
    [
      { path: workItemPath(item.id), content: json(running) },
      { path: LEDGER, content: json(withStatus(ledger, running, "running", pr, at)) },
      { path: gateFailuresPath(item.id), content: json(failures) },
      { path: historyPath(requestKey(item)), content: json(withEntries(earlierHistory, marks)) },
      // The run that was waiting on these gates is over: the retry is a new one.
      ...(lastRun === undefined || parked === null ? [] : [{ path: handoffPath(lastRun), content: null }, { path: livePath(lastRun), content: null }]),
    ],
    asked === undefined ? `${item.id}: retried as attempt ${next} after a person asked` : `${item.id}: revised as attempt ${next} on @${asked.by}'s request`,
  );
  const { dispatchRun } = await import("./dispatch-run.js");
  await dispatchRun({ gh: opts.gh, workItem: item.id, allow: ["running"], liveOk: true, inputs: { attempt: String(next), pr_number: String(pr) } });
  await opts.gh
    .send("POST", `repos/${opts.gh.repo}/issues/${pr}/comments`, {
      body:
        asked === undefined
          ? retryComment({ next: "retry", reason: "a person asked for a retry", pr, attempt: next }, opts.maxAttempts, failures as { verifier?: VerifierSection; items?: { check: string; title: string | null }[] })
          : `**Revising this change** because @${asked.by} asked for changes: a builder is making them on this PR now (revision ${(item.revisions ?? 0) + 1} of ${limit("revisions")}), and the checks run again when it pushes.`,
    })
    .catch(() => undefined);
  return {
    kind: "retried",
    attempt: next,
    reason: asked === undefined ? `handed what failed on ${head.slice(0, 7)} back to the builder as attempt ${next}` : `handed @${asked.by}'s change request to the builder as attempt ${next}`,
  };
}

export function issueNumber(ref: string | null | undefined): number | null {
  const m = /^#(\d+)$/.exec(ref ?? "");
  return m === null ? null : Number(m[1]);
}

/* ------------------------------------------------------------------ triage */

export const TRIAGE_OUTCOMES = ["proceed", "needs_info", "out_of_scope", "duplicate"] as const;
export type TriageOutcome = (typeof TRIAGE_OUTCOMES)[number];

export interface TriageResult {
  readonly outcome: TriageOutcome;
  readonly reason: string;
  readonly duplicate_of?: string;
  /** For `needs_info`: the one question to put to the author. */
  readonly question?: string;
  /**
   * What the factory now believes is being asked, in its own words.
   *
   * The playback. Written whenever triage can say it, and read at the top of
   * the next run so a conversation builds rather than restarting. When this
   * can be written with nothing filled in, the conversation is over — that is
   * the end condition, and there is no turn limit.
   */
  readonly understood?: string;
}

/**
 * Problems with a triage result, or none.
 *
 * When `outcome === "needs_info"` and `question` is present, that question is
 * the reason triage paused — `reason` is optional there so a model following
 * the prompt's `question` + `understood` shape is accepted rather than rejected.
 *
 * @param r - parsed JSON written by triage
 * @returns list of validation errors, empty when valid
 */
export function triageProblems(r: unknown): readonly string[] {
  if (typeof r !== "object" || r === null) return ["the triage result is not an object"];
  const o = r as Record<string, unknown>;
  const out: string[] = [];
  if (!TRIAGE_OUTCOMES.includes(o["outcome"] as TriageOutcome)) out.push(`outcome must be one of ${TRIAGE_OUTCOMES.join(", ")}`);
  const hasReason = typeof o["reason"] === "string" && o["reason"].trim() !== "";
  const hasQuestion = typeof o["question"] === "string" && o["question"].trim() !== "";
  if (o["outcome"] === "needs_info") {
    if (!hasQuestion) {
      // The factory posts this question itself, so there has to be one. When the
      // agent was asked to both record the outcome and remember to comment, the
      // comment was the half that went missing — and the author of the request
      // was left with an acknowledgement and then permanent silence.
      out.push("needs_info names the one question to ask the author, in question");
    }
  } else if (!hasReason) {
    out.push("reason is required");
  }
  if (o["outcome"] === "duplicate" && (typeof o["duplicate_of"] !== "string" || !/^wi_[0-9A-HJKMNP-TV-Z]{26}$/.test(o["duplicate_of"]))) {
    out.push("a duplicate names the work item it duplicates in duplicate_of (wi_…)");
  }
  return out;
}

/**
 * Normalize a valid triage result so `reason` is always populated even when
 * `needs_info` supplied `question` without repeating it under `reason`.
 *
 * @param raw - validated triage result
 * @returns normalized triage result with a non-empty `reason`
 */
export function normalizeTriageResult(raw: TriageResult): TriageResult {
  const reason =
    typeof raw.reason === "string" && raw.reason.trim() !== ""
      ? raw.reason.trim()
      : (raw.question ?? "").trim();
  return { ...raw, reason };
}

const TRIAGE_STATUS: Record<TriageOutcome, Status> = {
  proceed: "running",
  needs_info: "needs_info",
  out_of_scope: "rejected",
  duplicate: "duplicate",
};

/**
 * What the factory says to the author when triage ends the pipeline.
 *
 * Rendered here, from the recorded outcome, rather than left to the agent to
 * remember: `needs_info`, `out_of_scope` and `duplicate` all stop the run, and
 * all three were silent whenever the agent's own job did not finish cleanly.
 * The live install's very first feature request died exactly this way — the
 * outcome reached the work item, the question never reached the issue.
 */
export function triageMessage(result: TriageResult): string {
  switch (result.outcome) {
    case "needs_info":
      return (
        `**One question before I start.**\n\n${(result.question ?? result.reason).trim()}\n\n` +
        `Answer in a comment here and I will pick this up again — nothing else is needed from you.`
      );
    case "out_of_scope":
      return (
        `**I am not going to take this on.** ${result.reason.trim()}\n\n` +
        `If that is wrong, say so in a comment and it will be looked at again.`
      );
    case "duplicate":
      return (
        `**This looks like a duplicate.** ${result.reason.trim()}\n\n` +
        `If it is actually a different problem, say so in a comment and it will be reopened as its own item.`
      );
    case "proceed":
      return "";
  }
}

const TRIAGE_LABEL: Partial<Record<TriageOutcome, string>> = {
  needs_info: "factory:needs-info",
  out_of_scope: "factory:out-of-scope",
  duplicate: "factory:duplicate",
};

/** Marks the factory's own outcome comment, so saying it twice is impossible. */
const triageMarker = (workItem: string): string => `<!-- bsf:triage:${workItem} -->`;

/**
 * Tell the author what triage decided, on the thread they opened.
 *
 * Idempotent: the marker means this can be called from the role's own run and
 * again from the safety net that runs whatever happened, without the author
 * hearing it twice. Returns whether anything was posted.
 */
export async function announceTriage(
  gh: GitHub,
  workItem: string,
  source: string | null | undefined,
  result: TriageResult,
): Promise<boolean> {
  const target = issueNumber(source);
  if (target === null || result.outcome === "proceed") return false;
  const marker = triageMarker(workItem);
  const existing = await gh
    .get<readonly { readonly body?: string }[]>(`repos/${gh.repo}/issues/${target}/comments?per_page=100`)
    .catch(ifBroken("the comments on the request", [], "The note may be posted twice."));
  if (existing.some((c) => (c.body ?? "").includes(marker))) return false;
  await gh.send("POST", `repos/${gh.repo}/issues/${target}/comments`, {
    body: `${triageMessage(result)}\n\n${marker}`,
  });
  const label = TRIAGE_LABEL[result.outcome];
  if (label !== undefined) {
    await gh.send("POST", `repos/${gh.repo}/issues/${target}/labels`, { labels: [label] }).catch(() => undefined);
  }
  return true;
}

/** Apply triage's outcome to the item, which is what tells the rest of the run whether to go on. */
export async function writeTriage(gh: GitHub, workItem: string, rawResult: TriageResult, now: string): Promise<Status> {
  const result = normalizeTriageResult(rawResult);
  const store = new FactoryStore(gh);
  const item = await store.get<WorkItemDoc & { related?: readonly string[] }>(workItemPath(workItem), "work-item");
  if (item === null) throw new Error(`${workItem} is not on the data ref`);
  const status = TRIAGE_STATUS[result.outcome];
  if (status === item.status) {
    // Already recorded — but the author may still not have been told, which is
    // the whole failure this guards against. Announcing is idempotent.
    await announceTriage(gh, item.id, item.source?.ref, result).catch(() => undefined);
    return status;
  }
  const related =
    result.duplicate_of === undefined ? item.related ?? [] : [...new Set([...(item.related ?? []), result.duplicate_of])];
  const ledger = await store.ledger(now);
  const updatedItem: WorkItemDoc & { related?: readonly string[]; triage_reason?: string } = {
    ...item,
    status,
    related,
    triage_reason: result.question ?? result.reason,
  };
  const changes: { path: string; content: string | null }[] = [
    { path: workItemPath(item.id), content: json(updatedItem) },
    { path: LEDGER, content: json(withStatus(ledger, updatedItem, status, null, now)) },
  ];

  await store.put(changes, `triage: ${item.id} ${result.outcome}`);
  // The factory speaks for itself. This used to be a line in the role's prompt
  // asking the agent to "also comment", which meant the author heard nothing
  // whenever the agent wrote its outcome and stopped.
  await announceTriage(gh, item.id, item.source?.ref, result).catch(() => undefined);

  // Keep the conversation. A question asked and forgotten is how the second
  // turn ends up repeating the first.
  if (result.outcome === "needs_info" && result.question !== undefined) {
    await appendTurn(gh, item.id, { at: now, who: "factory", text: result.question }, result.understood ?? null, [
      result.question,
    ]).catch(() => undefined);
  }
  return status;
}

/**
 * The safety net: say something about an item whose run ended without a PR.
 *
 * Runs whatever happened to the roles, because the case that matters is the
 * one where a role's own job failed. Reads the recorded outcome rather than any
 * job's result, and is idempotent, so it is harmless when the run went fine.
 */
export async function announceTerminalState(gh: GitHub, workItem: string): Promise<string> {
  const store = new FactoryStore(gh);
  const item = await store.get<WorkItemDoc & { triage_reason?: string }>(workItemPath(workItem), "work-item");
  if (item === null) return `${workItem} is not on the data ref`;
  if (typeof item.pr === "number") return `${workItem} is PR #${item.pr}; nothing to say here`;
  const outcome = ({ needs_info: "needs_info", rejected: "out_of_scope", duplicate: "duplicate" } as const)[
    item.status as "needs_info" | "rejected" | "duplicate"
  ];
  if (outcome === undefined) return `${workItem} is ${item.status}; nothing to say here`;
  // needs_info without a triage reason did not come from triage: the run ended
  // with nothing to change, and finishRun already said so on the issue.
  if (outcome === "needs_info" && item.triage_reason === undefined) return `${workItem} is waiting on a reply to what the run already said; nothing to add`;
  const reason = item.triage_reason ?? "Triage stopped here and did not record why.";
  const said = await announceTriage(gh, item.id, item.source?.ref, {
    outcome,
    reason,
    ...(outcome === "needs_info" ? { question: reason } : {}),
  });
  return said ? `told ${item.source?.ref ?? "the dashboard"} that ${workItem} is ${item.status}` : `${workItem}: already said`;
}

/** Whether the run should go on past triage: the item is still the run's. */
export async function itemStatus(gh: GitHub, workItem: string): Promise<string> {
  const item = await new FactoryStore(gh).get<WorkItemDoc>(workItemPath(workItem), "work-item");
  if (item === null) throw new Error(`${workItem} is not on the data ref`);
  return item.status;
}

/* ------------------------------------------------------------------ reaper */

/**
 * An Actions run's status. A run GitHub no longer has is over. Any other
 * failure to ask is "unknown", never over: with the rate limit spent, every
 * live run read as dead, and its item was queued to be built a second time.
 */
async function actionsRunStatus(gh: GitHub, run: number): Promise<string> {
  // A rollup asks about the same live runs three times over; one answer
  // serves it for the few seconds it takes.
  const seen = runStatuses.get(gh) ?? new Map<number, { status: string; at: number }>();
  runStatuses.set(gh, seen);
  const was = seen.get(run);
  if (was !== undefined && Date.now() - was.at < STATUS_FRESH_MS) return was.status;
  let status: string;
  try {
    status = (await gh.get<{ status?: string }>(`repos/${gh.repo}/actions/runs/${run}`)).status ?? "unknown";
  } catch (e) {
    status = notFound(e) ? "completed" : "unknown";
  }
  if (status !== "unknown") seen.set(run, { status, at: Date.now() });
  return status;
}

const STATUS_FRESH_MS = 20_000;
const runStatuses = new WeakMap<GitHub, Map<number, { status: string; at: number }>>();

interface LiveRecord {
  readonly run: string;
  readonly work_item: string;
  readonly started_at: string;
  readonly attempt?: number;
  readonly actions_run?: number;
  readonly finishing_at?: string;
  readonly phases?: PhaseEntry[];
}

/** How long a run being finished is left to the job finishing it. */
const FINISHING_MS = 10 * 60_000;

/**
 * The pull request an Actions run opened: gh-aw writes the run's id into the
 * body of the one it opens. Only the factory's own branches opened by a bot
 * count, so nobody else's text can claim a run.
 */
export async function pullOfActionsRun(gh: GitHub, actionsRun: number): Promise<number | null> {
  const open = await gh.get<{ number: number; body?: string | null; user?: { type?: string }; head?: { ref?: string; repo?: { full_name?: string } | null } }[]>(
    `repos/${gh.repo}/pulls?state=open&per_page=100`,
  );
  const marker = new RegExp(`<!-- gh-aw-agentic-workflow:[^\\n]*?[ ,]id: ${actionsRun}[ ,]`);
  const found = (Array.isArray(open) ? open : []).find(
    (p) => p.user?.type === "Bot" && p.head?.repo?.full_name === gh.repo && (p.head.ref ?? "").startsWith("factory/") && marker.test(p.body ?? ""),
  );
  return found?.number ?? null;
}

/** What the build of an Actions run came to, as after-gates is told it. */
async function buildResultOf(gh: GitHub, actionsRun: number): Promise<string> {
  const { jobs } = await gh.get<{ jobs?: { name: string; conclusion: string | null }[] }>(`repos/${gh.repo}/actions/runs/${actionsRun}/jobs?per_page=100`);
  const ran = (jobs ?? []).filter((j) => /^(build|build-host|hardener)( \/ |$)/.test(j.name) && j.conclusion !== "skipped");
  if (ran.length === 0) return "";
  const bad = ran.find((j) => j.conclusion === "failure" || j.conclusion === "cancelled")?.conclusion;
  if (bad !== undefined && bad !== null) return bad;
  return BUILD_JOBS.some((j) => agentRan(jobs ?? [], j)) ? "success" : "refused";
}

/**
 * Whether a run's own finishing step ran and failed, as it does on a spent rate
 * limit. Such a run did its work: finishing it late is what records it.
 */
async function finishingFailed(gh: GitHub, actionsRun: number): Promise<boolean> {
  return (await runJobs(gh, actionsRun)).some((j) => j.name === "after-gates" && (j.conclusion === "failure" || j.conclusion === "timed_out"));
}

/** What after-gates would have been told of a run that opened no pull request: how its builder ended. */
async function unopenedBuildResult(gh: GitHub, actionsRun: number): Promise<string> {
  const jobs = await runJobs(gh, actionsRun);
  const ran = jobs.filter((j) => /^(build|build-host)( \/ |$)/.test(j.name) && j.conclusion !== "skipped");
  if (ran.length === 0) return "skipped";
  const bad = ran.find((j) => j.conclusion === "failure" || j.conclusion === "cancelled")?.conclusion;
  if (bad !== undefined && bad !== null) return bad;
  return BUILD_JOBS.some((j) => agentRan(jobs, j)) ? "success" : "refused";
}

export interface FinishedLate {
  readonly run: string;
  readonly work_item: string;
  readonly next: string;
  readonly pr: number | null;
}

/**
 * Finish the runs whose own finishing step never did: after-gates failed on a
 * spent rate limit, and the item read "running" for good, its pull request a
 * draft without its report and no run record written. Everything needed is
 * recorded: the live record names the run, its item and its Actions run, the
 * steps are on the data ref, and the pull request names the run that opened
 * it. A run with no pull request is finished too when its finishing step is
 * what failed; any other (cancelled, lost) is left to the reaper, which queues
 * it again, except where the item already says what became of it.
 *
 * publish renders the pull request's report, as after-gates does first.
 */
export async function finishStalledRuns(opts: {
  readonly gh: GitHub;
  readonly now: () => string;
  readonly maxAttempts: number;
  readonly requestAttempts?: number;
  readonly publish?: (workItem: string, pr: number) => Promise<unknown>;
  readonly log?: (line: string) => void;
}): Promise<readonly FinishedLate[]> {
  const store = new FactoryStore(opts.gh);
  const done: FinishedLate[] = [];
  for (const p of (await store.data.list("live/")).filter((x) => x.endsWith(".json"))) {
    try {
      const live = await store.data.readJson<LiveRecord>(p);
      if (live === null || live.actions_run === undefined) continue;
      if (live.finishing_at !== undefined && Date.parse(opts.now()) - Date.parse(live.finishing_at) < FINISHING_MS) continue;
      // Parked on the gates: factory-gates' decide job, or the sweep, finishes it.
      if ((await store.data.read(handoffPath(live.run))) !== null) continue;
      const item = await store.get<WorkItemDoc>(workItemPath(live.work_item), "work-item");
      // A later run has had the item since: this record is only left over.
      if (item === null || (item.runs ?? []).at(-1) !== live.run) continue;
      if ((await actionsRunStatus(opts.gh, live.actions_run)) !== "completed") continue;
      const running = item.status === "running";
      const pr = running ? item.pr ?? (await pullOfActionsRun(opts.gh, live.actions_run)) : item.pr ?? null;
      // A run stopped on budget is finished here, not left to the reaper, which would queue it again.
      if (running && pr === null && !(await finishingFailed(opts.gh, live.actions_run)) && (await budgetStopOf(store, live.actions_run, BUDGET_ROLES)) === null) continue;
      // The run that opened a pull request built it. One working on a pull
      // request it was given may not have got that far.
      const built =
        pr === null
          ? running ? await unopenedBuildResult(opts.gh, live.actions_run) : ""
          : running && item.pr !== null && item.pr !== undefined ? await buildResultOf(opts.gh, live.actions_run) : "success";
      if (running && pr !== null) {
        await opts.publish?.(item.id, pr).catch((e: unknown) => opts.log?.(`PR #${pr}: its report is not on it yet (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`));
      }
      const r = await finishRun({
        gh: opts.gh,
        workItem: item.id,
        runId: live.run,
        attempt: live.attempt ?? 1,
        maxAttempts: opts.maxAttempts,
        ...(opts.requestAttempts === undefined ? {} : { requestAttempts: opts.requestAttempts }),
        pr,
        buildResult: built,
        now: opts.now,
        waitMs: 0,
        pollMs: 60_000,
      });
      if (!running) await announceTerminalState(opts.gh, item.id);
      done.push({ run: live.run, work_item: item.id, next: r.next, pr });
    } catch (e) {
      // The live record stays, so the next rollup tries again.
      opts.log?.(`${p} could not be finished yet: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }
  return done;
}

/** A live record older than this with no Actions run to ask about is presumed dead. */
const STALE_MS = 6 * 3_600_000;

export interface ReapReport {
  readonly reaped: readonly { readonly run: string; readonly work_item: string; readonly requeued: boolean }[];
}

/**
 * End the live records of runs that are no longer going — cancelled, crashed,
 * or superseded before after-gates could run — and put their items back in
 * the queue. Without this a cancelled run held its item in "running" for
 * ever, and its live record held a concurrency slot.
 */
export async function reapStaleRuns(gh: GitHub, now: string): Promise<ReapReport> {
  const store = new FactoryStore(gh);
  const paths = (await store.data.list("live/")).filter((p) => p.endsWith(".json"));
  const reaped: { run: string; work_item: string; requeued: boolean }[] = [];
  const changes: { path: string; content: string | null }[] = [];
  let ledger = await store.ledger(now);
  for (const p of paths) {
    const live = await store.data.readJson<LiveRecord>(p);
    if (live === null) continue;
    let dead: boolean;
    if (live.actions_run !== undefined) {
      dead = (await actionsRunStatus(gh, live.actions_run)) === "completed";
    } else {
      dead = Date.parse(now) - Date.parse(live.started_at) > STALE_MS;
    }
    if (!dead) continue;
    const item = await store.get<WorkItemDoc>(workItemPath(live.work_item), "work-item");
    // Requeue only if this run was the item's latest and left it running: a
    // later run, or a person, has had it since.
    const requeue = item !== null && item.status === "running" && (item.runs ?? []).at(-1) === live.run;
    // A run with a pull request is not thrown away and built again: it is
    // finished (finishStalledRuns), so its record is kept for that.
    // After a day of failing to, it is queued again like any other.
    if (requeue && live.actions_run !== undefined && Date.parse(now) - Date.parse(live.started_at) < STALE_MS) {
      const opened = item.pr ?? (await pullOfActionsRun(gh, live.actions_run).catch(ifBroken("the pull request of a run that did not finish", "unknown" as const, "The run is kept as if it had opened one.")));
      if (opened !== null && opened !== undefined) continue;
      // Nor is one whose finishing step failed: it is finished late too.
      if (await finishingFailed(gh, live.actions_run).catch(ifBroken("whether the run's finishing step failed", false, "The run is ended as if it had not."))) continue;
    }
    changes.push({ path: p, content: null });
    // A run that is ended here is still a run: what its steps did and spent is
    // recorded, or it vanishes from Runs.
    if (item !== null && (await store.data.read(runPath(live.run))) === null && (await store.data.read(handoffPath(live.run))) === null) {
      const actions = live.actions_run === undefined ? "" : String(live.actions_run);
      const talked = await conversationOf(store, item).catch(ifBroken("what was said in the request", null, "It is left out of the ended run's record."));
      const report: AfterGatesReport = { next: requeue ? "requeued" : "stood_down", reason: "the run ended without finishing", pr: item.pr ?? null, attempt: live.attempt ?? 1 };
      changes.push({
        path: runPath(live.run),
        content: json(
          runRecord({
            runId: live.run, workItem: item.id, pipeline: item.pipeline,
            startedAt: live.started_at, endedAt: now, attempt: live.attempt ?? 1,
            report, itemStatus: item.status, checks: [], commit: null,
            phases: phasesAtFinish(live.phases, report.next, now, now),
            steps: stepsForRecord(await stepsForRun(store, [live.run, actions])),
            activity: [...(talked?.activity ?? []), ...(await activityFor(store, [actions]))].sort(),
            ...(talked === null ? {} : { conversation: talked.conversation }),
          }),
        ),
      });
    }
    if (requeue) {
      changes.push({ path: workItemPath(item.id), content: json(withWaiting({ ...item, status: "queued" }, waitingFor({ next: "requeued", reason: "the run ended without finishing", pr: item.pr ?? null, attempt: live.attempt ?? 1 }, now, 0))) });
      ledger = withStatus(ledger, item, "queued", item.pr ?? null, now);
    }
    reaped.push({ run: live.run, work_item: live.work_item, requeued: requeue });
  }
  if (changes.length > 0) {
    if (reaped.some((r) => r.requeued)) changes.push({ path: LEDGER, content: json(ledger) });
    await store.put(changes, `reap ${reaped.length} run(s) that ended without finishing`);
  }
  return { reaped };
}

/** The same reaper, under the name the lifecycle calls it. */
export const reapDeadRuns = reapStaleRuns;

/**
 * Work items whose run is still going: its live record names an Actions run
 * that has not completed. Such an item may read "queued" (a reply put it back
 * while its run was still working), and dispatching it again only queues a
 * run that the item's concurrency group cancels while pending. Each
 * cancellation woke the rollup, which dispatched it again, every 80 seconds,
 * for as long as the real run lasted.
 */
/** The work item a factory-run's name carries (`run-name` in factory-run.yml). */
export function workItemOfRunTitle(title: string): string | null {
  return /\b(wi_[0-9A-Za-z]+)\b/.exec(title)?.[1] ?? null;
}

/**
 * An Actions run that has ended its work on an item although it is still going
 * (tearing down): `released/<actions run>.json`. Without it, a person's answer
 * that arrived during teardown found the item "live", was not dispatched, and
 * sat until a scheduled sweep (85 minutes on one request).
 */
export const releasedPath = (actionsRun: number): string => `released/${actionsRun}.json`;

/** The data ref changes that end a run's live record and release its Actions run. */
export function endLive(
  runId: string,
  workItem: string,
  actionsRun: number | undefined,
  at: string,
): { path: string; content: string | null }[] {
  return [
    { path: livePath(runId), content: null },
    ...(actionsRun === undefined ? [] : [{ path: releasedPath(actionsRun), content: json({ run: runId, work_item: workItem, at }) }]),
  ];
}

/** Release markers old enough that their Actions run cannot still be going. */
export async function oldReleases(store: FactoryStore, now: string): Promise<{ path: string; content: null }[]> {
  const out: { path: string; content: null }[] = [];
  for (const p of await store.data.list("released/")) {
    const doc = await store.data.readJson<{ at?: string }>(p).catch(ifBroken("a release marker", null, "The marker is removed as if it were old."));
    if (doc?.at === undefined || Date.parse(now) - Date.parse(doc.at) > STALE_MS) out.push({ path: p, content: null });
  }
  return out;
}

export async function itemsWithLiveRuns(
  gh: GitHub,
  now: string,
  opts: { readonly selfRun?: number } = {},
): Promise<ReadonlySet<string>> {
  const store = new FactoryStore(gh);
  const paths = (await store.data.list("live/").catch(ifBroken("the list of live runs", [] as string[], "No run is counted as live."))).filter((p) => p.endsWith(".json"));
  const active = new Set<string>();
  for (const p of paths) {
    const live = await store.data
      .readJson<{ work_item?: string; started_at?: string; actions_run?: number }>(p)
      .catch(ifBroken("a live run's record", null, "That run is skipped."));
    if (live?.work_item === undefined) continue;
    if (live.actions_run !== undefined && live.actions_run === opts.selfRun) continue;
    if (live.actions_run !== undefined) {
      if ((await actionsRunStatus(gh, live.actions_run)) !== "completed") active.add(live.work_item);
    } else if (live.started_at !== undefined && Date.parse(now) - Date.parse(live.started_at) <= STALE_MS) {
      active.add(live.work_item);
    }
  }
  // A dispatched run has no live record until its plan job starts it, and
  // a run waiting on its concurrency group none at all. Each rollup saw the
  // item still "queued", dispatched it again, and the new run cancelled the
  // pending one: a run every minute or two for as long as the real one
  // lasted. The run's name carries its work item, so these count too.
  // A run that has released its item (or the caller's own run, whose end is
  // what this call is part of) no longer holds it: a new run for the item
  // waits in the item's concurrency group and starts the moment it exits.
  const released = new Set((await store.data.list("released/").catch(ifBroken("the list of released runs", [] as string[], "None is treated as released."))).map((p) => Number(/(\d+)\.json$/.exec(p)?.[1])));
  for (const status of ["queued", "in_progress", "waiting", "pending", "requested"]) {
    const runs = await gh
      .get<{ workflow_runs?: { id?: number; display_title?: string; name?: string }[] }>(
        `repos/${gh.repo}/actions/workflows/factory-run.yml/runs?status=${status}&per_page=100`,
      )
      // No such workflow is no runs. A refused request is not: read as "no
      // runs", it started a second run of an item that already had one.
      .catch((e: unknown) => {
        if (notFound(e)) return { workflow_runs: [] };
        throw e;
      });
    for (const r of runs.workflow_runs ?? []) {
      if (r.id !== undefined && (r.id === opts.selfRun || (status === "in_progress" && released.has(r.id)))) continue;
      const wi = workItemOfRunTitle(r.display_title ?? "");
      if (wi !== null) active.add(wi);
    }
  }
  return active;
}

/* -------------------------------------------------------------- run record */

/** The roles a run record names (schema/_common.json). */
const RECORD_ROLES = new Set(["triage", "spec", "builder", "verifier", "briefer", "garden", "hardener", "scorer", "picture", "guardrail-finder", "reproduce", "brainstorm", "talk", "setup", "other"]);
/** Budget job names that differ from their role's name. */
const JOB_ROLE: Readonly<Record<string, string>> = { build: "builder", "agent-verification": "verifier", "runtime-audit": "verifier", score: "scorer", writer: "setup", research: "setup" };

/**
 * The role a budget step's job name stands for. Host variants, light variants
 * and numbered retries (`build-host`, `agent-verification-host`,
 * `briefer-retry-2`) are the role they retry. A name this does not know is
 * recorded as "other", so no step and no dollar is ever left out of a run.
 */
export function stepRole(name: string): string {
  const base = name.replace(/-(retry-)?\d+$/, "").replace(/-(host|light)$/, "");
  const role = JOB_ROLE[base] ?? base;
  return RECORD_ROLES.has(role) ? role : "other";
}

/**
 * Step reports folded onto roles, one line per role and attempt.
 *
 * Two reports for one role in one attempt are added together; tokens are added
 * only when both counted them, and a model is kept only when one was recorded,
 * so nothing is made up.
 *
 * steps: what `steps/` recorded, in any role name the settle command used.
 */
export function stepsForRecord(steps: readonly StepReportDoc[]): StepReportDoc[] {
  const by = new Map<string, StepReportDoc>();
  for (const step of steps) {
    const role = stepRole(step.role);
    const key = `${role}:${step.attempt ?? 0}`;
    const prev = by.get(key);
    if (prev === undefined) {
      by.set(key, { ...step, role });
      continue;
    }
    const model = prev.model ?? step.model;
    const { tokens: _prevTokens, ...rest } = prev;
    by.set(key, {
      ...rest,
      ...(model === undefined ? {} : { model }),
      duration_sec: prev.duration_sec + step.duration_sec,
      cost_usd: Math.round((prev.cost_usd + step.cost_usd) * 10000) / 10000,
      ...(prev.tokens !== undefined && step.tokens !== undefined
        ? { tokens: { in: prev.tokens.in + step.tokens.in, out: prev.tokens.out + step.tokens.out } }
        : {}),
    });
  }
  const rank = (role: string): number => {
    const i = STEP_ORDER.indexOf(role);
    return i < 0 ? STEP_ORDER.length : i;
  };
  return [...by.values()].sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0) || rank(a.role) - rank(b.role));
}

/** The order roles work in, which is the order a run lists its steps. */
const STEP_ORDER: readonly string[] = ["setup", "garden", "talk", "brainstorm", "triage", "reproduce", "spec", "builder", "hardener", "verifier", "briefer", "scorer", "picture", "guardrail-finder"];

/** What the conversation about a request did and spent, as its own run records hold it. */
export interface Conversation {
  readonly runs: readonly string[];
  readonly cost_usd: number;
  readonly duration_sec: number;
}

/** How long before its work item a conversation's job may have started: it does not wait for intake. */
const TALK_LEAD_MS = 30 * 60_000;

/**
 * The conversation that led to a request's build. Each conversation job writes
 * its own run record, which the request's build record did not mention, so a
 * finished request showed nothing of what was said or what saying it cost. The
 * spend stays in those records, so no total counts it twice; the build's record
 * names them, repeats their sum and links their activity.
 *
 * @param store - the factory's data store
 * @param item - the work item, and when it was opened
 */
export async function conversationOf(
  store: FactoryStore,
  item: { readonly id: string; readonly [k: string]: unknown },
): Promise<{ readonly conversation: Conversation; readonly activity: readonly string[] } | null> {
  const created = item["created_at"];
  const opened = typeof created === "string" ? Date.parse(created) : Number.NaN;
  const since = Number.isNaN(opened) ? 0 : opened - TALK_LEAD_MS;
  const paths = (await store.data.list("runs/").catch(ifBroken("the list of talk records", [] as readonly string[], "The conversation's cost is left out."))).filter((p) => {
    const at = ulidTime(p.slice("runs/".length).replace(/\.json$/, ""));
    return p.endsWith(".json") && at !== null && at >= since;
  });
  await store.data.preload(paths);
  type Talk = { id: string; work_item: string; cost_usd?: number; duration_sec?: number; activity?: string[]; steps?: { role?: string }[] };
  const mine: Talk[] = [];
  for (const p of paths) {
    const run = await store.data.readJson<Talk>(p).catch(ifBroken("a talk record", null, "It is skipped."));
    if (run?.work_item === item.id && run.steps?.length === 1 && run.steps[0]!.role === "talk") mine.push(run);
  }
  if (mine.length === 0) return null;
  mine.sort((a, b) => a.id.localeCompare(b.id));
  return {
    conversation: {
      runs: mine.map((r) => r.id),
      cost_usd: Math.round(mine.reduce((n, r) => n + (r.cost_usd ?? 0), 0) * 10_000) / 10_000,
      duration_sec: mine.reduce((n, r) => n + (r.duration_sec ?? 0), 0),
    },
    activity: mine.flatMap((r) => r.activity ?? []),
  };
}

/** The activity every step of these Actions runs left, as paths on the data ref. */
export async function activityFor(store: FactoryStore, actionsRuns: readonly (string | number)[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of new Set(actionsRuns.map(String).filter((x) => /^\d+$/.test(x)))) {
    out.push(...(await store.data.list(`activity/${id}/`).catch(ifBroken("the list of activity files", [] as readonly string[], "The activity is left out."))).filter((n) => n.endsWith(".json")));
  }
  return out.sort();
}

/**
 * What a run cost, in dollars.
 *
 * steps: the recorded steps.
 * floor: a cost already accumulated on the live file, used when it is higher.
 */
export function measuredCost(steps: readonly { readonly cost_usd: number }[], floor = 0): number {
  const sum = steps.reduce((a, s) => a + (Number.isFinite(s.cost_usd) ? s.cost_usd : 0), 0);
  return Math.round(Math.max(sum, floor) * 10000) / 10000;
}

/**
 * One role's step as it is written into a run record.
 *
 * role: which role ran.
 * model: the model it ran on. Absent when the factory never recorded it, never a stand-in word.
 * exit: how the step ended.
 * duration_sec: seconds the step took.
 * tokens: tokens used. Absent when nobody counted them, never a zero pair.
 * cost_usd: dollars the step was charged.
 * transcript: where its transcript is kept, if it is.
 */
export interface StepReportDoc {
  readonly role: string;
  /** The Actions run attempt the step was charged under, when known. */
  readonly attempt?: number;
  readonly model?: string;
  readonly exit: "ok" | "error" | "timeout" | "refused";
  readonly duration_sec: number;
  readonly tokens?: { readonly in: number; readonly out: number; readonly cached?: number };
  readonly cost_usd: number;
  readonly transcript: string | null;
}

const OUTCOME: Record<string, string> = {
  clear: "draft_pr",
  verify: "draft_pr",
  timed_out: "draft_pr",
  wait_sandbox: "draft_pr",
  reverify: "draft_pr",
  retry: "failed",
  escalate: "escalated",
  nothing_to_change: "no_action",
  no_pr: "failed",
};
const STATUS_OUTCOME: Record<string, string> = {
  duplicate: "duplicate",
  rejected: "rejected",
  needs_info: "asked",
  escalated: "escalated",
};

/**
 * The smallest run record the schema accepts, written when a pull request opens.
 *
 * The dashboard lists runs from these files. Waiting until the run finished
 * left an open pull request with nothing to list. The finishing record
 * overwrites this one; it is not written when a record is already there.
 *
 * @param input.runId - the run
 * @param input.workItem - the work item
 * @param input.pipeline - the work item's pipeline
 * @param input.pr - the pull request number
 * @param input.startedAt - when the run started
 * @param input.endedAt - when the pull request opened
 * @param input.steps - the steps settled so far, already mapped onto record roles
 */
export function openedRunRecord(input: {
  readonly runId: string;
  readonly workItem: string;
  readonly pipeline: string;
  readonly pr: number;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly steps: readonly StepReportDoc[];
  /** The phases so far (`phase.ts`); the open one stays open. */
  readonly phases?: readonly PhaseEntry[];
}): Record<string, unknown> {
  const started = Date.parse(input.startedAt);
  const ended = Date.parse(input.endedAt);
  const duration = Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, Math.round((ended - started) / 1000)) : 0;
  const steps = input.steps.map((s) => ({
    role: s.role,
    model: s.model,
    ...(s.attempt === undefined ? {} : { attempt: s.attempt }),
    duration_sec: s.duration_sec,
    tokens: s.tokens,
    cost_usd: s.cost_usd,
    transcript: s.transcript,
    exit: s.exit,
  }));
  return {
    schema: "run/1",
    id: input.runId,
    work_item: input.workItem,
    pipeline: input.pipeline,
    actor: { kind: "agent", harness: "claude-code" },
    started_at: input.startedAt,
    ended_at: input.endedAt,
    duration_sec: duration,
    outcome: "draft_pr",
    pr: input.pr,
    steps,
    gates: [],
    cost_usd: measuredCost(steps),
    escalated: false,
    ...(input.phases === undefined || input.phases.length === 0 ? {} : { phases: [...input.phases] }),
  };
}

/**
 * The opened-run record, or null when a run file is already on the data ref.
 *
 * A second call must not replace a finished record with this minimal one.
 *
 * @param store - the data ref
 * @param item - the work item the run belongs to
 * @param runId - the run
 * @param pr - the pull request number
 * @param now - when the pull request opened
 */
async function ensureOpenedRun(
  store: FactoryStore,
  item: WorkItemDoc,
  runId: string,
  pr: number,
  now: string,
): Promise<{ path: string; content: string } | null> {
  const path = runPath(runId);
  if ((await store.data.read(path)) !== null) return null;
  const live = await store.data
    .readJson<{ started_at?: string; actions_run?: number; cost_usd_so_far?: number; phases?: PhaseEntry[] }>(livePath(runId))
    .catch(ifBroken("the run's live record", null, "Its start time is taken as now."));
  const startedAt = live?.started_at ?? now;
  const ids = [runId, live?.actions_run === undefined ? "" : String(live.actions_run)];
  const raw = await stepsForRun(store, ids);
  const steps = stepsForRecord(raw);
  const cost = measuredCost(steps, live?.cost_usd_so_far ?? 0);
  // The step list carries the cost. A live total that is higher (a step whose
  // role the schema cannot name) is kept by adding nothing extra to the list
  // and lifting the record's own figure after it is built.
  const record = openedRunRecord({ runId, workItem: item.id, pipeline: item.pipeline, pr, startedAt, endedAt: now, steps, ...(live?.phases === undefined ? {} : { phases: live.phases }) });
  if (cost > (record["cost_usd"] as number)) record["cost_usd"] = cost;
  return { path, content: json(record) };
}

/**
 * The live step to show once later step files exist.
 *
 * The live file is written at the first step. A later file moves it forward
 * along this pipeline's order and never backward.
 *
 * @param pipeline - the work item's pipeline
 * @param current - the step the live file shows now
 * @param seen - role names parsed from step files that have been written
 */
export function furthestLiveStep(pipeline: string, current: string, seen: readonly string[]): string {
  const order = rolesInOrder(pipeline);
  const rank = (s: string): number => {
    const i = order.indexOf(s);
    return i < 0 ? -1 : i;
  };
  let best = current;
  let bestRank = rank(current);
  for (const s of seen) {
    const r = rank(s);
    if (r > bestRank) {
      best = s;
      bestRank = r;
    }
  }
  return best;
}

/**
 * Role names from step files already written for a run.
 *
 * Budget settle writes `steps/<run>/<role>-<attempt>.json`. A role report is
 * `runs/<run>/steps/<role>.json`. Either is enough to move the live step.
 *
 * @param paths - paths returned by listing those two directories
 */
export function rolesFromStepPaths(paths: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const base = p.split("/").pop() ?? "";
    const m = /^([a-z]+)(?:-\d+)?\.json$/i.exec(base);
    if (m?.[1] !== undefined) out.push(m[1].toLowerCase());
  }
  return out;
}

/**
 * Move a run's live step forward when a later step file is already written.
 *
 * The dashboard reads `live.step` and does not look at step files itself.
 * An invalid or missing live file is left alone.
 *
 * @param gh - the repository client
 * @param runId - the run whose live file to advance
 */
export async function advanceLiveFromSteps(gh: GitHub, runId: string): Promise<string | null> {
  const store = new FactoryStore(gh);
  let live: { pipeline: string; step: string; [k: string]: unknown } | null;
  try {
    live = await store.get(livePath(runId), "live");
  } catch {
    return null;
  }
  if (live === null || typeof live.step !== "string" || typeof live.pipeline !== "string") return null;
  const budget = await store.data.list(`steps/${runId}/`).catch(ifBroken("the steps the run recorded", [] as readonly string[], "The live step is not moved forward."));
  const reports = await store.data.list(`runs/${runId}/steps/`).catch(ifBroken("the step reports of the run", [] as readonly string[], "The live step is not moved forward."));
  const next = furthestLiveStep(live.pipeline, live.step, rolesFromStepPaths([...budget, ...reports]));
  if (next === live.step) return live.step;
  await store.put([{ path: livePath(runId), content: json({ ...live, step: next }) }], `run ${runId}: live step ${next}`);
  return next;
}

/**
 * Advance every live file for a work item's runs.
 *
 * `bsf run status` calls this so a step that has already written its file is
 * what the dashboard shows, even between budget settles.
 *
 * @param gh - the repository client
 * @param workItem - the work item
 */
export async function advanceLiveForItem(gh: GitHub, workItem: string): Promise<void> {
  const store = new FactoryStore(gh);
  const item = await store.get<WorkItemDoc>(workItemPath(workItem), "work-item");
  if (item === null) return;
  for (const runId of item.runs ?? []) {
    await advanceLiveFromSteps(gh, runId).catch(() => undefined);
  }
}

/**
 * Set the active live step on the latest in-progress run of a work item.
 *
 * Used at stage transitions (`triaged`, `brainstormed`, `reproduced`) so the
 * dashboard shows the stage the run is entering right now rather than the one
 * it started on.
 *
 * @param gh - repository client
 * @param workItem - work item id (`wi_...`)
 * @param step - schema-valid live step name
 */
export async function setLiveStepForItem(gh: GitHub, workItem: string, step: string): Promise<void> {
  const store = new FactoryStore(gh);
  const item = await store.get<WorkItemDoc>(workItemPath(workItem), "work-item");
  const latestRun = item?.runs?.at(-1);
  if (latestRun === undefined) return;
  const live = await store.get<{ step: string; [k: string]: unknown }>(livePath(latestRun), "live").catch(ifBroken("the run's live record", null, "The live step is not updated."));
  if (live === null || live.step === step) return;
  // A step starting is the run working again, after whatever hand-off came before.
  const at = new Date().toISOString();
  await store.put(
    [{ path: livePath(latestRun), content: json({ ...(withPhase({ ...live, step }, "working", at) ?? { ...live, step }), updated_at: at }) }],
    `run ${latestRun}: live step ${step}`,
  );
}

/**
 * Say where the running step's live progress is published: the check run the
 * reporter writes to. One write per step, so the dashboard finds the feed
 * without the reporter touching the data ref on every tick.
 */
export async function recordLiveProgress(
  gh: GitHub,
  workItem: string,
  progress: { readonly check_id: number; readonly sha: string; readonly role: string },
  now: () => string = () => new Date().toISOString(),
): Promise<void> {
  const store = new FactoryStore(gh);
  const item = await store.get<WorkItemDoc>(workItemPath(workItem), "work-item");
  const latestRun = item?.runs?.at(-1);
  if (latestRun === undefined) return;
  const live = await store.get<Record<string, unknown>>(livePath(latestRun), "live").catch(ifBroken("the run's live record", null, "The live progress is not updated."));
  if (live === null) return;
  await store.put(
    [{ path: livePath(latestRun), content: json({ ...(withPhase({ ...live, progress, detail: null }, "working", now()) ?? { ...live, progress, detail: null }), updated_at: now() }) }],
    `run ${latestRun}: live progress for ${progress.role}`,
  );
}

/**
 * Name the phase inside the running step (the sandbox's install, build, start
 * and seed; a gate's check), at each change. A handful of writes per step.
 */
export async function setLivePhaseForItem(gh: GitHub, workItem: string, phase: string | null, now: () => string = () => new Date().toISOString()): Promise<void> {
  const store = new FactoryStore(gh);
  const item = await store.get<WorkItemDoc>(workItemPath(workItem), "work-item");
  const latestRun = item?.runs?.at(-1);
  if (latestRun === undefined) return;
  const live = await store.get<Record<string, unknown>>(livePath(latestRun), "live").catch(ifBroken("the run's live record", null, "The live phase is not updated."));
  if (live === null || live["detail"] === phase) return;
  await store.put([{ path: livePath(latestRun), content: json({ ...live, detail: phase, updated_at: now() }) }], `run ${latestRun}: phase ${phase ?? "none"}`);
}

/**
 * Update the live record matching a numeric GitHub Actions run id after a role's
 * budget hold settles, recording `cost_usd_so_far` and advancing to the next stage.
 *
 * @param gh - repository client
 * @param actionsRunId - GitHub Actions `run_id` string from the budget key
 * @param completedRole - role name that just finished settling
 * @param chargedUsd - USD charged for the completed step
 */
export async function advanceLiveForActionsRun(
  gh: GitHub,
  actionsRunId: string,
  completedRole: string,
  chargedUsd: number,
): Promise<void> {
  const numeric = Number(actionsRunId);
  if (!Number.isFinite(numeric) || numeric <= 0) return;
  const store = new FactoryStore(gh);
  const paths = (await store.data.list("live/").catch(ifBroken("the list of live runs", [] as readonly string[], "No live run is moved on."))).filter((p) => p.endsWith(".json"));
  for (const p of paths) {
    const live = await store
      .data.readJson<{ run: string; pipeline: string; step: string; actions_run?: number; cost_usd_so_far?: number; [k: string]: unknown }>(p)
      .catch(ifBroken("a live run's record", null, "That run is not moved on."));
    if (live === null || live.actions_run !== numeric) continue;
    const nextStep: Record<string, string> = {
      spec: "builder",
      build: "gate",
      "build-host": "gate",
      builder: "gate",
      hardener: "spec",
    };
    const mapped = nextStep[completedRole];
    const step = mapped !== undefined ? furthestLiveStep(live.pipeline, live.step, [mapped]) : live.step;
    const cost_usd_so_far = Math.round(((live.cost_usd_so_far ?? 0) + Math.max(0, chargedUsd)) * 10_000) / 10_000;
    // The role is settled: this is the hand-over to whatever starts next.
    const at = new Date().toISOString();
    const handed = { ...live, step, cost_usd_so_far, updated_at: at };
    await store.put(
      [{ path: livePath(live.run), content: json(withPhase(handed, "handing_over", at) ?? handed) }],
      `run ${live.run}: settled ${completedRole}`,
    );
    return;
  }
}

/**
 * The record of one factory-run: what each role cost and did, how the gates
 * judged it, and how it ended. Everything that measures the factory — the
 * review, the dashboard's cost and quality — reads these, and
 * before this nothing wrote them, so all of it measured an empty set.
 */
export function runRecord(input: {
  readonly runId: string;
  readonly workItem: string;
  readonly pipeline: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly attempt: number;
  readonly report: AfterGatesReport;
  readonly itemStatus: string;
  readonly steps: readonly StepReportDoc[];
  readonly checks: readonly GateCheck[];
  readonly commit: string | null;
  /** Paths of the activity each step left. */
  readonly activity?: readonly string[];
  /** The conversation that led to this build; its spend is in its own records. */
  readonly conversation?: Conversation;
  /** What the verifier concluded about the commit, when its gate failed. */
  readonly verifier?: VerifierOutcome;
  /** The phases the run went through (`phase.ts`). */
  readonly phases?: readonly PhaseEntry[];
}): Record<string, unknown> {
  const outcome =
    input.report.next === "stood_down"
      ? (STATUS_OUTCOME[input.itemStatus] ?? "no_action")
      : (OUTCOME[input.report.next] ?? "failed");
  const gate = (names: readonly string[]): "pass" | "fail" | "skipped" => {
    const cs = input.checks.filter((c) => names.includes(c.name));
    if (cs.length === 0) return "skipped";
    return cs.some((c) => c.conclusion === "failure" || c.conclusion === "timed_out") ? "fail" : "pass";
  };
  const steps = input.steps.map((s) => ({
    role: s.role,
    ...(s.model === undefined ? {} : { model: s.model }),
    attempt: s.attempt ?? input.attempt,
    duration_sec: s.duration_sec,
    ...(s.tokens === undefined ? {} : { tokens: s.tokens }),
    cost_usd: s.cost_usd,
    transcript: s.transcript,
    exit: s.exit,
  }));
  // The agent gate has no check of its own: only the aggregate says whether it
  // was planned and how it came out, and it is the aggregate's word, too, when
  // a planned job failed before reporting a check.
  const summary = input.checks.find((c) => c.name === GATES_CHECK)?.summary;
  const planned = plannedGates(summary);
  const entry = (name: "static" | "verification" | "agent", result: "pass" | "fail" | "skipped") => ({
    gate: name,
    attempt: input.attempt,
    result,
    ...(input.commit === null ? {} : { commit: input.commit }),
  });
  // The code checks are one entry in the record: static rules and formal
  // proofs are both the code being held to its guardrails.
  const saidOf = (gates: readonly string[]): { readonly passed: boolean; readonly ran: boolean } | undefined => {
    const parts = gates.map((g) => planned.get(g)).filter((g) => g !== undefined);
    return parts.length === 0 ? undefined : { passed: parts.every((g) => g.passed), ran: parts.some((g) => g.ran) };
  };
  const judged = (name: "static" | "verification", checks: readonly string[]) => {
    const said = saidOf(name === "static" ? ["static", "formal"] : ["verification"]);
    if (said?.passed === false) return entry(name, said.ran ? "fail" : gate(checks));
    const own = gate(checks);
    return entry(name, own === "skipped" && said?.passed === true ? "pass" : own);
  };
  const agentEntry = () => {
    const said = planned.get("agent");
    if (said === undefined) return [];
    if (said.passed) return [entry("agent", "pass")];
    return [{ ...entry("agent", said.ran ? "fail" : "skipped"), failures: [agentFailure(summary, input.verifier)] }];
  };
  const gates =
    input.checks.length === 0
      ? []
      : [
          judged("static", CODE_CHECKS),
          judged("verification", input.checks.map((c) => c.name).filter((n) => n.startsWith("factory/gate-") && !CODE_CHECKS.includes(n))),
          ...agentEntry(),
        ];
  const cost = measuredCost(steps);
  return {
    schema: "run/1",
    id: input.runId,
    work_item: input.workItem,
    pipeline: input.pipeline,
    actor: { kind: "agent", harness: "claude-code" },
    started_at: input.startedAt,
    ended_at: input.endedAt,
    duration_sec: Math.max(0, Math.round((Date.parse(input.endedAt) - Date.parse(input.startedAt)) / 1000)),
    outcome,
    ...(input.report.reason.startsWith(BUDGET_REASON) ? { summary: `S${input.report.reason.slice(1)}.`.slice(0, 600) } : {}),
    pr: input.report.pr,
    steps,
    gates,
    cost_usd: cost,
    escalated: outcome === "escalated",
    ...(input.phases === undefined || input.phases.length === 0 ? {} : { phases: [...input.phases] }),
    ...(input.activity === undefined || input.activity.length === 0 ? {} : { activity: [...input.activity] }),
    ...(input.conversation === undefined ? {} : { conversation: { ...input.conversation, runs: [...input.conversation.runs] } }),
  };
}

/**
 * The gates `factory/gates` says were planned, from its summary's lines
 * (`summarizeGates`). `ran` is false for one that was skipped or never ran.
 */
export function plannedGates(summary: string | null | undefined): ReadonlyMap<string, { readonly passed: boolean; readonly ran: boolean }> {
  const out = new Map<string, { passed: boolean; ran: boolean }>();
  for (const line of (summary ?? "").split("\n")) {
    const m = /^(static|formal|verification|agent): planned, (success|failure|cancelled|skipped|did not run)\b/.exec(line.trim());
    if (m !== null) out.set(m[1]!, { passed: m[2] === "success", ran: m[2] !== "skipped" && m[2] !== "did not run" });
  }
  return out;
}

/**
 * Which planned gate failed, and the reason line the gates wrote for it, so a retry or a
 * hand-off names the real cause (the agent's "no", say) rather than the nearest gate.
 */
export function failedGateWhy(summary: string | null | undefined): { failedGate?: string; failureSummary?: string } {
  const failed = [...plannedGates(summary)].find(([, g]) => g.ran && !g.passed)?.[0];
  if (failed === undefined) return {};
  const lines = (summary ?? "").split("\n").map((l) => l.trim());
  const why = lines.find((l) => l.startsWith(`${failed}: `) && !/: (not )?planned,/.test(l));
  return { failedGate: failed, ...(why === undefined ? {} : { failureSummary: why.slice(failed.length + 2) }) };
}

/**
 * Whether the gates on this commit judged an earlier attempt, not this one: the builder ran
 * and pushed nothing, so the PR still points at the commit the last failure record names.
 */
export async function judgedBeforeThisAttempt(store: FactoryStore, workItem: string, head: string, attempt: number, buildResult: string): Promise<boolean> {
  if (attempt <= 1 || buildResult !== "success") return false;
  const before = await store.data.readJson<{ head_sha?: string; attempt?: number }>(gateFailuresPath(workItem)).catch(() => null);
  return before !== null && before.head_sha === head && typeof before.attempt === "number" && before.attempt < attempt;
}

/** Why the agent gate did not pass: what the aggregate wrote, or else what the verifier's report says. */
function agentFailure(summary: string | null | undefined, verifier: VerifierOutcome | undefined): { rule: string; message: string } {
  const outcome = verifier ?? { verdict: null, findings: [], stored: null };
  const wrote = (summary ?? "").split("\n").map((l) => l.trim()).find((l) => l.startsWith("agent: ") && !/^agent: (not )?planned,/.test(l));
  const said = wrote ?? (outcome.verdict === "pass" ? "agent: the verifier's job did not succeed" : agentGate("success", outcome).note ?? "agent: failed");
  return { rule: outcome.verdict ?? "no_verdict", message: said.slice("agent: ".length) };
}

/* -------------------------------------------------------------- PR closed */

export interface PrClosedReport {
  readonly workItem: string | null;
  readonly status: "merged" | "rejected" | "no_item";
  readonly runsUpdated: readonly string[];
}

/**
 * Why a PR ended, in plain words: merged, closed by a person (with their last
 * comment), or closed by the factory.
 */
export async function closedNote(gh: GitHub, pr: number, merged: boolean): Promise<string> {
  if (merged) return "merged";
  const issue = await gh.get<{ closed_by?: { login?: string; type?: string } | null }>(`repos/${gh.repo}/issues/${pr}`);
  const by = issue.closed_by ?? null;
  if (by === null || by.type === "Bot") return "closed by the factory";
  const comments = await gh.get<{ user?: { login?: string; type?: string }; body?: string }[]>(`repos/${gh.repo}/issues/${pr}/comments?per_page=100`).catch(ifBroken("the comments on the closed pull request", [], "The note leaves out what the person wrote."));
  const theirs = [...comments].reverse().find((c) => c.user?.login === by.login && typeof c.body === "string" && c.body.trim() !== "");
  return `closed by ${by.login ?? "a person"}${theirs === undefined ? "" : `, who wrote: ${theirs.body!.trim().slice(0, 400)}`}`;
}

/**
 * A factory PR closed: its work item is done. Merged makes it `merged`, with
 * the time, which is what the metrics count and what lets anything waiting on
 * the change (a sandbox report, a gardening item on the same files) go ahead.
 * Closed without merging makes it `rejected`. The item's runs that ended at
 * the PR take the same outcome. Nothing else marks an item finished, so an
 * item left `in_review` after its PR closed would block those forever.
 */
export async function prClosed(opts: {
  readonly gh: GitHub;
  readonly pr: number;
  readonly merged: boolean;
  readonly now: string;
}): Promise<PrClosedReport> {
  const store = new FactoryStore(opts.gh);
  const ledger = await store.ledger(opts.now);
  const id =
    ledger.open.find((o) => o.pr === opts.pr)?.work_item ??
    ledger.merge_queue.find((q) => q.pr === opts.pr)?.work_item ??
    null;
  if (id === null) return { workItem: null, status: "no_item", runsUpdated: [] };
  const item = await store.get<WorkItemDoc & { merged_at?: string; closed_at?: string }>(workItemPath(id), "work-item");
  if (item === null) return { workItem: id, status: "no_item", runsUpdated: [] };
  // A PR the item has moved on from (rebuilt as a new PR after a conflict)
  // closing says nothing about the item.
  if (typeof item.pr === "number" && item.pr !== opts.pr) return { workItem: id, status: "no_item", runsUpdated: [] };

  const status = opts.merged ? "merged" : "rejected";
  const nextItem = {
    ...item,
    status,
    pr: opts.pr,
    ...(opts.merged ? { merged_at: opts.now } : { closed_at: opts.now }),
  };
  const changes: { path: string; content: string }[] = [{ path: workItemPath(id), content: json(nextItem) }];

  const runsUpdated: string[] = [];
  for (const runId of item.runs ?? []) {
    const run = await store.get<{ outcome?: string; pr?: number | null; work_item?: string }>(runPath(runId), "run");
    if (run === null || run.outcome !== "draft_pr") continue;
    // `runs` once also listed the runs a finding came from (see review.ts), so a
    // run another item started is never this PR's to close.
    if (typeof run.work_item === "string" && run.work_item !== id) continue;
    const measured = opts.merged && (run as { human_interactions?: unknown }).human_interactions === undefined
      ? await (await import("./interactions.js")).fetchInteractions({ gh: opts.gh, pr: opts.pr, appLogins: [] })
      : null;
    changes.push({ path: runPath(runId), content: json({ ...run, outcome: opts.merged ? "merged" : "rejected", ...(measured === null ? {} : { human_interactions: measured }) }) });
    runsUpdated.push(runId);
  }

  const entry = ledger.open.find((o) => o.work_item === id);
  const nextLedger: Ledger = {
    ...ledger,
    updated_at: opts.now,
    open: ledger.open.filter((o) => o.work_item !== id),
    recent: [
      ...ledger.recent.filter((r) => r.work_item !== id),
      {
        work_item: id,
        status,
        ...(opts.merged ? { merged_at: opts.now } : {}),
        ...(entry?.fingerprint === undefined ? {} : { fingerprint: entry.fingerprint }),
        pr: opts.pr,
      },
    ],
    merge_queue: ledger.merge_queue.filter((q) => q.pr !== opts.pr),
  };
  changes.push({ path: LEDGER, content: json(nextLedger) });
  // The request remembers how this PR ended, so the next attempt knows (fix 7).
  const ended = await closedNote(opts.gh, opts.pr, opts.merged).catch(() => (opts.merged ? "merged" : "closed, and the reason could not be read"));
  const kept = await readHistory(store, item);
  changes.push({
    path: historyPath(requestKey(item)),
    content: json(withEntries(kept, [{ at: opts.now, work_item: id, kind: "pr_closed", pr: opts.pr, note: ended }])),
  });
  await store.put(changes, `PR #${opts.pr} ${opts.merged ? "merged" : "closed"}: ${id} ${status}`);
  return { workItem: id, status, runsUpdated };
}

/* ------------------------------------------------------------------- drop */

export interface DropReport {
  readonly dropped: readonly string[];
  readonly skipped: readonly { readonly work_item: string; readonly why: string }[];
  readonly cancelledRuns: readonly number[];
  readonly closedPrs: readonly number[];
}

const DROPPABLE = new Set(["queued", "running", "in_review", "escalated", "needs_info", "waiting_trust", "in_conversation"]);

/**
 * An owner drops work items: each becomes `rejected`, its live Actions run is
 * cancelled and its PR closed with the reason. This is how a person takes
 * back work the factory should not do, whether or not it has a PR yet.
 */
export async function dropItems(opts: {
  readonly gh: GitHub;
  readonly ids: readonly string[];
  readonly why: string;
  readonly now: string;
  /** How the PR comment names who dropped it. Defaults to an owner; the stale sweep says the factory did. */
  readonly by?: string;
  /** The Actions run doing the dropping, which must not cancel itself. */
  readonly keepRun?: number;
}): Promise<DropReport> {
  const store = new FactoryStore(opts.gh);
  const ledger = await store.ledger(opts.now);
  const changes: { path: string; content: string | null }[] = [];
  const dropped: string[] = [];
  const skipped: { work_item: string; why: string }[] = [];
  const cancelledRuns: number[] = [];
  const closedPrs: number[] = [];

  for (const id of opts.ids) {
    const item = await store.get<WorkItemDoc>(workItemPath(id), "work-item");
    if (item === null) {
      skipped.push({ work_item: id, why: "not on the data ref" });
      continue;
    }
    if (!DROPPABLE.has(item.status)) {
      skipped.push({ work_item: id, why: `already ${item.status}` });
      continue;
    }
    changes.push({ path: workItemPath(id), content: json({ ...item, status: "rejected", closed_at: opts.now }) });
    const runId = (item.runs ?? []).at(-1);
    if (runId !== undefined) {
      const live = await store.get<{ actions_run?: number }>(livePath(runId), "live");
      if (live !== null) {
        if (live.actions_run !== undefined && live.actions_run !== opts.keepRun) {
          await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/runs/${live.actions_run}/cancel`, {}).then(
            () => cancelledRuns.push(live.actions_run as number),
            () => undefined,
          );
        }
        changes.push({ path: livePath(runId), content: null });
      }
    }
    if (typeof item.pr === "number") {
      if (await closePullWithReason(opts.gh, item.pr, `Closed because ${opts.by ?? "an owner dropped it"}: ${opts.why}`)) closedPrs.push(item.pr);
    }
    dropped.push(id);
  }

  if (dropped.length > 0) {
    const gone = new Set(dropped);
    const nextLedger: Ledger = {
      ...ledger,
      updated_at: opts.now,
      open: ledger.open.filter((o) => !gone.has(o.work_item)),
      recent: [
        ...ledger.recent.filter((r) => !gone.has(r.work_item)),
        ...ledger.open
          .filter((o) => gone.has(o.work_item))
          .map((o) => ({ work_item: o.work_item, status: "rejected", ...(o.pr == null ? {} : { pr: o.pr }) })),
      ],
      merge_queue: ledger.merge_queue.filter((q) => q.work_item === undefined || !gone.has(q.work_item)),
    };
    changes.push({ path: LEDGER, content: json(nextLedger) });
    await store.put(changes, `drop ${dropped.length} item(s): ${opts.why.slice(0, 60)}`);
  }
  return { dropped, skipped, cancelledRuns, closedPrs };
}

/** What a person does about a stop: nothing to answer for a factory fault, and no "push to the PR" without one. */
function whatNext(reason: string, pr: number | null): string {
  if (factoryFault(reason)) return `${NOT_YOURS} Once it is sorted, comment \`/retry\` here to hand it back.`;
  return `Fix what it needs${pr === null ? "" : ", or push to the PR yourself"}, then comment \`/retry\` here to hand it back.`;
}

/**
 * An escalation, in the same layout as a PR: why it stopped first, then the
 * proof the roles captured, the failing checks as the things to focus on, and
 * what to do next.
 */
async function escalationBody(gh: GitHub, workItem: string, reason: string, failures: unknown, pr: number | null): Promise<string> {
  const { renderReport, readStoredReport } = await import("./pr-report.js");
  type Stored = import("./pr-report.js").StoredReport;
  const store = new FactoryStore(gh);
  const reports: Stored[] = [];
  for (const role of ["builder", "verifier"]) {
    const r = await readStoredReport(store, workItem, role);
    if (r !== null) reports.push(r);
  }
  const doc = failures as { items?: { check: string; title: string | null; summary: string | null }[]; verifier?: VerifierSection; history?: FailureHistoryEntry[] } | null;
  const items = doc?.items ?? [];
  // What the verifier saw comes first: it is the account of what is wrong
  // with the change, and the checks are only how the gate worded it.
  const seen = (doc?.verifier?.findings ?? []).map((f) => ({
    title: `${f.check}${f.route === undefined ? "" : ` on ${f.route}`}`,
    detail: `Expected ${f.expected}. Saw ${f.observed}`.slice(0, 990),
  }));
  const earlier = (doc?.history ?? []).map((h) => ({
    title: `Attempt ${h.attempt} failed on`,
    detail: [...h.findings.map((f) => `${f.check}: ${f.observed}`), ...h.items.map((i) => `${i.check}: ${i.title ?? "failed"}`)].join("; ").slice(0, 990) || "a gate",
  }));
  const failing: Stored = {
    role: "gates", attempt: 0, media_commit: null, media_prefix: "", inline: {}, problems: [], stored_at: "",
    report: {
      schema: "pr-report/2",
      // "Failing checks" over a run whose build never ran, with no check
      // failing, told a person to look for something that was not there.
      summary: [seen.length + items.length > 0 ? "Failing checks" : `What stopped it: ${reason}`.slice(0, 200)],
      blocks: [],
      focus: [
        ...seen,
        ...items.map((i) => ({ title: `${i.check}: ${i.title ?? "failed"}`, detail: (i.summary ?? "").split("\n").find((l) => l.trim() !== "")?.slice(0, 900) ?? "See the check." })),
        ...earlier,
      ].slice(0, 6),
    },
  };
  const rendered = renderReport({
    repo: gh.repo,
    kind: "escalation",
    reports: [...reports, failing],
    lead: [`The factory stopped on this and needs a person: ${reason}.`, whatNext(reason, pr)],
    footer: `Work item ${workItem}`,
  });
  return rendered.body;
}


/**
 * The files a hardening PR changed that its correction did not name. Empty
 * when the correction names no files (nothing to hold it to) or every changed
 * file is named or is a test.
 */
export async function strayHardeningFiles(gh: GitHub, pr: number, item: { readonly body?: string } | object): Promise<string[]> {
  const allowed = scopeOf(filesNamedIn((item as { body?: string }).body ?? ""));
  if (allowed === null) return [];
  const changed = (await gh.pullFiles(pr).catch(ifBroken("the files the pull request changes", [], "No stray file is reported."))).map((f) => f.filename);
  const isTest = (f: string) => /(^|\/)(tests?|__tests__|spec)\//.test(f) || /\.(test|spec)\.[a-z]+$/.test(f);
  return changed.filter((f) => !isTest(f) && !scopesOverlap(scopeOf([f]), allowed));
}

/* ------------------------------------------------------ a step that failed */

export interface JobSummary {
  readonly id?: number;
  readonly name: string;
  readonly conclusion: string | null;
  readonly runner_id?: number | null;
  readonly runner_name?: string | null;
  readonly check_run_url?: string | null;
  readonly steps?: readonly { readonly name: string; readonly conclusion: string | null }[];
}

export const stepErrorPath = (runId: string, step: string): string => `step-errors/${runId}-${step}.json`;

/**
 * Record why a post-agent validator (such as `write-triage`) rejected a finished
 * role's output file, so `failStep` tells the requester what was wrong with the
 * file instead of saying the request could not be read.
 *
 * @param gh - repository client
 * @param runId - GitHub Actions run id
 * @param step - role name (`triage`, `spec`, etc.)
 * @param detail - plain-English validation failure summary
 * @param now - current ISO timestamp
 */
export async function recordStepRejection(
  gh: GitHub,
  runId: string,
  step: string,
  detail: string,
  now: string,
  kind: StepErrorKind = "rejected",
): Promise<void> {
  if (runId.trim() === "") return;
  const store = new FactoryStore(gh);
  await store.put(
    [{ path: stepErrorPath(runId, step), content: `${JSON.stringify({ step, detail, kind, at: now }, null, 2)}\n` }],
    `step-error: ${runId} ${step}`,
  );
}

/**
 * Why a step stopped, as recorded on the data ref.
 *
 * rejected: the agent finished and a validator refused what it wrote.
 * incomplete: the agent said itself that it could not do the job (gh-aw's
 *   `report_incomplete` or `report_missing_tool`), for example because a
 *   command its prompt names is not in its container.
 * budget: the proxy stopped the agent at the step's cap, part-way.
 */
export type StepErrorKind = "rejected" | "incomplete" | "nothing" | "budget";

/** The roles of a factory run whose budget stop ends the run. */
const BUDGET_ROLES = ["brainstorm", "triage", "reproduce", "spec", "hardener", "builder"] as const;

/** Record that the proxy stopped a role at its cap, with what it spent. */
export async function recordBudgetStop(gh: GitHub, runId: string, step: string, stop: BudgetStop, now: string): Promise<void> {
  if (runId.trim() === "") return;
  await new FactoryStore(gh).put(
    [{ path: stepErrorPath(runId, step), content: `${JSON.stringify({ step, detail: budgetReason(step, stop), kind: "budget", ...stop, at: now }, null, 2)}\n` }],
    `step-error: ${runId} ${step} stopped on budget`,
  );
}

/** A re-run of a role that finishes forgets the stop an earlier attempt recorded under the same run. */
export async function forgetBudgetStop(gh: GitHub, runId: string, step: string): Promise<void> {
  const store = new FactoryStore(gh);
  if ((await budgetStopOf(store, runId, [step])) === null) return;
  await store.put([{ path: stepErrorPath(runId, step), content: null }], `step-error: ${runId} ${step} ran again within its budget`);
}

/** The first of a run's roles that stopped on budget. The reproduce step records as triage. */
export async function budgetStopOf(
  store: FactoryStore,
  runId: string | number,
  steps: readonly string[],
): Promise<{ readonly role: string; readonly stop: BudgetStop } | null> {
  if (String(runId).trim() === "") return null;
  for (const step of new Set(steps.map((s) => (s === "reproduce" ? "triage" : s)))) {
    const r = await store.data.readJson<{ kind?: StepErrorKind } & Partial<BudgetStop>>(stepErrorPath(String(runId), step)).catch(ifBroken("a step's stop record", null, "No budget stop is found for it."));
    if (r?.kind === "budget") return { role: step, stop: { spent_usd: r.spent_usd ?? null, cap_usd: r.cap_usd ?? null } };
  }
  return null;
}

/**
 * Whether what stopped a step is the factory's own environment (GitHub, a
 * token, the network, credentials, the runner) rather than something the
 * person asking has to answer. Such a stop says so, so nobody goes looking in
 * their request for a fault that is not there.
 */
export function factoryFault(detail: string): boolean {
  return FACTORY_FAULTS.some((p) => p.test(detail));
}

// The words alone are not enough: a request about tokens or Docker is not a
// broken factory. Each pattern is the shape of an environment failure.
const FACTORY_FAULTS: readonly RegExp[] = [
  /github request failed|factory's problem|resource not accessible by integration|bad credentials|permission denied/i,
  /\b(missing|invalid|expired|unset|no) (api |github |access |installation )?(token|credentials?|api key)\b/i,
  /\b(token|credentials?|api key) (is |are |was |were )?(missing|invalid|expired|unset|not set)\b/i,
  /\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|could not resolve host|network (is )?(unreachable|error)/i,
  /\b(HTTP|status)( code)? ?(401|403|429|500|502|503|504)\b|rate limit (was )?(exceeded|hit|reached)|rate.limited/i,
  /command not found|not installed (in|on) (this|the) (runner|container|sandbox)|\b[A-Z_]{4,} (is|are) unset\b|it was missing /,
];

const NOT_YOURS = "This is a factory problem, not something you need to answer.";

/** A headline ending in what the run's steps were charged, as metered. */
export function withSpend(headline: string, steps: readonly { readonly cost_usd: number }[]): string {
  const spent = steps.reduce((n, s) => n + s.cost_usd, 0);
  return spent > 0 ? `${headline.replace(/\.$/, "")}. This run spent $${spent.toFixed(2)}.` : headline;
}

/** The status comment's headline once a round has ended. */
export function roundHeadline(report: AfterGatesReport): string {
  const pr = report.pr === null ? "The pull request" : `PR #${report.pr}`;
  switch (report.next) {
    case "nothing_to_change":
      return "Nothing needed changing, so there is no pull request";
    case "clear":
      return `${pr} is ready for review`;
    case "retry":
      return `Trying again, attempt ${report.attempt}: ${report.reason}`;
    case "requeued":
      return `Trying again in 5 minutes: ${report.reason}`;
    case "escalate":
      if (report.reason.startsWith(BUDGET_REASON)) {
        return `S${report.reason.slice(1)}. Not retried${report.pr === null ? "" : `; PR #${report.pr} is unfinished`}. ${BUDGET_REMEDY}`;
      }
      return `Stopped: ${report.reason}${factoryFault(report.reason) ? `. ${NOT_YOURS}` : ""}`;
    case "reverify":
      return `Running the verifier again on ${pr}`;
    case "wait_sandbox":
      return `Waiting for the sandbox to be repaired before ${pr} is verified again`;
    default:
      return `${pr} is waiting on its checks`;
  }
}

/**
 * What an agent said when it ended with nothing to submit: its `noop` message,
 * or null when it submitted a change or said it could not finish.
 *
 * @param jsonl - the agent's safe outputs, one JSON object per line
 */
export function nothingFrom(jsonl: string): string | null {
  const said: string[] = [];
  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = typeof o["type"] === "string" ? o["type"].replace(/-/g, "_") : "";
    if (type === "noop") {
      const message = typeof o["message"] === "string" ? o["message"].trim() : "";
      if (message !== "") said.push(message);
    } else if (/^(create_pull_request|push_to_pull_request_branch|report_incomplete|report_missing_tool|missing_tool)$/.test(type)) {
      return null;
    }
  }
  return said.length === 0 ? null : [...new Set(said)].join("; ").slice(0, 900);
}

/** The builder's word that there was nothing to change, kept from the run it said it in. */
export async function saidNothing(store: FactoryStore, runId: string): Promise<string | null> {
  if (runId.trim() === "") return null;
  const r = await store.data.readJson<{ detail?: string; kind?: StepErrorKind }>(stepErrorPath(runId, "builder")).catch(ifBroken("the builder's stop record", null, "It is taken that the builder did not say there was nothing to change."));
  return r?.kind === "nothing" && typeof r.detail === "string" && r.detail.trim() !== "" ? r.detail.trim() : null;
}

/**
 * The first of a run's roles whose agent said it could not finish, with what it said.
 *
 * @param store - the factory's data store
 * @param runId - the Actions run the roles ran in
 * @param steps - role names, in the order they run
 */
export async function saidIncomplete(
  store: FactoryStore,
  runId: string,
  steps: readonly string[],
): Promise<{ readonly step: string; readonly detail: string } | null> {
  if (runId.trim() === "") return null;
  for (const step of steps) {
    const r = await store.data.readJson<{ detail?: string; kind?: StepErrorKind }>(stepErrorPath(runId, step)).catch(ifBroken("a step's stop record", null, "It is taken that the step did not say it could not finish."));
    if (r?.kind === "incomplete" && typeof r.detail === "string" && r.detail.trim() !== "") return { step, detail: r.detail.trim() };
  }
  return null;
}

/**
 * What an agent said about not finishing, from its safe outputs.
 *
 * The brainstorm agent reported "the bsf CLI is not installed in this runner
 * and WORK_ITEM is unset", and the factory dropped that: it saw a finished
 * agent, skipped the build, and told the person "the run ended before the
 * build twice" under a heading of "Failing checks". The agent's own words are
 * the most precise account there is, so they are kept.
 *
 * @param jsonl - the agent's safe outputs, one JSON object per line
 * @returns one sentence, or null when it reported nothing of the kind
 */
export function incompleteFrom(jsonl: string): string | null {
  const said: string[] = [];
  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = typeof o["type"] === "string" ? o["type"] : "";
    const reason = typeof o["reason"] === "string" ? o["reason"].trim() : "";
    if (type === "report_incomplete" && reason !== "") said.push(reason);
    else if (type === "report_missing_tool" || type === "missing_tool") {
      const tool = typeof o["tool"] === "string" && o["tool"] !== "" ? o["tool"] : "a tool";
      said.push(`it was missing ${tool}${reason === "" ? "" : `: ${reason}`}`);
    }
  }
  return said.length === 0 ? null : [...new Set(said)].join("; ").slice(0, 900);
}

/**
 * Did the role's agent actually finish? gh-aw wraps every role in jobs named
 * `<caller> / <job>`. When triage decides to proceed it has nothing to emit,
 * gh-aw's `conclusion` job reports it "could not complete", and the whole
 * called workflow fails although the agent, its detection and its safe
 * outputs all succeeded. That is a recovery, not a failure; any other failed
 * job is a real one.
 */
export function agentFinishedCleanly(jobs: readonly JobSummary[], step: string): boolean {
  const mine = jobs.filter((j) => j.name.toLowerCase().startsWith(`${step} / `) || j.name.toLowerCase().startsWith(`${step}/`));
  const part = (j: JobSummary) => j.name.split("/").pop()!.trim().toLowerCase();
  const agent = mine.find((j) => part(j) === "agent");
  if (agent?.conclusion !== "success") return false;
  return mine.every((j) => part(j) === "conclusion" || j.conclusion === "success" || j.conclusion === "skipped");
}

/**
 * Whether the agent of a called role ran to a good end. The caller job's own
 * result does not say: gh-aw can refuse to start the agent (a budget or daily
 * guardrail) and still end the called workflow as a success.
 *
 * @param jobs - the workflow run's jobs
 * @param caller - the id of the job that called the role
 */
export function agentRan(jobs: readonly JobSummary[], caller: string): boolean {
  return jobs.some((j) => j.name.toLowerCase() === `${caller} / agent` && j.conclusion === "success");
}

/** The jobs of an Actions run. Thrown on failure: unread is not "it ran". */
async function runJobs(gh: GitHub, runId: string | number): Promise<readonly JobSummary[]> {
  return (await gh.get<{ jobs?: JobSummary[] }>(`repos/${gh.repo}/actions/runs/${runId}/jobs?per_page=100`)).jobs ?? [];
}

/**
 * Require that a role's agent ran before the run goes past it. When it did
 * not, says so on the data ref, so the step that ends the run gives that as
 * the reason.
 *
 * @param opts.gh - repository client
 * @param opts.runId - the Actions run the role was called in
 * @param opts.step - the id of the job that called the role
 * @param opts.now - clock
 * @returns whether the agent ran
 */
export async function requireAgent(opts: { readonly gh: GitHub; readonly runId: string; readonly step: string; readonly now: string }): Promise<boolean> {
  // An agent stopped at its cap ran, and its job ended well, with the work half done.
  if ((await budgetStopOf(new FactoryStore(opts.gh), opts.runId, [opts.step])) !== null) return false;
  if (agentRan(await runJobs(opts.gh, opts.runId), opts.step)) return true;
  await recordStepRejection(opts.gh, opts.runId, opts.step, AGENT_NEVER_RAN, opts.now, "incomplete");
  return false;
}

const AGENT_NEVER_RAN = "its agent did not run (refused to start, over budget or skipped), although its job ended as a success";

/** The jobs that build a change, any one of which may be the one that ran. */
const BUILD_JOBS = ["build", "build-host", "hardener"] as const;

/**
 * What the build came to, once its agent is accounted for: a success in which
 * no building agent ran is `refused`.
 *
 * @param opts.gh - repository client
 * @param opts.runId - the Actions run the build was called in
 * @param opts.claimed - the result of the job that called the builder
 * @param opts.now - clock
 */
export async function provenBuildResult(opts: { readonly gh: GitHub; readonly runId: string; readonly claimed: string; readonly now: string }): Promise<string> {
  if (opts.claimed !== "success") return opts.claimed;
  const jobs = await runJobs(opts.gh, opts.runId);
  if (BUILD_JOBS.some((j) => agentRan(jobs, j))) return "success";
  await recordStepRejection(opts.gh, opts.runId, "builder", AGENT_NEVER_RAN, opts.now, "incomplete");
  return "refused";
}

/**
 * Check whether the model step inside `<step> / agent` succeeded while a later
 * validation/recording post-step failed.
 *
 * @param jobs - workflow jobs from GitHub Actions
 * @param step - role name
 * @returns `true` when the agent finished and a post-step rejected its output
 */
function postStepRejectedOutput(jobs: readonly JobSummary[], step: string): boolean {
  const mine = jobs.filter((j) => j.name.toLowerCase().startsWith(`${step} / `) || j.name.toLowerCase().startsWith(`${step}/`));
  const agent = mine.find((j) => j.name.split("/").pop()!.trim().toLowerCase() === "agent");
  const steps = agent?.steps ?? [];
  if (steps.length === 0) return false;
  const recordStep = steps.find((s) => /record the triage outcome|validate|write-triage|write-spec/i.test(s.name));
  return recordStep?.conclusion === "failure";
}

export interface FailStepReport {
  readonly recovered: boolean;
  readonly action: "recovered" | "requeued" | "escalated";
  readonly reason: string;
}

/**
 * `bsf run fail-step ITEM --step triage`: a step ended in failure.
 *
 * If its agent in fact finished, the run carries on. Otherwise the item goes
 * back in the queue through the same counter as a run that ended before the
 * build (fix 3), writes a run record so the failure does not vanish from Runs,
 * and tells the requester accurately whether the agent stopped early or its
 * output file was rejected — never claiming the request itself was unreadable.
 */
export async function failStep(opts: {
  readonly gh: GitHub;
  readonly workItem: string;
  readonly step: string;
  readonly runId: string;
  readonly now: string;
  readonly jobs?: readonly JobSummary[];
  /** One cheap model call that explains a failure. Required: a step with no model is stopped before it gets here. */
  readonly complete: Complete;
}): Promise<FailStepReport> {
  const jobs =
    opts.jobs ??
    (
      await readOrSay(
        "the jobs of this run",
        () => opts.gh.get<{ jobs: JobSummary[] }>(`repos/${opts.gh.repo}/actions/runs/${opts.runId}/jobs?per_page=100`),
        { jobs: [] as JobSummary[] },
        "With no jobs to look at, the step is taken as not finished, so the explanation below is built from the facts we have.",
      )
    ).jobs;
  const store = new FactoryStore(opts.gh);
  const read = (step: string) =>
    store.data.readJson<{ detail?: string; kind?: StepErrorKind }>(stepErrorPath(opts.runId, step)).catch(ifBroken("a step's stop record", null, "It is taken that the step recorded no rejection."));
  // The reproduce step runs the triage role, which records under its own name.
  const recordedRejection =
    opts.runId.trim() === "" ? null : ((await read(opts.step)) ?? (opts.step === "reproduce" ? await read("triage") : null));
  const capped = await budgetStopOf(store, opts.runId, [opts.step]);
  // An agent that said it could not finish did not finish, however cleanly
  // its job ended.
  const saidIncomplete = recordedRejection?.kind === "incomplete" && typeof recordedRejection.detail === "string";
  if (capped === null && !saidIncomplete && agentFinishedCleanly(jobs, opts.step)) {
    return { recovered: true, action: "recovered", reason: `the ${opts.step} agent finished; only gh-aw's closing report failed` };
  }
  const item = await store.get<WorkItemDoc>(workItemPath(opts.workItem), "work-item");
  if (item === null) throw new Error(`${opts.workItem} is not on the data ref`);

  const rejectionDetail =
    typeof recordedRejection?.detail === "string" && recordedRejection.detail.trim() !== ""
      ? recordedRejection.detail.trim()
      : postStepRejectedOutput(jobs, opts.step)
        ? `its output file failed validation`
        : null;

  // A failure nobody has explained yet goes to the one explainer (fix 3). A
  // budget stop, an agent's own words and a validator's finding already say why.
  const evidence: FailureEvidence | null =
    capped === null && !saidIncomplete && rejectionDetail === null
      ? await gatherEvidence({ gh: opts.gh, step: opts.step, jobs, recorded: null })
      : null;
  const explained: Explanation | null = evidence === null ? null : await explainFailure(evidence, opts.complete);
  // Only a person, the account owner or time can clear these. Trying again changes nothing.
  const holds = explained !== null && (explained.who === "you" || explained.who === "account" || explained.who === "wait");

  const requeues = item.requeues ?? 0;
  // Another try under the same cap stops the same way, so a person decides.
  const escalate = !holds && (capped !== null || requeues >= 2);
  const status: Status = escalate ? "escalated" : "queued";
  const reason = explained !== null
    ? explained.cause
    : capped !== null
    ? budgetReason(opts.step, capped.stop)
    : saidIncomplete
    ? `the ${opts.step} agent could not finish: ${recordedRejection?.detail ?? ""}`
    : rejectionDetail !== null
      ? `${opts.step} finished, but its output file was rejected (${rejectionDetail})`
      : `${opts.step} failed before its agent finished`;
  const updatedItem: WorkItemDoc = {
    ...item,
    status,
    requeues: escalate || holds ? requeues : requeues + 1,
    last_error: reason.slice(0, 500),
    ...(holds && explained !== null
      ? {
          blocked: {
            kind: kindOfWho(explained.who),
            who: explained.who,
            reason: explained.cause.replace(/[.\s]+$/, ""),
            action: explained.action.replace(/[.\s]+$/, ""),
            since: opts.now,
            ref: null,
          },
        }
      : {}),
  };
  const ledger = await store.ledger(opts.now);

  // Clean up the live record and write a failed run record when this item had an
  // active run, so the failure stays visible on Home and Runs instead of vanishing.
  const latestRunId = item.runs?.at(-1);
  const live =
    latestRunId === undefined
      ? null
      : await store.data.readJson<{ started_at?: string; actions_run?: number; phases?: PhaseEntry[] }>(livePath(latestRunId)).catch(ifBroken("the run's live record", null, "Its start time and phases are left out of the run's record."));
  const recordedSteps = opts.runId.trim() === "" ? [] : await stepsFromRef(store, opts.runId);
  const failReport: AfterGatesReport = escalate
    ? { next: "escalate", reason, pr: item.pr ?? null, attempt: 1 }
    : { next: "requeued", reason, pr: item.pr ?? null, attempt: 1 };

  const changes: { path: string; content: string | null }[] = [
    { path: workItemPath(item.id), content: json(updatedItem) },
    { path: LEDGER, content: json(withStatus(ledger, updatedItem, status, item.pr ?? null, opts.now)) },
    ...(latestRunId === undefined
      ? []
      : [
          ...endLive(latestRunId, item.id, live?.actions_run, opts.now),
          {
            path: runPath(latestRunId),
            content: json(
              runRecord({
                runId: latestRunId,
                workItem: item.id,
                pipeline: item.pipeline,
                startedAt: live?.started_at ?? opts.now,
                endedAt: opts.now,
                attempt: 1,
                report: failReport,
                itemStatus: status,
                steps: recordedSteps,
                checks: [],
                commit: null,
                phases: phasesAtFinish(live?.phases, failReport.next, opts.now, opts.now),
                activity: await activityFor(store, [live?.actions_run ?? ""]),
              }),
            ),
          },
        ]),
  ];

  await store.put(changes, `${item.id}: ${opts.step} failed, ${holds ? `held (${explained?.who})` : escalate ? "escalated" : "queued again"}`);
  // A refusal to start jobs stops every request in the repo, not only this one (fix 3, part E).
  if (holds && explained !== null && evidence !== null && coversRepo(evidence, explained)) {
    await setRepoBlock(opts.gh, { reason: explained.cause.replace(/[.\s]+$/, ""), action: explained.action.replace(/[.\s]+$/, ""), who: explained.who, run: opts.runId, ref: null }, opts.now).catch(() => undefined);
  }

  const issue = issueNumber(item.source?.ref);
  if (issue !== null) {
    const ours = factoryFault(reason) ? ` ${NOT_YOURS}` : "";
    const commentBody = holds && explained !== null
      ? `${explained.cause.replace(/[.\s]+$/, "")}. ${explained.who === "wait" ? "Nothing to do: the factory waits and tries again by itself." : `To continue: ${explained.action.replace(/[.\s]+$/, "")}.`}`
      : capped !== null
      ? budgetComment(reason, item.pr ?? null)
      : saidIncomplete
      ? escalate
        ? `The ${opts.step} agent could not finish, twice, and says why: ${recordedRejection?.detail ?? ""}.${ours} It has stopped and needs a person. Comment /retry once that is sorted.`
        : `The ${opts.step} agent could not finish, and says why: ${recordedRejection?.detail ?? ""}.${ours} Trying again in 5 minutes.`
      : rejectionDetail !== null
        ? escalate
          ? `The ${opts.step} step finished reading this request, but its output file was rejected twice (${rejectionDetail}), so it has stopped and needs a person. Comment /retry once that is sorted.`
          : `The ${opts.step} step finished reading this request, but its output file was rejected (${rejectionDetail}). Trying again in 5 minutes.`
        : escalate
          ? `The ${opts.step} step stopped before its agent finished twice, so it has stopped and needs a person. Comment /retry once that is sorted.`
          : `The ${opts.step} step stopped before its agent finished. Trying again in 5 minutes.`;
    await opts.gh
      .send("POST", `repos/${opts.gh.repo}/issues/${issue}/comments`, { body: commentBody })
      .catch(() => undefined);
    if (!escalate && !holds) await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${issue}/labels`, { labels: ["factory:queued"] }).catch(() => undefined);
    const headline = holds
      ? `Waiting: ${reason.replace(/[.\s]+$/, "")}`
      : capped !== null
      ? roundHeadline(failReport)
      : escalate ? `Stopped: ${reason}${ours === "" ? "" : `.${ours}`}` : `Trying again in 5 minutes: ${reason}`;
    await setStatus(opts.gh, issue, item.id, headline, new Date(opts.now));
  }
  return {
    recovered: false,
    action: escalate ? "escalated" : "requeued",
    reason,
  };
}


/**
 * The steps settled for a run.
 *
 * Budget settle files them under the GitHub Actions run id (`steps/<actions run>/`),
 * which the live file stores as `actions_run`. A factory run id is also checked,
 * for a record written there directly.
 *
 * store: the data ref.
 * ids: the factory run id and the Actions run id, empty strings skipped.
 */
export async function stepsForRun(store: FactoryStore, ids: readonly string[]): Promise<StepReportDoc[]> {
  const out: StepReportDoc[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (id === "") continue;
    for (const step of await stepsFromRef(store, id)) {
      const key = `${id}:${step.role}:${step.attempt ?? 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(step);
    }
  }
  return out;
}

/** The steps `bsf budget settle` recorded for a run, from `steps/<run>/`. */
export async function stepsFromRef(store: FactoryStore, runId: string): Promise<StepReportDoc[]> {
  const names = await store.data.list(`steps/${runId}/`).catch(ifBroken("the list of steps the run recorded", [] as readonly string[], "The run's record has none of them."));
  const out: StepReportDoc[] = [];
  for (const n of names.filter((x) => x.endsWith(".json"))) {
    const d = await store.data.readJson<StepRecord>(n).catch(ifBroken("a step's record", null, "It is left out of the run's record."));
    if (d === null) continue;
    // A step the settle command could not name or count is left without a
    // model or tokens. Writing "unknown" and zeros here made the dashboard
    // show invented values next to a real cost.
    out.push({
      role: stepRole(d.role),
      ...(typeof d.attempt === "number" && d.attempt > 0 ? { attempt: d.attempt } : {}),
      ...(d.model === undefined || d.model.trim() === "" ? {} : { model: d.model }),
      exit: "ok",
      duration_sec: d.duration_sec,
      ...(d.tokens === undefined ? {} : { tokens: d.tokens }),
      cost_usd: d.cost_usd,
      transcript: null,
    });
  }
  return out;
}

/** What `bsf budget settle` writes for each step it charges. */
export interface StepRecord {
  readonly role: string;
  readonly run_id: string;
  readonly attempt: number;
  readonly at: string;
  readonly model?: string;
  readonly cost_usd: number;
  readonly duration_sec: number;
  readonly tokens?: { readonly in: number; readonly out: number; readonly cached?: number };
  /** Minutes GitHub billed for the job, when it could be read (fix 6). */
  readonly billed_minutes?: number;
}

/** Split a budget key `<run>-<attempt>-<role>`. */
export function parseBudgetKey(key: string): { run: string; attempt: number; role: string } | null {
  const m = /^(\d+)-(\d+)-(.+)$/.exec(key);
  return m === null ? null : { run: m[1]!, attempt: Number(m[2]), role: m[3]! };
}
