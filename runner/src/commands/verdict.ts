import { decide, unexplainedEvidence, type Decision, type Problem } from "@bsf/shared";
import { recordedNotHolding } from "../lib/evidence-manifest.js";
import { factoryBroke } from "../lib/factory-fault.js";
import { GUARDRAILS_PATH, activeOf, everyRuntimeCheck, guardrailChecks, listFromText, newGuardrailChecks, parseGuardrails, type GuardrailList } from "../lib/guardrails.js";
import type { GitHub } from "../lib/github.js";
import { selectProse } from "./gates-prose.js";
import { FactoryStore, json, workItemPath } from "../lib/store.js";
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
 *
 * No role decides the verdict. Each answers its promises and lists its
 * problems; `decide` (in @bsf/shared) turns those answers and problems into
 * pass, fail or could-not-verify. A verdict word a role writes on its own is ignored.
 */

/**
 * What is known about the verifier's judgment of one commit.
 *
 * verdict: what the verifier concluded, or null when it left no verdict for this commit.
 * findings: what failed, from broken promises and blocking problems (empty unless the change failed).
 * stored: the report the verdict came from, or null when there is none for this commit.
 */
export interface VerifierOutcome {
  readonly verdict: Verdict | null;
  readonly findings: readonly Finding[];
  readonly stored: StoredReport | null;
  /** What only a person can give: promises not checked, blocking problems that need a person. */
  readonly needs?: readonly string[];
}

/**
 * The promises a work item is held to.
 *
 * Its own, when it has them: agreed in the conversation, or written by the
 * spec where there was none. A conflict rebuild makes no new promises: it is
 * held to the ones of the request whose PR it rebuilds, so the old promises
 * must still hold after the rebase.
 *
 * After those come two kinds that every piece of work gets: the standing one
 * about tests, and the guardrail checks. Every active runtime check is owed on
 * every pull request (the verifier says which the change cannot affect), and
 * each one the pull request adds or changes is owed as a "new" check, which
 * must be done. All of them are answered and decided the same way.
 *
 * @param store - the factory's data store
 * @param item - the work item
 */
export async function promisesOf(
  store: FactoryStore,
  item: { readonly id: string; readonly pipeline?: string; readonly pr?: number | null; readonly promises?: readonly string[] },
): Promise<readonly string[]> {
  const own = await ownPromises(store, item);
  if (own.length === 0 && (item.pr == null || item.pipeline === "product_work" || item.pipeline === undefined)) return own;
  return [...own, TESTS_STILL_RUN, ...(await guardrailChecksOf(store, item))];
}

/**
 * The guardrail checks a work item's pull request owes.
 *
 * The list is read from the default branch, so a change cannot drop a check
 * from the list it is held to. Every active runtime check on it is owed: which
 * ones the change can affect is the verifier's call, not a guess from file
 * names. On top of those, each check the pull request adds or changes (its list
 * against its copy at the branch point) is owed as a new check. When there is
 * no pull request yet, there are none. An unreadable list stops verification.
 */
async function guardrailChecksOf(store: FactoryStore, item: { readonly pr?: number | null }): Promise<readonly string[]> {
  if (typeof item.pr !== "number") return [];
  const pr = item.pr;
  const gh = store.gh;
  const branch = await gh.defaultBranch();
  const before = parseGuardrails(await gh.fileAtRef(GUARDRAILS_PATH, branch) ?? "");
  const pull = await gh.pull(pr);
  const after = parseGuardrails(await gh.fileAtRef(GUARDRAILS_PATH, pull.head.sha) ?? "");
  const fresh = await newChecksOn(store, pull, branch, after);
  const owed = everyRuntimeCheck(before, new Set(fresh.map((f) => f.id)));

  let written: readonly string[] = [];
  if ([...activeOf(before), ...activeOf(after)].some((rule) => rule.kind === "prose")) {
    const files = (await gh.pullFiles(pr)).filter((f) => f.status !== "removed").map((f) => f.filename);
    written = [...new Set([before, after].flatMap((list) =>
      selectProse(list, files).flatMap(({ path, rules }) => rules.map((rule) => writtenRulePromise(path, rule))),
    ))];
  }
  return [...owed, ...fresh.map((f) => f.promise), ...written];
}

