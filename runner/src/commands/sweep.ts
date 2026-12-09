import { FactoryStore, LEDGER, json, livePath, workItemPath, type Ledger } from "../lib/store.js";
import { withRetries, reportStall, errorLine } from "./stall.js";
import type { GitHub } from "../lib/github.js";
import { dropItems, gateChecks, finishRun, handoffPath, HOLD_LABEL, issueNumber, prClosed, withStatus, type Handoff } from "./run-lifecycle.js";
import { GATES_CHECK } from "./gates-run.js";
import { ifBroken } from "../lib/factory-fault.js";

/**
 * The factory's sweep: the things nobody should have to remember to do.
 *
 * Every other command here reacts to an event. A run that dies without
 * reporting, a PR nobody looks at, an issue the factory filed about itself
 * and then fixed: none of those raise an event, so each used to sit there until
 * a person noticed. The sweep looks for them on a timer (it runs at the end of
 * each rollup) and does the one safe thing for each:
 *
 * - gates that never reported: finish the run if the gates did finish, run them
 *   again once if they did not, then tell a person;
 * - work waiting on a person: say so once, a day later; close what has waited
 *   a month (a request waiting for an answer, two weeks);
 * - the factory's own "[aw]" issues: close the ones a later success has
 *   answered, and ask for the one repair that is safe (a recompile for a stale
 *   lock file).
 *
 * Every action leaves a comment saying what was done and why, and nothing
 * here merges anything. A PR carrying the hold label is left alone.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How long a run may wait for the gates to report before the sweep looks into it. */
export const GATE_DEADLINE_MS = 2 * HOUR;
/** How long work waits on a person before the one reminder. */
export const NUDGE_AFTER_MS = DAY;
/** How long a change waiting on a person lives before it is closed as abandoned. */
export const STALE_AFTER_MS = 30 * DAY;
/** How long a request waiting for an answer lives before it is closed. */
export const NEEDS_INFO_CLOSE_MS = 14 * DAY;
/** How often a sweep is worth running; rollup runs far more often than this. */
export const SWEEP_EVERY_MS = 30 * 60_000;
/** Hidden marker on every reminder, so a reminder is never posted twice even if the item's own note is lost. */
export const NUDGE_MARKER = "<!-- bsf:nudge -->";

/** The data-ref file that remembers when the sweep last ran. */
const SWEEP_STATE = "sweep.json";

/** What a sweep did, in plain sentences, one per action. Empty when there was nothing to do. */
export interface SweepReport {
  readonly actions: readonly string[];
}

/**
 * What to do about a run that handed off to the gates and never heard back.
 *
 * @param input.ageMs - how long the run has been parked
 * @param input.aggregate - the `factory/gates` check on the PR's head: "completed" when it reported, "pending" when it exists but has not finished, "missing" when it never appeared
 * @param input.latestRun - the newest `factory-gates` workflow run for that commit, or null if there is none
 * @param input.rerunsDone - how many times the sweep has already run the gates again for this item
 * @returns `wait` (nothing to do yet), `decide` (the gates finished; finish the run), `rerun` (run the gates again), or `escalate` (tell a person)
 */
export function stalledGatesAction(input: {
  readonly ageMs: number;
  readonly aggregate: "completed" | "pending" | "missing";
  readonly latestRun: { readonly status: string; readonly conclusion: string | null } | null;
  readonly rerunsDone: number;
}): "wait" | "decide" | "rerun" | "escalate" {
  if (input.ageMs < GATE_DEADLINE_MS) return "wait";
  if (input.aggregate === "completed") return "decide";
  if (input.latestRun !== null && input.latestRun.status !== "completed") return input.ageMs > 6 * HOUR ? "escalate" : "wait";
  if (input.latestRun === null) return "escalate";
  return input.rerunsDone < 1 ? "rerun" : "escalate";
}

/**
 * Whether a reminder is due for something waiting on a person.
 *
 * @param input.idleMs - how long since anything happened on it
 * @param input.nudgedAt - when it was reminded already, if it was
 * @returns true when it has been idle for a day and no reminder has been sent
 */
