import type { FactoryStore } from "../lib/store.js";
import { reportPath, type Finding, type StoredReport, type Verdict } from "./pr-report.js";

/**
 * The verifier's judgment of a change, read back from the report it stored.
 *
 * Until this existed the verifier had only one way to say "this change is
 * wrong": it ended its job as incomplete. That is also how a verifier that
 * crashed looks, so the factory could not tell a rejection (send it back to
 * the builder, with the reasons) from a broken checker (run the checker
 * again). The verifier now states its verdict in its report, and this module
 * is the one place that reads it.
 *
 * A verdict only counts for the commit it was given on. A report left over
 * from an earlier attempt describes code that no longer exists, so it is
 * never applied to a newer head.
 */

/**
 * What is known about the verifier's judgment of one commit.
 *
 * verdict: what the verifier concluded, or null when it left no verdict for this commit.
 * findings: the failed checks it listed (empty unless it failed the change).
 * stored: the report the verdict came from, or null when there is none for this commit.
 */
export interface VerifierOutcome {
  readonly verdict: Verdict | null;
  readonly findings: readonly Finding[];
  readonly stored: StoredReport | null;
}

/**
 * Read the verifier's verdict for a work item's commit from the data ref.
 *
 * @param store - the factory's data store
 * @param workItem - the work item whose verifier report to read
 * @param commit - the PR head commit being judged; a report for another commit is ignored
 */
export async function verifierOutcome(store: FactoryStore, workItem: string, commit: string): Promise<VerifierOutcome> {
  const stored = await store.data.readJson<StoredReport>(reportPath(workItem, "verifier")).catch(() => null);
  if (stored === null || stored.commit === undefined || stored.commit !== commit) {
    return { verdict: null, findings: [], stored: null };
  }
  return {
    verdict: stored.report.verdict ?? null,
    findings: stored.report.findings ?? [],
    stored,
  };
}

/**
 * Run the failed jobs of a commit's gates again, once their run has finished.
 *
 * The job that decides to do this is part of the run it wants to re-run, and
 * GitHub refuses to re-run a run that is still going, so this waits (up to
 * `waitMs`) for the commit's latest `factory-gates` run to end. A run that
 * passed is left alone: nothing needs running again.
 *
 * @param opts.gh - repository client
 * @param opts.sha - the commit whose gates should run again
 * @param opts.waitMs - how long to wait for the run to finish
 * @param opts.pollMs - how long between looks
 * @param opts.sleep - waits; replaced in tests
 * @returns a sentence saying what was done
 */
export async function rerunFailedGates(opts: {
  readonly gh: Pick<import("../lib/github.js").GitHub, "get" | "send" | "repo">;
  readonly sha: string;
  readonly waitMs: number;
  readonly pollMs: number;
  readonly sleep?: (ms: number) => Promise<void>;
}): Promise<string> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let waited = 0;
  for (;;) {
    const r = await opts.gh.get<{ workflow_runs: { id: number; status: string; conclusion: string | null; created_at: string }[] }>(
      `repos/${opts.gh.repo}/actions/workflows/factory-gates.yml/runs?head_sha=${opts.sha}&per_page=10`,
    );
    const latest = [...r.workflow_runs].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (latest !== undefined && latest.status === "completed") {
      if (latest.conclusion === "success") return `the gates on ${opts.sha.slice(0, 7)} already passed (run ${latest.id}); nothing to run again`;
      await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/runs/${latest.id}/rerun-failed-jobs`, {});
      return `ran the failed jobs of run ${latest.id} again for ${opts.sha.slice(0, 7)}`;
    }
    if (waited >= opts.waitMs) throw new Error(`no finished factory-gates run for ${opts.sha.slice(0, 7)} within ${Math.round(opts.waitMs / 60_000)} minutes`);
    await sleep(opts.pollMs);
    waited += opts.pollMs;
  }
}

/** The result `gates record` should count for the agent gate, once the verifier's own verdict is known. */
export interface AgentGate {
  readonly result: "success" | "failure" | "cancelled" | "skipped" | "";
  /** One line for the gate's summary saying why, or null when the job result already tells the story. */
  readonly note: string | null;
}

/**
 * Combine the verifier job's result with the verdict it stated.
 *
 * A job that ended well but whose report says `fail` is a failed gate: the
 * verifier did its work and rejected the change. A report that says
 * `could_not_verify` is also not a pass. A job that failed stays failed
 * whatever an old report says. No verdict leaves the job's own result alone,
 * which is how a repo still running the older verifier prompt behaves.
 *
 * @param job - the agent-verification job's result
 * @param outcome - what the verifier's report says about this commit
 */
export function agentGate(job: AgentGate["result"], outcome: VerifierOutcome): AgentGate {
  if (job !== "success") return { result: job, note: null };
  if (outcome.verdict === "fail") {
    const n = outcome.findings.length;
    return { result: "failure", note: `agent: the verifier judged this commit and rejected it${n === 0 ? "" : ` (${n} finding${n === 1 ? "" : "s"})`}` };
  }
  if (outcome.verdict === "could_not_verify") {
    return { result: "failure", note: "agent: the verifier could not run its checks, so nothing is known about this commit" };
  }
  return { result: job, note: null };
}

/**
 * Why a gate failed, in the two kinds the retry logic treats differently.
 *
 * `change_rejected`: a gate looked at the change and said no. It uses up an
 * attempt, because the builder has something to fix.
 * `infrastructure`: the check itself could not run. The change was not
 * judged, so it must not use up an attempt, and a builder cannot fix it.
 */
export type FailureKind = "change_rejected" | "infrastructure";

/**
 * Decide which kind of failure a failed gate was.
 *
 * When a static or test gate failed, the change is at fault. When only the
 * agent gate failed, the verifier's own report decides: it either rejected
 * the change, or it left no usable verdict, which means it never got to judge.
 *
 * @param onlyAgentFailed - no static or test gate failed; the agent gate is the one that did
 * @param outcome - what the verifier's report says about this commit
 */
export function failureKind(onlyAgentFailed: boolean, outcome: VerifierOutcome): FailureKind {
  if (!onlyAgentFailed) return "change_rejected";
  return outcome.verdict === "fail" ? "change_rejected" : "infrastructure";
}