/** A written rule and the file the verifier must read against it. */
function writtenRulePromise(path: string, rule: { readonly id: string; readonly rule: string }): string {
  return "Written rule: " + path + " must follow " + rule.id + ". " + rule.rule.replace(/\s+/g, " ").trim();
}

/**
 * The checks a pull request adds or changes: its guardrail list against the list where its branch left the default branch.
 * A branch point that cannot be found is replaced by where the pull request was opened from.
 */
async function newChecksOn(store: FactoryStore, pull: Awaited<ReturnType<GitHub["pull"]>>, branch: string, after: GuardrailList): Promise<readonly { readonly id: string; readonly promise: string }[]> {
  const gh = store.gh;
  const head = pull.head.sha;
  const cmp = await gh
    .get<{ merge_base_commit?: { sha?: string } }>(`repos/${gh.repo}/compare/${encodeURIComponent(branch)}...${head}`)
    .catch(() => null);
  const point = cmp?.merge_base_commit?.sha ?? pull.base.sha ?? branch;
  if (activeOf(after).every((g) => g.kind !== "runtime")) return [];
  const before = parseGuardrails(await gh.fileAtRef(GUARDRAILS_PATH, point) ?? "");
  return newGuardrailChecks(before, after);
}

/**
 * Audit mode: the checks the verifier must answer for a set of parts of the
 * product, from the guardrail list alone. There is no work item, no pull
 * request and no diff, so there is no promise about tests; there are only the
 * repository's runtime checks.
 *
 * Gardening uses this to check the product as it stands: it writes the result
 * as the verifier's `promises` and reads the answers back like any other run.
 *
 * @param list - the guardrail list
 * @param surfaces - the names of the parts to check, as the picture names them; leave out for every part any runtime check covers
 */
export function auditPromises(list: GuardrailList, surfaces?: readonly string[]): readonly string[] {
  const all = [...new Set(activeOf(list).flatMap((g) => (g.kind === "runtime" ? g.scope ?? [] : [])))];
  return guardrailChecks(list, surfaces ?? all);
}

/**
 * A promise every piece of work is held to, whatever it was asked to do.
 *
 * Test edits are ordinary code, and so is a change to how tests run: neither
 * is recognised by a rule. The verifier reads the diff and answers this one,
 * and code decides pass or fail from its answer like any other promise.
 */
export const TESTS_STILL_RUN =
  "Everything that tested the code before still tests it: no test was skipped, deleted or switched off to get a green result, and if the way tests run was changed, the new way runs at least everything the old way did";

async function ownPromises(
  store: FactoryStore,
  item: { readonly id: string; readonly pipeline?: string; readonly pr?: number | null; readonly promises?: readonly string[] },
): Promise<readonly string[]> {
  if ((item.promises ?? []).length > 0) return item.promises ?? [];
  if (item.pipeline !== "conflict" || typeof item.pr !== "number") return [];
  const ledger = await store.ledger(new Date().toISOString()).catch(() => null);
  const original = [...(ledger?.open ?? []), ...(ledger?.recent ?? [])].find((o) => o.pr === item.pr && o.work_item !== item.id)?.work_item;
  if (original === undefined) return [];
  const doc = await store.data.readJson<{ promises?: readonly string[] }>(workItemPath(original)).catch(() => null);
  return doc?.promises ?? [];
}

/** A report's problems count for this commit, or when the role did not say which commit it worked on. */
const forCommit = (r: StoredReport | null, commit: string): boolean => r !== null && (r.commit === undefined || r.commit === commit);