export function nudgeDue(input: { readonly idleMs: number; readonly nudgedAt: string | null | undefined }): boolean {
  return input.nudgedAt === undefined || input.nudgedAt === null ? input.idleMs >= NUDGE_AFTER_MS : false;
}

/**
 * Which of the factory's own "[aw]" issues can be closed or repaired.
 *
 * gh-aw files an issue titled "[aw] <workflow>: <what went wrong>" when one of
 * its workflows fails, and never closes it. The issue body links the failed
 * run, which is how the rule finds the workflow and the branch it ran on.
 *
 * @param input.title - the issue's title
 * @param input.answeredByLaterSuccess - true when a later run of the same workflow on the same branch passed
 * @param input.pullClosed - true when the PR the issue is about is closed or merged
 * @returns `close` (nothing is left to do), `recompile` (a stale lock file: ask for a recompile), or `leave` (a person should look)
 */
export function awIssueAction(input: {
  readonly title: string;
  readonly answeredByLaterSuccess: boolean;
  readonly pullClosed: boolean;
}): "close" | "recompile" | "leave" {
  if (input.answeredByLaterSuccess || input.pullClosed) return "close";
  if (/stale lock file/i.test(input.title)) return "recompile";
  return "leave";
}

interface PullState {
  readonly number: number;
  readonly state: string;
  readonly draft: boolean;
  readonly updated_at: string;
  readonly labels: readonly { readonly name: string }[];
  readonly head: { readonly sha: string; readonly ref?: string };
}

interface WorkItem {
  readonly id: string;
  readonly pipeline: string;
  readonly status: string;
  readonly pr?: number | null;
  readonly last_error?: string | null;
  readonly gate_reruns?: number;
  readonly nudged_at?: string;
  readonly updated_at?: string;
  readonly source?: { readonly ref?: string | null };
  readonly [k: string]: unknown;
}

const held = (p: PullState): boolean => p.labels.some((l) => l.name === HOLD_LABEL);

/**
 * Run every sweep, if one is due, and say what they did.
 *
 * Each sweep is its own try block: one that cannot do its job (a missing
 * permission, an API error) says so and the others still run.
 *
 * @param opts.gh - the repo's GitHub client
 * @param opts.now - the current time, ISO
 * @param opts.maxAttempts - the builder attempt cap, used when a stalled run is finished
 * @param opts.force - run even if one ran in the last half hour
 */
