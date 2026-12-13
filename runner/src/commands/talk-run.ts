import { TALK_LIMIT_USD } from "@bsf/shared";
import Anthropic from "@anthropic-ai/sdk";
import type { GitHub } from "../lib/github.js";
import { anthropicComplete } from "./chief-of-staff.js";
import { runId as newRunId } from "../lib/ids.js";
import { PRICES } from "../lib/prices.js";
import { modelFor, modelForAny } from "../lib/models.js";
import { FactoryStore, json, runPath } from "../lib/store.js";
import type { Policy } from "../lib/types.js";
import type { BudgetLimits } from "./budget.js";
import { chargeStep, acquireStep } from "./budget-store.js";
import { activityPath, activityDir, type ActivityDoc } from "./live.js";
import { itemsWithLiveRuns } from "./run-lifecycle.js";
import { askAnthropic, runTalk, type AskModel, type TalkReport } from "./talk-agent.js";
import { realClock } from "./talk-comment.js";
import { ifBroken } from "../lib/factory-fault.js";

/**
 * The conversation as the `factory-talk` workflow runs it: settings read from
 * factory.yaml, the money held and charged around it, and what it showed and
 * spent kept like any other run's.
 */

export interface TalkSettings {
  readonly models?: Readonly<Record<string, string>> | undefined;
  readonly brainstorm?: { readonly effort?: string; readonly idle_minutes?: number } | undefined;
  readonly limits?: { readonly brainstorm_usd?: number; readonly concurrency?: { readonly max_runs?: number } } | undefined;
}

export const TALK_DEFAULTS = { effort: "medium", idleMinutes: 20, limitUsd: TALK_LIMIT_USD, maxRuns: 5 } as const;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export function talkSettings(cfg: TalkSettings): { model: string; effort: (typeof EFFORTS)[number]; idleMs: number; limitUsd: number; maxRuns: number } {
  const model = modelForAny(cfg, ["brainstorm", "triage"]);
  const effort = EFFORTS.find((e) => e === cfg.brainstorm?.effort) ?? TALK_DEFAULTS.effort;
  return {
    model,
    effort,
    idleMs: (cfg.brainstorm?.idle_minutes ?? TALK_DEFAULTS.idleMinutes) * 60_000,
    limitUsd: cfg.limits?.brainstorm_usd ?? TALK_DEFAULTS.limitUsd,
    maxRuns: cfg.limits?.concurrency?.max_runs ?? TALK_DEFAULTS.maxRuns,
  };
}

export interface TalkRunOptions {
  readonly gh: GitHub;
  readonly policy: Policy;
  readonly settings: TalkSettings;
  readonly budget: BudgetLimits;
  readonly issue: number;
  readonly eventName: string;
  readonly root: string;
  readonly apiKey: string;
  /** GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT. */
  readonly actionsRun: number;
  readonly attempt: number;
  readonly runUrl: string | null;
  readonly log: (line: string) => void;
  /** Injected by tests. */
  readonly ask?: AskModel;
}

const OUTCOME: Readonly<Record<TalkReport["kind"], string>> = {
  agreed: "talked",
  parked: "asked",
  left: "talked",
  stopped: "rejected",
  duplicate: "duplicate",
  failed: "failed",
  refused: "cancelled",
  skipped: "no_action",
};

export async function talkRun(o: TalkRunOptions): Promise<TalkReport> {
  const s = talkSettings(o.settings);
  if (PRICES[s.model] === undefined) throw new Error(`no list price for ${s.model}, so its spend cannot be capped: set models.brainstorm to a priced model`);
  const key = `${o.actionsRun}-${o.attempt}-talk`;
  const startedAt = new Date().toISOString();
  const report = await runTalk({
    gh: o.gh,
    policy: o.policy,
    issue: o.issue,
    eventName: o.eventName,
    ask: o.ask ?? askAnthropic(new Anthropic({ apiKey: o.apiKey, maxRetries: 4 })),
    money: {
      reserve: async (maxUsd) => {
        const r = await acquireStep(o.gh, { key, pipeline: "product_work", role: "talk", model: s.model, detectionCapCredits: 0, maxUsd }, o.budget, new Date().toISOString());
        return { ok: r.ok, allowanceUsd: r.ok ? r.allowanceUsd : 0, reason: r.reason };
      },
    },
    root: o.root,
    model: s.model,
    effort: s.effort,
    idleMs: s.idleMs,
    limitUsd: s.limitUsd,
    holder: String(o.actionsRun),
    maxRuns: s.maxRuns,
    runningRuns: async () => (await itemsWithLiveRuns(o.gh, new Date().toISOString())).size,
    now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    clock: realClock,
    log: o.log,
    // Cents a plan: the one cheap call that asks whether the person would understand it.
    judge: anthropicComplete(o.apiKey, modelFor(o.settings, "judge")),
  });
  await finish(o, s.model, key, startedAt, report);
  return report;
}

/** Charge what was spent, and keep what was shown. */
async function finish(o: TalkRunOptions, model: string, key: string, startedAt: string, report: TalkReport): Promise<void> {
  const endedAt = new Date().toISOString();
  const tokens = { in: report.tokens.in, out: report.tokens.out, ...(report.tokens.cached > 0 ? { cached: report.tokens.cached } : {}) };
  if (report.held) {
    const r = await chargeStep(o.gh, { key, agentUsd: report.spentUsd, detectionUsd: 0, pipeline: "product_work", model, tokens, now: endedAt });
    o.log(`${key}: ${r.reason}`);
  }
  if (report.workItem === null || report.activity.length === 0) return;
  const store = new FactoryStore(o.gh);
  const existing = await store.data.list(activityDir(o.actionsRun)).catch(ifBroken("the activity already kept for this run", [] as string[], "The record may be named as the first."));
  const path = activityPath(o.actionsRun, "talk", o.attempt, existing);
  const activity: ActivityDoc = {
    schema: "activity/1",
    actions_run: o.actionsRun,
    role: "talk",
    attempt: o.attempt,
    work_item: report.workItem,
    check_id: null,
    run_url: o.runUrl,
    started_at: startedAt,
    ended_at: endedAt,
    finished: report.kind === "failed" ? "neutral" : "success",
    spent_usd: report.spentUsd,
    lines: report.activity.map((a) => ({ kind: a.kind === "tool" ? ("tool" as const) : ("say" as const), text: a.text, at: a.at })),
  };
  const id = newRunId(Date.parse(startedAt));
  const duration = Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000));
  const run = {
    schema: "run/1",
    id,
    work_item: report.workItem,
    pipeline: "product_work",
    actor: { kind: "agent", harness: "claude-code" },
    started_at: startedAt,
    ended_at: endedAt,
    duration_sec: duration,
    outcome: OUTCOME[report.kind],
    summary: (report.last ?? report.why).slice(0, 600),
    activity: [path],
    pr: null,
    steps: [{ role: "talk", model, attempt: o.attempt, duration_sec: duration, tokens: { ...tokens }, cost_usd: report.spentUsd, exit: report.kind === "failed" ? "error" : "ok" }],
    gates: [],
    cost_usd: report.spentUsd,
    escalated: false,
  };
  await store.put(
    [
      { path, content: json(activity) },
      { path: runPath(id), content: json(run) },
    ],
    `run ${id}: talked about ${report.workItem}`,
  );
}