/**
 * Every problem a stored report carries: the ones it wrote, and one for each
 * piece of its own evidence recorded as not holding that nothing in the report explains.
 */
export function problemsOf(r: StoredReport): readonly Problem[] {
  const own = r.report.problems ?? [];
  return [...own, ...unexplainedEvidence(recordedNotHolding(r.manifest), r.report.answers ?? [], own)];
}

/**
 * The verdict, findings and needs for a commit, from the reports and the agreed promises.
 *
 * Every report counts the same way: whoever answered a promise or listed a
 * problem, code reads it with one rule (`decide`). No role is trusted more or
 * less than another.
 *
 * @param verifier - the verifier's stored report for this commit: it is the report whose arrival means a verdict can be made
 * @param promises - the work item's promises (empty for an item from before 1.0)
 * @param others - other roles' stored reports: each problem one of them found fails the change like any other
 */
export function judged(verifier: StoredReport, promises: readonly string[], others: readonly StoredReport[]): VerifierOutcome & { readonly decision: Decision } {
  const decision = decide({
    promises,
    answers: [verifier, ...others].flatMap((r) => r.report.answers ?? []),
    problems: [verifier, ...others].flatMap((r) => problemsOf(r).map((problem) => ({ role: r.role, problem }))),
    weak: [verifier, ...others].flatMap((r) => r.weak ?? []),
  });
  // What the builder reads on its next try: every failure, with where it was, what was expected and what was seen.
  const findings: Finding[] = decision.failed.map((f) => ({
    check: f.what,
    ...(f.where === undefined ? {} : { route: f.where }),
    expected: f.expected ?? f.what,
    observed: f.observed ?? f.why,
    ...(f.files === undefined ? {} : { evidence: f.files }),
  }));
  return {
    verdict: decision.verdict,
    findings: decision.verdict === "fail" ? findings : [],
    stored: verifier,
    needs: decision.needs,
    decision,
  };
}

/** A stored record: null when none is stored, and a thrown plain-words error when one is stored and cannot be read. */
export async function readStoredOrBreak<T>(store: FactoryStore, path: string, what: string): Promise<T | null> {
  try {
    return await store.data.readJson<T>(path);
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).split("\n")[0]!.trim().slice(0, 200);
    throw new Error(`the factory broke: ${what} is stored but could not be read (${why}), so no verdict was made from it`);
  }
}

/**
 * Read the verifier's verdict for a work item's commit from the data ref.
 *
 * @param store - the factory's data store
 * @param workItem - the work item whose verifier report to read
 * @param commit - the PR head commit being judged; a report for another commit is ignored
 */
export async function verifierOutcome(store: FactoryStore, workItem: string, commit: string): Promise<VerifierOutcome> {
  // Absent is a real answer (the verifier has not judged yet). A record that is there and cannot be
  // read is the factory's fault: it is said, and it stops the step instead of being judged again.
  const stored = await readStoredOrBreak<StoredReport>(store, reportPath(workItem, "verifier"), "the verifier's report");
  if (stored === null || stored.commit === undefined || stored.commit !== commit) {
    return { verdict: null, findings: [], stored: null };
  }
  const item = await readStoredOrBreak<{ id: string; pipeline?: string; pr?: number | null; promises?: readonly string[] }>(store, workItemPath(workItem), "the work item");
  const others: StoredReport[] = [];
  for (const role of ["builder", "hardener"]) {
    const r = await readStoredOrBreak<StoredReport>(store, reportPath(workItem, role), `the ${role}'s report`);
    if (r !== null && forCommit(r, commit)) others.push(r);
  }
  const { decision: _d, ...outcome } = judged(stored, item === null ? [] : await promisesOf(store, { ...item, id: workItem }), others);
  return outcome;
}

/**
 * `verifierOutcome`, where a stored record that cannot be read comes back as `broke` (the plain
 * sentence to say) rather than as "the verifier never judged". Callers must not re-verify on `broke`.
 */