export async function sweep(opts: { readonly gh: GitHub; readonly now: string; readonly maxAttempts: number; readonly requestAttempts?: number; readonly force?: boolean }): Promise<SweepReport> {
  const store = new FactoryStore(opts.gh);
  const state = await store.data.readJson<{ at?: string }>(SWEEP_STATE).catch(ifBroken("when the last sweep ran", null, "It sweeps as if it had never run."));
  if (opts.force !== true && state?.at !== undefined && Date.parse(opts.now) - Date.parse(state.at) < SWEEP_EVERY_MS) {
    return { actions: [] };
  }
  const actions: string[] = [];
  const steps: readonly [string, () => Promise<readonly string[]>][] = [
    ["stalled gates", () => sweepStalledGates(opts)],
    ["PR reports left waiting", () => sweepWaitingReports(opts)],
    ["checks left in progress", () => sweepExpiredChecks(opts)],
    ["sandbox amendments no longer needed", () => sweepUnneededAmendments(opts)],
    ["waiting on a person", () => sweepWaiting(opts)],
    ["the factory's own issues", () => sweepAwIssues(opts)],
  ];
  for (const [name, run] of steps) {
    try {
      actions.push(...(await run()));
    } catch (e) {
      actions.push(`the sweep of ${name} could not finish: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }
  await store.put([{ path: SWEEP_STATE, content: json({ at: opts.now }) }], "sweep ran").catch(() => undefined);
  return { actions };
}

/** Comment on an issue or PR; never throws, because a comment that fails must not stop the sweep. */
async function say(gh: GitHub, number: number, body: string): Promise<void> {
  await gh.send("POST", `repos/${gh.repo}/issues/${number}/comments`, { body }).catch(() => undefined);
}

/**
 * Runs parked on the gates that never heard back (audit finding L8).
 *
 * A run hands off to `factory-gates` and waits for its `decide` job to finish
 * it. If that job never ran (the gates were cancelled, GitHub dropped an
 * event, the record job died), the item sat in review for ever. Finish the run
 * if the gates did report; run them again once if they did not; then escalate.
 */
export async function sweepStalledGates(opts: { readonly gh: GitHub; readonly now: string; readonly maxAttempts: number; readonly requestAttempts?: number }): Promise<readonly string[]> {
  const { gh } = opts;
  const store = new FactoryStore(gh);
  const done: string[] = [];
  const paths = (await store.data.list("handoff/")).filter((p: string) => p.endsWith(".json"));
  for (const path of paths) {
    const h = await store.data.readJson<Handoff>(path).catch(ifBroken("a parked run's hand-over record", null, "That run is left for the next sweep."));
    if (h === null) continue;
    const item = await store.get<WorkItem>(workItemPath(h.work_item), "work-item");
    if (item === null || item.status !== "in_review") continue;
    const live = await store.data.readJson<{ started_at?: string }>(livePath(h.run)).catch(ifBroken("a parked run's live record", null, "Its start time is taken from the hand-over alone."));
    const parkedAt = h.parked_at ?? live?.started_at;
    if (parkedAt === undefined) continue;
    const ageMs = Date.parse(opts.now) - Date.parse(parkedAt);
    if (ageMs < GATE_DEADLINE_MS) continue;
    const pull = await gh.get<PullState>(`repos/${gh.repo}/pulls/${h.pr}`).catch(ifBroken("a pull request", null, "That item is left for the next sweep."));
    if (pull === null || pull.state !== "open" || held(pull)) continue;

    const checks = await gateChecks(gh, pull.head.sha);
    const agg = checks.find((c) => c.name === GATES_CHECK);
    const runs = await gh
      .get<{ workflow_runs: { id: number; status: string; conclusion: string | null }[] }>(
        `repos/${gh.repo}/actions/workflows/factory-gates.yml/runs?head_sha=${pull.head.sha}&per_page=5`,
      )
      .catch(ifBroken("the runs of the gates workflow", ({ workflow_runs: [] }), "No run is counted, so the gates may be run again."));
    const latest = runs.workflow_runs[0] ?? null;
    const action = stalledGatesAction({
      ageMs,
      aggregate: agg === undefined ? "missing" : agg.status === "completed" ? "completed" : "pending",
      latestRun: latest === null ? null : { status: latest.status, conclusion: latest.conclusion },
      rerunsDone: item.gate_reruns ?? 0,
    });
    if (action === "wait") continue;

    if (action === "decide") {
      let r: Awaited<ReturnType<typeof finishRun>>;
      try {
        r = await withRetries(() =>
          finishRun({
            gh,
            workItem: h.work_item,
            runId: h.run,
            attempt: h.attempt,
            maxAttempts: opts.maxAttempts,
            ...(opts.requestAttempts === undefined ? {} : { requestAttempts: opts.requestAttempts }),
            pr: h.pr,
            buildResult: h.build_result,
            now: () => opts.now,
            waitMs: 0,
            pollMs: 0,
          }),
        );
      } catch (e) {
        // One handoff that cannot be finished must not stop the sweep of the
        // others, and must not fail in silence: the PR says which step broke.
        await reportStall(gh, h.pr, "decide", errorLine(e), "the factory's scheduled sweep tries again on its next pass. Comment `/retry` to try now.");
        done.push(`${h.work_item}: could not act on the gates' verdict (${errorLine(e)})`);
        continue;
      }
      await say(gh, h.pr, `The gates had finished on this commit but nothing had acted on them for ${Math.round(ageMs / HOUR)} hours. The factory has now: ${r.next}. ${r.reason}.`);
      done.push(`${h.work_item}: the gates had finished and nothing had acted; now ${r.next}`);
      continue;
    }

    if (action === "rerun" && latest !== null) {
      const failed = latest.conclusion === "failure" || latest.conclusion === "timed_out";
      await gh.send("POST", `repos/${gh.repo}/actions/runs/${latest.id}/${failed ? "rerun-failed-jobs" : "rerun"}`, {});
      await store.put(
        [
          { path: workItemPath(item.id), content: json({ ...item, gate_reruns: (item.gate_reruns ?? 0) + 1 }) },
          { path: handoffPath(h.run), content: json({ ...h, parked_at: opts.now }) },
        ],
        `${item.id}: ran the gates again, they never reported`,
      );
      await say(gh, h.pr, `The gates never reported on this commit in ${Math.round(ageMs / HOUR)} hours, so the factory ran them again. If they do not report this time a person is told.`);
      done.push(`${h.work_item}: the gates never reported, ran them again`);
      continue;
    }

    // Out of automatic moves: a person is told, with what is known.
    const at = opts.now;
    const reason = `the gates never reported on ${pull.head.sha.slice(0, 7)} after ${Math.round(ageMs / HOUR)} hours${(item.gate_reruns ?? 0) > 0 ? " and a second try" : ""}`;
    const ledger = await store.ledger(at);
    const escalated = { ...item, status: "escalated", last_error: reason.slice(0, 500) };
    await store.put(
      [
        { path: workItemPath(item.id), content: json(escalated) },
        { path: LEDGER, content: json(withStatus(ledger, escalated, "escalated", h.pr, at)) },
        { path: handoffPath(h.run), content: null },
        { path: livePath(h.run), content: null },
      ],
      `${item.id}: escalated, ${reason}`,
    );
    await say(gh, h.pr, `**The factory stopped here.** ${reason}. Nothing is wrong with the change that anyone knows of; the checks simply did not report. Re-run the \`factory-gates\` workflow on this PR, or comment \`/retry\`.`);
    done.push(`${h.work_item}: escalated, ${reason}`);
  }
  return done;
}

/**
 * Work that waits on a person: remind once, and close what was abandoned
 * (audit findings R2, R3, R4, R5).
 *
 * A reviewed change or an escalation sits on a PR; a request that needs an
 * answer sits on an issue. After a day idle each gets one reminder that says
 * what it is waiting for. After a month (two weeks for a question) it is
 * closed with the reason, because a pile of old work nobody owns is worse than
 * an honest empty queue. First-setup PRs get the same reminder, since they
 * wait on a person by design and nothing else tells anyone.
 */
export async function sweepWaiting(opts: { readonly gh: GitHub; readonly now: string }): Promise<readonly string[]> {
  const { gh } = opts;
  const store = new FactoryStore(gh);
  const done: string[] = [];
  const ledger: Ledger = await store.ledger(opts.now);
  const now = Date.parse(opts.now);

  for (const entry of ledger.open) {
    if (entry.status !== "in_review" && entry.status !== "escalated" && entry.status !== "needs_info" && entry.status !== "in_conversation") continue;
    const item = await store.get<WorkItem>(workItemPath(entry.work_item), "work-item");
    if (item === null || item.status !== entry.status) continue;

    if (item.status === "needs_info" || item.status === "in_conversation") {
      const issue = issueNumber(item.source?.ref);
      if (issue === null) continue;
      const found = await gh.get<{ state: string; updated_at: string; labels: { name: string }[] }>(`repos/${gh.repo}/issues/${issue}`).catch(ifBroken("a request", null, "That request is left for the next sweep."));
      if (found === null || found.state !== "open" || found.labels.some((l) => l.name === HOLD_LABEL)) continue;
      const idle = now - Date.parse(found.updated_at);
      if (idle >= NEEDS_INFO_CLOSE_MS) {
        await say(gh, issue, "Nobody answered the factory's question in two weeks, so this request is closed. Open it again, or file it fresh with the answer, to try again.");
        await gh.send("PATCH", `repos/${gh.repo}/issues/${issue}`, { state: "closed", state_reason: "not_planned" }).catch(() => undefined);
        await dropItems({ gh, ids: [item.id], why: "the question went unanswered for two weeks", now: opts.now, by: "the factory closed it" });
        done.push(`${item.id}: closed, the question went unanswered for two weeks`);
      } else if (nudgeDue({ idleMs: idle, nudgedAt: item.nudged_at }) && !(await alreadyNudged(gh, issue))) {
        await say(gh, issue, `${NUDGE_MARKER}\nThe factory is still waiting for an answer to its question above before it can start. Reply here when you can; with no answer in two weeks the request is closed.`);
        await markNudged(store, item, opts.now);
        done.push(`${item.id}: reminded about the open question`);
      }
      continue;
    }

    if (typeof item.pr !== "number") continue;
    const pull = await gh.get<PullState>(`repos/${gh.repo}/pulls/${item.pr}`).catch(ifBroken("a pull request", null, "That item is left for the next sweep."));
    if (pull === null) continue;
    if (pull.state !== "open") {
      // The PR closed and nothing told the item; this is the same bookkeeping a close event does.
      const merged = await gh.get<{ merged?: boolean }>(`repos/${gh.repo}/pulls/${item.pr}`).then((p) => p.merged === true, () => false);
      await prClosed({ gh, pr: item.pr, merged, now: opts.now });
      done.push(`${item.id}: its PR was ${merged ? "merged" : "closed"}, so the item was marked finished`);
      continue;
    }
    if (held(pull)) continue;
    const idle = now - Date.parse(pull.updated_at);
    if (idle >= STALE_AFTER_MS) {
      await dropItems({
        gh,
        ids: [item.id],
        why: `nothing happened on it for ${Math.round(idle / DAY)} days. Open the request again to try it fresh`,
        now: opts.now,
        by: "the factory closed it as abandoned",
      });
      done.push(`${item.id}: closed, untouched for ${Math.round(idle / DAY)} days`);
      continue;
    }
    // A draft in review is the factory's own to finish; only what waits on a person is reminded.
    if (pull.draft && item.status === "in_review") continue;
    if (nudgeDue({ idleMs: idle, nudgedAt: item.nudged_at }) && !(await alreadyNudged(gh, item.pr))) {
      await say(
        gh,
        item.pr,
        `${NUDGE_MARKER}\n` +
          (item.status === "escalated"
            ? `The factory stopped on this change and is waiting for you: ${item.last_error ?? "see the explanation above"}. Comment \`/retry\` to try again, or close the PR to drop it.`
            : "This change passed its checks and is ready for you to review and merge. Nothing else is needed from the factory."),
      );
      await markNudged(store, item, opts.now);
      done.push(`${item.id}: reminded that it waits on a person`);
    }
  }

  // First-setup and sandbox-amendment PRs are not work items; they wait on a person by design.
  const open = await gh.get<PullState[]>(`repos/${gh.repo}/pulls?state=open&per_page=50`).catch(ifBroken("the open pull requests", [], "No setup pull request is looked at this time."));
  for (const p of open) {
    if (!(p.head.ref ?? "").startsWith("factory/setup") || held(p)) continue;
    if (now - Date.parse(p.updated_at) < NUDGE_AFTER_MS || (await alreadyNudged(gh, p.number))) continue;
    await say(gh, p.number, `${NUDGE_MARKER}\nThis is the factory's setup, and it is waiting for you to review and merge it. Until then the factory cannot start work on this repo.`);
    done.push(`setup PR #${p.number}: reminded that it waits on a person`);
  }
  return done;
}