export async function verifierOutcomeOrFault(store: FactoryStore, workItem: string, commit: string): Promise<{ readonly outcome: VerifierOutcome; readonly broke: string | null }> {
  try {
    return { outcome: await verifierOutcome(store, workItem, commit), broke: null };
  } catch (err) {
    const broke = err instanceof Error ? err.message : String(err);
    factoryBroke(broke.replace(/^the factory broke: /, ""));
    return { outcome: { verdict: null, findings: [], stored: null }, broke };
  }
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
    const runs = [...r.workflow_runs].sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (runs[0] !== undefined && runs[0].status === "completed") {
      // The newest run is not always the one that judged the commit. A later
      // event on the pull request (a label, a review) starts a run that only
      // plans, skips every gate and ends as a success. Seen live: that run was
      // read as "the gates already passed" on a commit whose gates had failed.
      // So the run to act on is the newest one in which a gate actually ran.
      let latest = runs[0];
      let jobs: { name: string; conclusion: string | null }[] = [];
      for (const run of runs.filter((x) => x.status === "completed")) {
        const listed = await opts.gh
          .get<{ jobs?: { name: string; conclusion: string | null }[] }>(`repos/${opts.gh.repo}/actions/runs/${run.id}/jobs?per_page=100`)
          .catch(() => ({ jobs: [] }));
        const ran = (listed.jobs ?? []).filter((j) => j.name !== "plan" && j.conclusion !== "skipped" && j.conclusion !== null);
        if (ran.length > 0) {
          latest = run;
          jobs = listed.jobs ?? [];
          break;
        }
      }
      if (latest.conclusion === "success") return `the gates on ${opts.sha.slice(0, 7)} already passed (run ${latest.id}); nothing to run again`;
      // The failed jobs hold the verifier only when its own job failed. When
      // that job ended well without judging (its agent was refused), only the
      // whole run starts it again; gates that passed are still not repeated.
      const verifierFailed = jobs.some(
        (j) => /^agent-verification(-host)?( \/ |$)/.test(j.name) && j.conclusion !== "success" && j.conclusion !== "skipped",
      );
      await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/runs/${latest.id}/${verifierFailed ? "rerun-failed-jobs" : "rerun"}`, {});
      return `ran ${verifierFailed ? "the failed jobs of " : ""}run ${latest.id} again for ${opts.sha.slice(0, 7)}`;
    }
    if (waited >= opts.waitMs) throw new Error(`no finished factory-gates run for ${opts.sha.slice(0, 7)} within ${Math.round(opts.waitMs / 60_000)} minutes`);
    await sleep(opts.pollMs);
    waited += opts.pollMs;
  }
}

const GATE_RETRIES = "gate-retries/";

/** Record the retry before the gate job exits. Rollup handles it when GitHub marks that run complete. */
export const gateRetry = (pr: number, sha: string) => ({
  path: `${GATE_RETRIES}${pr}-${sha}.json`,
  content: json({ pr, sha }),
});

export async function retryFinishedGates(gh: GitHub, head?: string): Promise<void> {
  const store = new FactoryStore(gh);
  for (const path of await store.data.list(GATE_RETRIES)) {
    const match = /^gate-retries\/(\d+)-([a-f\d]{40})\.json$/.exec(path);
    if (match === null) continue;
    const [, rawPr, sha] = match;
    if (sha === undefined || (head !== undefined && sha !== head)) continue;
    try {
      const pr = await gh.pull(Number(rawPr));
      if (pr.state === "open" && pr.head.sha === sha) {
        const said = await rerunFailedGates({ gh, sha, waitMs: 0, pollMs: 0 });
        process.stdout.write(`${said}\n`);
      }
      await store.put([{ path, content: null }], "gate retry handled");
    } catch (error) {
      process.stdout.write(`Gate retry for PR #${rawPr} is still pending: ${(error as Error).message}\n`);
    }
  }
}