/** Whether a comment carrying the marker is already on the issue or PR, read from the thread so it holds even if the item's own note was lost. */
async function hasMarker(gh: GitHub, number: number, marker: string): Promise<boolean> {
  const comments = await gh.get<{ body?: string }[]>(`repos/${gh.repo}/issues/${number}/comments?per_page=100`, { paginate: true }).catch(ifBroken("the comments on a pull request", [], "The note may be posted twice."));
  return comments.some((c) => (c.body ?? "").includes(marker));
}

const alreadyNudged = (gh: GitHub, number: number): Promise<boolean> => hasMarker(gh, number, NUDGE_MARKER);

/** Record on the work item that its one reminder went out. */
async function markNudged(store: FactoryStore, item: WorkItem, now: string): Promise<void> {
  await store.put([{ path: workItemPath(item.id), content: json({ ...item, nudged_at: now }) }], `${item.id}: reminded`);
}

/**
 * The factory's own "[aw]" issues (audit findings H1, H2).
 *
 * gh-aw opens an issue each time one of its workflows fails and never closes
 * it, so the repo fills with problems that were fixed by the next run. Close
 * the ones a later successful run of the same workflow on the same branch has
 * answered, or whose PR is closed. A stale lock file is the one failure with a
 * known safe repair: ask for a recompile, once. Everything else is left for a
 * person.
 */
export async function sweepAwIssues(opts: { readonly gh: GitHub; readonly now: string }): Promise<readonly string[]> {
  const { gh } = opts;
  const done: string[] = [];
  const issues = await gh
    .get<{ number: number; title: string; body?: string | null; created_at: string; pull_request?: unknown }[]>(
      `repos/${gh.repo}/issues?state=open&labels=agentic-workflows&per_page=50`,
    )
    .catch(ifBroken("the open workflow issues", [], "None is looked at this time."));
  for (const issue of issues) {
    if (issue.pull_request !== undefined || !issue.title.startsWith("[aw]")) continue;
    const body = issue.body ?? "";
    const runId = /actions\/runs\/(\d+)/.exec(body)?.[1];
    const pullNumber = /\/pull\/(\d+)/.exec(body)?.[1];

    let later = false;
    if (runId !== undefined) {
      const run = await gh.get<{ workflow_id: number; head_branch: string | null }>(`repos/${gh.repo}/actions/runs/${runId}`).catch(ifBroken("a workflow run", null, "That issue is left for the next sweep."));
      if (run !== null && run.head_branch !== null) {
        const ok = await gh
          .get<{ workflow_runs: { created_at: string }[] }>(
            `repos/${gh.repo}/actions/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(run.head_branch)}&status=success&per_page=1`,
          )
          .catch(ifBroken("the runs of a workflow", ({ workflow_runs: [] }), "That issue is left for the next sweep."));
        later = ok.workflow_runs.some((r) => Date.parse(r.created_at) > Date.parse(issue.created_at));
      }
    }
    let pullClosed = false;
    if (pullNumber !== undefined) {
      pullClosed = await gh.get<{ state: string }>(`repos/${gh.repo}/pulls/${pullNumber}`).then((p) => p.state !== "open", () => false);
    }
    const action = awIssueAction({ title: issue.title, answeredByLaterSuccess: later, pullClosed });
    if (action === "close") {
      await say(gh, issue.number, later ? "A later run of this workflow on the same branch passed, so the failure was transient or has been fixed. Closed by the factory." : "The pull request this was about is closed. Closed by the factory.");
      await gh.send("PATCH", `repos/${gh.repo}/issues/${issue.number}`, { state: "closed", state_reason: "completed" }).catch(() => undefined);
      done.push(`#${issue.number}: closed, ${later ? "a later run passed" : "its PR is closed"}`);
    } else if (action === "recompile" && !(await hasMarker(gh, issue.number, "bsf:recompile-requested"))) {
      const sent = await gh.dispatchWorkflow("factory-recompile.yml", undefined, {}).then(() => true, () => false);
      await say(gh, issue.number, `<!-- bsf:recompile-requested -->\n${sent ? "The factory asked for a recompile of the workflows, which is the repair for a stale lock file. If the recompiler App is not installed nothing happens and a person has to run `gh aw compile`." : "The factory could not ask for a recompile; run `gh aw compile` and commit the lock files."}`);
      done.push(`#${issue.number}: stale lock file, ${sent ? "asked for a recompile" : "could not ask for a recompile"}`);
    }
  }
  return done;
}

/**
 * A PR report still "waiting for the gates" long after it should have heard
 * back, judged again.
 *
 * `bsf gates record` judges a waiting report as soon as the gates report. If
 * that step never ran (the gates were cancelled, an event was dropped) the
 * report would wait for good, which reads as a blocker on a PR that may be
 * fine. This judges it from what the head's checks now say.
 */