/** The result `gates record` should count for the agent gate, once the verifier's own verdict is known. */
export interface AgentGate {
  readonly result: "success" | "failure" | "cancelled" | "skipped" | "";
  /** One line for the gate's summary saying why, or null when the job result already tells the story. */
  readonly note: string | null;
}

/** The line `factory/gates` carries when the verifier's own verdict passed the commit. */
export const AGENT_PASS_LINE = "agent: the verifier passed this commit";

/**
 * Combine the verifier job's result with the verdict it stated.
 *
 * Only a `pass` verdict for this commit is a pass. How the job ended is never
 * proof on its own: gh-aw can refuse to start the agent (a budget or daily
 * guardrail) and still end the called workflow as a success, with nothing
 * judged. So a job that ended well with no verdict, like one that says
 * `could_not_verify`, is a failed gate, and so is one that says `fail`. A job
 * that failed stays failed whatever an old report says.
 *
 * @param job - the agent-verification job's result
 * @param outcome - what the verifier's report says about this commit
 */
export function agentGate(job: AgentGate["result"], outcome: VerifierOutcome): AgentGate {
  if (job !== "success") return { result: job, note: null };
  if (outcome.verdict === "pass") return { result: "success", note: AGENT_PASS_LINE };
  if (outcome.verdict === "fail") {
    const n = outcome.findings.length;
    return { result: "failure", note: `agent: the verifier judged this commit and rejected it${n === 0 ? "" : ` (${n} finding${n === 1 ? "" : "s"})`}` };
  }
  if (outcome.verdict === "could_not_verify") {
    const needs = outcome.needs ?? [];
    return {
      result: "failure",
      note:
        needs.length === 0
          ? "agent: the verifier could not run its checks, so nothing is known about this commit"
          : `agent: the verifier could not check ${needs.length === 1 ? "one thing" : `${needs.length} things`}, and only a person can give what is missing: ${needs[0]}${needs.length > 1 ? ` (and ${needs.length - 1} more)` : ""}`,
    };
  }
  return {
    result: "failure",
    note: "agent: could not verify: there is no verdict from the verifier for this commit. Its job ended without the agent judging it (refused to start, over budget, skipped or crashed)",
  };
}

/** A `factory/gates` check run, as far as its account of the verifier goes. */
export interface GatesCheckRun {
  readonly id: number;
  readonly name: string;
  readonly output?: { readonly summary?: string | null } | null;
}

/**
 * Whether an earlier `factory/gates` run on a commit already has the
 * verifier's pass, so a later run need not verify it again.
 *
 * The newest run that planned the verifier decides. A run that planned none
 * says nothing either way, and passed static and test checks say nothing at
 * all: without this a second event on a commit skipped every gate and
 * reported green over a verification that had failed or never happened.
 *
 * @param runs - the commit's check runs
 */
export function agentVerifiedOn(runs: readonly GatesCheckRun[]): boolean {
  const newest = runs
    .filter((r) => r.name === "factory/gates" && /^agent: planned/m.test(r.output?.summary ?? ""))
    .sort((a, b) => b.id - a.id)[0];
  const lines = (newest?.output?.summary ?? "").split("\n").map((l) => l.trim());
  return lines.includes("agent: planned, success") && lines.includes(AGENT_PASS_LINE);
}

/**
 * Why a gate failed, in the two kinds the retry logic treats differently.
 *
 * `change_rejected`: a gate looked at the change and said no. It uses up an
 * attempt, because the builder has something to fix.
 * `infrastructure`: the check itself could not run. The change was not
 * judged, so it must not use up an attempt, and a builder cannot fix it.
 */
export type FailureKind = "change_rejected" | "infrastructure" | "needs_person";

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
  if (outcome.verdict === "fail") return "change_rejected";
  // The verifier judged and named what only a person can give: running it again cannot help.
  return (outcome.needs ?? []).length > 0 ? "needs_person" : "infrastructure";
}