export async function sweepWaitingReports(opts: { readonly gh: GitHub; readonly now: string }): Promise<readonly string[]> {
  const { gh } = opts;
  const { publishReport, REPORT_CHECK } = await import("./pr-report.js");
  const ledger = await new FactoryStore(gh).ledger(opts.now);
  const done: string[] = [];
  for (const o of ledger.open) {
    if (typeof o.pr !== "number") continue;
    const pull = await gh.get<PullState>(`repos/${gh.repo}/pulls/${o.pr}`).catch(ifBroken("a pull request", null, "That item is left for the next sweep."));
    if (pull === null || pull.state !== "open") continue;
    const runs = await gh
      .get<{ check_runs: { name: string; status: string; started_at?: string | null }[] }>(
        `repos/${gh.repo}/commits/${pull.head.sha}/check-runs?check_name=${encodeURIComponent(REPORT_CHECK)}&per_page=10`,
      )
      .catch(ifBroken("the checks of a pull request", ({ check_runs: [] }), "No check is counted, so the change may be called stuck."));
    const waiting = runs.check_runs.find((c) => c.name === REPORT_CHECK && c.status !== "completed");
    if (waiting === undefined) continue;
    const since = Date.parse(waiting.started_at ?? opts.now);
    if (Date.parse(opts.now) - since < GATE_DEADLINE_MS) continue;
    try {
      const shown = await publishReport({ gh, workItem: o.work_item, pr: o.pr, now: opts.now });
      done.push(`#${o.pr}: the PR report had waited ${Math.round((Date.parse(opts.now) - since) / HOUR)} hours; judged again (${shown.problems.length === 0 ? "it shows its proof" : shown.problems.length + " problem(s)"})`);
    } catch (e) {
      done.push(`#${o.pr}: could not judge the waiting PR report again (${errorLine(e)})`);
    }
  }
  return done;
}

/** How long a factory check may stay in progress before it is handed to a person. */
export const CHECK_EXPIRY_MS = 6 * HOUR;

/**
 * A factory check still in progress long after anything could finish it,
 * handed to a person.
 *
 * Every factory check that waits says what it waits on. When the wait has
 * outlived any run that could end it (a dropped event, a cancelled job), the
 * check becomes "action required" with what it was waiting for and how to
 * start it again, so no pull request shows a spinner for good.
 */
export async function sweepExpiredChecks(opts: { readonly gh: GitHub; readonly now: string }): Promise<readonly string[]> {
  const { gh } = opts;
  const pulls = await gh.get<(PullState & { html_url?: string })[]>(`repos/${gh.repo}/pulls?state=open&per_page=50`).catch(ifBroken("the open pull requests", [], "None is looked at this time."));
  const done: string[] = [];
  for (const pull of pulls) {
    const runs = await gh
      .get<{ check_runs: { id: number; name: string; status: string; started_at?: string | null; output?: { title?: string | null; summary?: string | null } }[] }>(
        `repos/${gh.repo}/commits/${pull.head.sha}/check-runs?per_page=100`,
      )
      .catch(ifBroken("the checks of a pull request", ({ check_runs: [] }), "No check is counted, so the change may be called stuck."));
    const newest = new Map<string, (typeof runs.check_runs)[number]>();
    for (const r of runs.check_runs) {
      const seen = newest.get(r.name);
      if (seen === undefined || r.id > seen.id) newest.set(r.name, r);
    }
    for (const r of newest.values()) {
      if (!r.name.startsWith("factory/") || r.status === "completed") continue;
      const since = Date.parse(r.started_at ?? opts.now);
      if (!(Date.parse(opts.now) - since >= CHECK_EXPIRY_MS)) continue;
      const waited = (r.output?.title ?? "").trim() || "a step that never reported";
      try {
        await gh.send("PATCH", `repos/${gh.repo}/check-runs/${r.id}`, {
          status: "completed",
          conclusion: "action_required",
          ...(pull.html_url === undefined ? {} : { details_url: pull.html_url }),
          output: {
            title: `Waited ${Math.round((Date.parse(opts.now) - since) / HOUR)} hours: ${waited}`.slice(0, 250),
            summary: [
              `This check was still waiting after ${Math.round(CHECK_EXPIRY_MS / HOUR)} hours, longer than any factory step takes, so nothing is going to finish it by itself.`,
              "",
              `It was waiting on: ${waited}.`,
              "",
              "To judge it again, push a commit or comment `/retry` on the pull request. If it was waiting for your approval, approving the pull request judges it again.",
              ...(r.output?.summary ? ["", "---", "", r.output.summary] : []),
            ].join("\n").slice(0, 60000),
          },
        });
        done.push(`#${pull.number}: ${r.name} had waited past ${Math.round(CHECK_EXPIRY_MS / HOUR)} hours; handed to a person`);
      } catch (e) {
        done.push(`#${pull.number}: could not close the stuck ${r.name} (${errorLine(e)})`);
      }
    }
  }
  return done;
}

/** A manifest without the fields a trial stamps (times, durations), for comparing what two recipes provide. */
export function recipeOf(manifest: unknown): unknown {
  if (Array.isArray(manifest)) return manifest.map(recipeOf);
  if (typeof manifest !== "object" || manifest === null) return manifest;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(manifest as Record<string, unknown>)) {
    if (/_at$|^frozen|^trial|^phases$|^duration/.test(k)) continue;
    out[k] = recipeOf(v);
  }
  return out;
}

/**
 * An open sandbox amendment whose recipe main already has, closed.
 *
 * An amendment opened for a shortfall that something else has since fixed
 * (a later amendment, setup run again) used to wait for a person forever,
 * asking them to approve a change that changes nothing. When main's sandbox
 * already provides exactly what the amendment's does, it is no longer
 * needed: it is closed, saying so.
 */
export async function sweepUnneededAmendments(opts: { readonly gh: GitHub; readonly now: string }): Promise<readonly string[]> {
  const { gh } = opts;
  const { prKind, NOT_NEEDED_LABEL } = await import("../lib/pr-kind.js");
  const { closePullWithReason } = await import("../lib/github.js");
  const manifest = ".factory/sandbox/manifest.json";
  const pulls = await gh
    .get<(PullState & { user?: { login?: string; type?: string } })[]>(`repos/${gh.repo}/pulls?state=open&per_page=50`)
    .catch(ifBroken("the open pull requests", [], "None is looked at this time."));
  const done: string[] = [];
  let mainText: string | null | undefined;
  for (const pull of pulls) {
    const bot = pull.user?.type === "Bot" || /\[bot\]$/.test(pull.user?.login ?? "");
    if (prKind({ headRef: pull.head.ref ?? "", labels: pull.labels.map((l) => l.name), authorIsBot: bot }) !== "sandbox_amendment") continue;
    if (mainText === undefined) mainText = await gh.fileAtRef(manifest, await gh.defaultBranch()).catch(ifBroken("the sandbox record on the default branch", null, "The amendment is not compared with it."));
    if (mainText === null) return done;
    const headText = await gh.fileAtRef(manifest, pull.head.sha).catch(ifBroken("the sandbox record in an amendment", null, "The amendment is not compared with it."));
    if (headText === null) continue;
    let same = false;
    try {
      same = JSON.stringify(recipeOf(JSON.parse(headText))) === JSON.stringify(recipeOf(JSON.parse(mainText)));
    } catch {
      continue;
    }
    if (!same) continue;
    const closed = await closePullWithReason(
      gh,
      pull.number,
      "Closing: this amendment is no longer needed. The sandbox on the default branch already provides everything it adds, so there is nothing left for it to change.",
    ).catch(() => false);
    // The label is how the dashboard tells this apart from an amendment a person closed.
    if (closed) await gh.send("POST", `repos/${gh.repo}/issues/${pull.number}/labels`, { labels: [NOT_NEEDED_LABEL] }).catch(() => undefined);
    done.push(`#${pull.number}: ${closed ? "closed, main's sandbox already has what it adds" : "no longer needed, but could not be closed"}`);
  }
  return done;
}
