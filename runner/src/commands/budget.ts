import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { awfCost } from "../lib/awf-cost.js";
import { PRICES, priceRequest } from "../lib/prices.js";
import type { AwfCost } from "../lib/awf-cost.js";
import { LIMITS, limit } from "../lib/limits.js";

/**
 * The monthly budget, as a hard limit (doc 07, §Budget).
 *
 * Nothing is estimated. Before an agent starts it is handed an allowance out of
 * what its pipeline has left, and the budget holds exactly that. gh-aw's AWF
 * proxy enforces the allowance as the step's AI-credit cap (the request that
 * crosses it still completes, and is charged). When the step ends the proxy's
 * metered cost replaces the hold. Threat detection is a second agent with its
 * own small fixed cap, held and settled the same way.
 *
 * Several steps run at once, so one never takes the whole remainder: what is
 * left is shared between the run slots still free. The factory may stop with
 * money left; it cannot hand out money twice.
 * Every write is a compare-and-swap on the data ref, so two runs cannot both
 * take the last dollar.
 */

export const BUDGET_PATH = "budget.json";

/** Pipelines whose spend counts against a share. */
export type Share = "product_work" | "gardening" | "review_and_benchmarks";

export interface InFlight {
  readonly key: string;
  readonly pipeline: string;
  readonly role: string;
  readonly model: string;
  /** The agent's allowance: the most gh-aw's proxy lets it spend. */
  readonly agent_ceiling_usd: number;
  /** Threat detection's fixed cap. */
  readonly detection_ceiling_usd: number;
  readonly started_at: string;
}

export interface BudgetDoc {
  readonly schema: "budget/2";
  /** The calendar month (UTC) `spent_usd` is for, as YYYY-MM. */
  readonly month: string;
  readonly spent_usd: Readonly<Record<string, number>>;
  readonly inflight: readonly InFlight[];
  /** Keys settled recently, so a repeated settle charges nothing twice. */
  readonly settled: readonly string[];
  /**
   * Keys whose hold was refused, most recent last and kept short. A refused
   * step never ran, but its threat-detection job can still spend a little and
   * be settled, which puts its key in `settled` too; so neither `inflight`
   * nor `settled` can say "this step was refused". This list can. Absent in
   * older records, which means none.
   */
  readonly refused?: readonly string[];
  /** What each role was charged in the last 24 hours, for its daily limit. */
  readonly recent?: readonly { readonly role: string; readonly usd: number; readonly at: string }[];
  readonly updated_at: string;
}

export interface BudgetLimits {
  readonly monthlyUsd: number;
  readonly shares: Readonly<Record<Share, number>>;
  readonly productHardStopPct: number;
  /** Run slots, so concurrent steps share what is left. Default 5. */
  readonly maxRuns?: number;
  /** An owner's own limit on any one step's allowance, in dollars. */
  readonly maxStepUsd?: number;
  /** The most one role may be charged in 24 hours, in dollars; absent for no daily limit. */
  readonly dailyRoleUsd?: number;
}

/** Below this an agent cannot do anything useful, so a smaller fair share is rounded up to it when the money is there. */
export const MIN_ALLOWANCE_USD = LIMITS.min_step_allowance_usd.default;
/** Under this much, nothing starts: it would not pay for one request. */
export const LEAST_ALLOWANCE_USD = LIMITS.least_step_allowance_usd.default;

export const emptyBudget = (now: string): BudgetDoc => ({
  schema: "budget/2",
  month: now.slice(0, 7),
  spent_usd: {},
  inflight: [],
  settled: [],
  updated_at: now,
});

/** Which share a pipeline's spend counts against; setup counts only against the total. */
export function shareOf(pipeline: string): Share | null {
  switch (pipeline) {
    case "product_work":
    case "conflict":
      return "product_work";
    case "gardening":
    case "hardening":
      return "gardening";
    case "review":
    case "definition":
      return "review_and_benchmarks";
    default:
      return null;
  }
}

const DAY_MS = 24 * 3_600_000;
/** gh-aw's default daily limit for one workflow, in AI credits ($50). */
export const DEFAULT_DAILY_AI_CREDITS = 5000;

/**
 * The daily limit as gh-aw's `GH_AW_DEFAULT_MAX_DAILY_AI_CREDITS` writes it
 * (a number, or one with a K or M suffix; negative turns it off), in dollars.
 * Anything unreadable is the default, never no limit.
 */
export function dailyRoleLimitUsd(setting: string | undefined): number | undefined {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(setting ?? "");
  const n = m === null ? DEFAULT_DAILY_AI_CREDITS : Number(m[1]) * (m[2] === "" ? 1 : /k/i.test(m[2]!) ? 1_000 : 1_000_000);
  if (n < 0) return undefined;
  return (n === 0 ? DEFAULT_DAILY_AI_CREDITS : n) / 100;
}

const lastDay = (doc: BudgetDoc, now: string): NonNullable<BudgetDoc["recent"]> =>
  (doc.recent ?? []).filter((r) => Date.parse(now) - Date.parse(r.at) < DAY_MS);

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const SETTLED_KEEP = 500;

/** A new month starts with nothing spent; steps still running keep their hold. */
export function rollMonth(doc: BudgetDoc, now: string): BudgetDoc {
  const month = now.slice(0, 7);
  return doc.month === month ? doc : { ...doc, month, spent_usd: {}, settled: doc.settled };
}

const inflightUsd = (f: InFlight): number => f.agent_ceiling_usd + f.detection_ceiling_usd;

/** Spent plus held, in total and for one share. */
export function used(doc: BudgetDoc, share: Share | null): { total: number; share: number } {
  const spent = Object.values(doc.spent_usd);
  const held = doc.inflight.map(inflightUsd);
  const shareSpent = share === null ? 0 : sum(Object.entries(doc.spent_usd).filter(([p]) => shareOf(p) === share).map(([, v]) => v));
  const shareHeld = share === null ? 0 : sum(doc.inflight.filter((f) => shareOf(f.pipeline) === share).map(inflightUsd));
  return { total: round4(sum(spent) + sum(held)), share: round4(shareSpent + shareHeld) };
}

/**
 * A share's limit. Gardening and review stay within their percentage. Product
 * work, the work people asked for, may also use what they leave unspent, up
 * to the whole budget and never past it: the total is a ceiling whatever the
 * shares say.
 */
export function shareLimitUsd(limits: BudgetLimits, share: Share): number {
  if (share === "product_work") return limits.monthlyUsd;
  return (limits.monthlyUsd * (limits.shares[share] ?? 0)) / 100;
}

export interface ReserveRequest {
  readonly key: string;
  readonly pipeline: string;
  readonly role: string;
  readonly model: string;
  readonly detectionCapCredits: number;
  /** A limit on this step's allowance beyond what is left, such as a conversation's. */
  readonly maxUsd?: number;
}

export type ReserveOutcome =
  | { readonly ok: true; readonly doc: BudgetDoc; readonly reason: string; readonly holdUsd: number; readonly allowanceUsd: number }
  | { readonly ok: false; readonly doc: BudgetDoc; readonly reason: string };

/** What is left to hand out for one pipeline: the month's total and its share, less what is spent and held. */
export function availableUsd(doc: BudgetDoc, limits: BudgetLimits, pipeline: string): { usd: number; because: string } {
  const share = shareOf(pipeline);
  const u = used(doc, share);
  const total = limits.monthlyUsd - u.total;
  if (share === null) return { usd: round4(Math.max(0, total)), because: `$${u.total.toFixed(2)} of the $${limits.monthlyUsd.toFixed(2)} monthly budget is spent or held` };
  const cap = shareLimitUsd(limits, share);
  const left = cap - u.share;
  return left < total
    ? { usd: round4(Math.max(0, left)), because: `$${u.share.toFixed(2)} of ${share}'s $${cap.toFixed(2)} share is spent or held` }
    : { usd: round4(Math.max(0, total)), because: `$${u.total.toFixed(2)} of the $${limits.monthlyUsd.toFixed(2)} monthly budget is spent or held` };
}

/** The agent allowance a step gets from what is available, in whole cents (AI credits). */
export function allowanceFor(doc: BudgetDoc, limits: BudgetLimits, pipeline: string, detectionUsdCap: number, maxUsd?: number): number {
  const free = availableUsd(doc, limits, pipeline).usd - detectionUsdCap;
  if (free < limit("least_step_allowance_usd")) return 0;
  const slots = Math.max(1, (limits.maxRuns ?? 5) - doc.inflight.length);
  let a = Math.min(free, Math.max(free / slots, limit("min_step_allowance_usd")));
  for (const cap of [limits.maxStepUsd, maxUsd]) if (cap !== undefined && cap > 0) a = Math.min(a, cap);
  return Math.floor(a * 100 + 1e-6) / 100;
}

/** How many refused keys the record keeps. */
const REFUSED_KEEP = 50;

/**
 * Hand a step its allowance and hold it, or refuse and remember that it was refused.
 *
 * current: the budget record, or null when there is none yet.
 * req: the step asking: its key, pipeline, role, model and detection cap.
 * limits: the monthly budget and the shares.
 * now: the current time as an ISO timestamp.
 * Returns ok with the record that includes the hold, or not ok with a record
 * that lists this key under `refused`, so the setup finish job can tell a
 * writer the budget turned away from one that ran and left nothing.
 */
export function reserve(current: BudgetDoc | null, req: ReserveRequest, limits: BudgetLimits, now: string): ReserveOutcome {
  const out = reserveOrRefuse(current, req, limits, now);
  // A key that was already charged did run; refusing a repeat is not a refusal of the step.
  if (out.ok || out.doc.settled.includes(req.key)) return out;
  const kept = (out.doc.refused ?? []).filter((k) => k !== req.key);
  return { ...out, doc: { ...out.doc, refused: [...kept, req.key].slice(-REFUSED_KEEP), updated_at: now } };
}

function reserveOrRefuse(current: BudgetDoc | null, req: ReserveRequest, limits: BudgetLimits, now: string): ReserveOutcome {
  const doc = rollMonth(current ?? emptyBudget(now), now);
  // The same step asking twice (a re-run of the job) holds once.
  const existing = doc.inflight.find((f) => f.key === req.key);
  if (existing !== undefined) return { ok: true, doc, reason: `${req.key} already holds its allowance`, holdUsd: inflightUsd(existing), allowanceUsd: existing.agent_ceiling_usd };
  if (doc.settled.includes(req.key)) {
    return { ok: false, doc, reason: `${req.key} has already run and been charged; it does not run twice` };
  }
  // The proxy cannot count what it cannot price, so an unpriced model would run uncapped.
  if (PRICES[req.model] === undefined) return { ok: false, doc, reason: `no list price for ${req.model}, so its spend cannot be capped; it does not start` };
  if (limits.monthlyUsd <= 0) return { ok: false, doc, reason: "the monthly budget is $0; no agent step runs" };

  // A role's daily limit, from what was charged and is held. gh-aw's own check
  // of it listed every run of the day and read its artifacts, on every start.
  let dayLeft: number | undefined;
  if (limits.dailyRoleUsd !== undefined) {
    const spent = sum([
      ...lastDay(doc, now).filter((r) => r.role === req.role).map((r) => r.usd),
      ...doc.inflight.filter((f) => f.role === req.role).map(inflightUsd),
    ]);
    dayLeft = round4(limits.dailyRoleUsd - spent);
    if (dayLeft <= req.detectionCapCredits / 100 + limit("least_step_allowance_usd")) {
      return { ok: false, doc, reason: `the ${req.role} role has used $${spent.toFixed(2)} of its $${limits.dailyRoleUsd.toFixed(2)} limit for 24 hours` };
    }
  }

  const detection = round4(req.detectionCapCredits / 100);
  const capped = dayLeft === undefined ? req.maxUsd : Math.min(req.maxUsd ?? Number.POSITIVE_INFINITY, round4(dayLeft - detection));
  const allowance = allowanceFor(doc, limits, req.pipeline, detection, capped);
  const left = availableUsd(doc, limits, req.pipeline);
  if (allowance <= 0) {
    return { ok: false, doc, reason: `there is $${left.usd.toFixed(2)} left for this ${req.role} step: ${left.because}` };
  }
  const hold = round4(allowance + detection);
  const entry: InFlight = {
    key: req.key,
    pipeline: req.pipeline,
    role: req.role,
    model: req.model,
    agent_ceiling_usd: allowance,
    detection_ceiling_usd: detection,
    started_at: now,
  };
  return {
    ok: true,
    doc: { ...doc, inflight: [...doc.inflight, entry], updated_at: now },
    reason: `${req.role} may spend up to $${allowance.toFixed(2)}; $${round4(left.usd - hold).toFixed(2)} more is left`,
    holdUsd: hold,
    allowanceUsd: allowance,
  };
}

/** gh-aw's metered AI credits, as a job output: a number, or absent. */
export function creditsToUsd(aic: string | undefined): number | null {
  if (aic === undefined || aic.trim() === "") return null;
  const n = Number(aic);
  return Number.isFinite(n) && n >= 0 ? n / 100 : null;
}

export interface SettleInput {
  readonly key: string;
  /** Measured by the proxy, or null when its log could not be read: then the whole allowance is charged. */
  readonly agentUsd: number | null;
  readonly detectionUsd: number | null;
  /** Used only when the key was never reserved, so the charge has a home. */
  readonly pipeline?: string;
  /**
   * The step did not run. The job was skipped, so the measured spend is
   * zero. Drop the hold and charge nothing. A missing measurement is still
   * the ceiling; this flag is the one case that is known to have spent zero.
   */
  readonly release?: boolean;
}

export function settle(current: BudgetDoc | null, input: SettleInput, now: string): { doc: BudgetDoc; chargedUsd: number; reason: string } {
  const doc = rollMonth(current ?? emptyBudget(now), now);
  if (doc.settled.includes(input.key)) return { doc, chargedUsd: 0, reason: `${input.key} was already charged` };
  if (input.release === true) {
    return {
      doc: {
        ...doc,
        inflight: doc.inflight.filter((f) => f.key !== input.key),
        settled: [...doc.settled, input.key].slice(-SETTLED_KEEP),
        updated_at: now,
      },
      chargedUsd: 0,
      reason: `${input.key} did not run; its hold is released and nothing is charged`,
    };
  }
  const held = doc.inflight.find((f) => f.key === input.key);
  // A step whose hold was refused never started: there is nothing to charge
  // and nothing to record, unless something was measured after all.
  if (held === undefined && input.agentUsd === null && input.detectionUsd === null) {
    return { doc, chargedUsd: 0, reason: `${input.key} never started (its hold was refused); nothing to charge` };
  }
  const pipeline = held?.pipeline ?? input.pipeline ?? "unknown";
  // Absence is not zero: an unread cost is charged at the most it could be.
  const agent = input.agentUsd ?? held?.agent_ceiling_usd ?? 0;
  const detection = input.detectionUsd ?? held?.detection_ceiling_usd ?? 0;
  const charged = round4(agent + detection);
  const spent = { ...doc.spent_usd, [pipeline]: round4((doc.spent_usd[pipeline] ?? 0) + charged) };
  const how =
    input.agentUsd === null || (held !== undefined && held.detection_ceiling_usd > 0 && input.detectionUsd === null)
      ? " (some of it as the whole allowance, because the proxy's log was missing)"
      : "";
  return {
    doc: {
      ...doc,
      spent_usd: spent,
      ...(held === undefined ? {} : { recent: [...lastDay(doc, now), { role: held.role, usd: charged, at: now }] }),
      inflight: doc.inflight.filter((f) => f.key !== input.key),
      settled: [...doc.settled, input.key].slice(-SETTLED_KEEP),
      updated_at: now,
    },
    chargedUsd: charged,
    reason: `charged $${charged.toFixed(4)} to ${pipeline}${how}`,
  };
}

/**
 * Holds whose step never settled (its run was cancelled, its runner died)
 * are charged their whole allowance once they are older than any step can run.
 */
export function sweepStale(current: BudgetDoc | null, now: string, maxAgeSec: number): { doc: BudgetDoc; swept: readonly string[] } {
  const doc = rollMonth(current ?? emptyBudget(now), now);
  const cutoff = Date.parse(now) - maxAgeSec * 1000;
  const stale = doc.inflight.filter((f) => Date.parse(f.started_at) < cutoff);
  let next = doc;
  for (const f of stale) next = settle(next, { key: f.key, agentUsd: null, detectionUsd: null }, now).doc;
  return { doc: next, swept: stale.map((f) => f.key) };
}

/**
 * What a role's agent job measured about its own step, handed to the settle job.
 *
 * schema: always "budget-measure/1".
 * key: the budget hold this measure settles.
 * model: the model the agent ran on, so the step's record can name it.
 * pipeline: the pipeline the step belongs to, when the caller knew it.
 * agent_usd: what the agent cost in dollars, or null when it could not be measured.
 * detection_artifact: the name of the artifact holding the threat-detection scan.
 * tokens: tokens the agent used, absent when the session evidence held none. Never a zero stand-in.
 */
export interface BudgetMeasure {
  readonly schema: "budget-measure/1";
  readonly key: string;
  readonly model: string;
  readonly pipeline?: string;
  readonly agent_usd: number | null;
  readonly detection_artifact: string;
  readonly tokens?: { readonly in: number; readonly out: number; readonly cached?: number };
}

/**
 * The token counts to record for a step, or undefined when none were measured.
 *
 * cost: what the proxy metered, or null when its log was not found.
 */
export function measuredTokens(cost: AwfCost | null): BudgetMeasure["tokens"] | undefined {
  if (cost === null || (cost.tokens.in === 0 && cost.tokens.out === 0)) return undefined;
  return { in: cost.tokens.in, out: cost.tokens.out, ...(cost.tokens.cached > 0 ? { cached: cost.tokens.cached } : {}) };
}

/** Every file under a directory, for an artifact whose layout gh-aw owns. */
function filesUnder(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full));
    else out.push(full);
  }
  return out;
}

/**
 * Totals from a usage file whose exact layout gh-aw owns: every object in it
 * is searched for token counts and AI-credit totals under any of the names
 * gh-aw uses. Credits are cumulative in gh-aw's own records, so the largest
 * is taken; tokens are summed only from per-request records.
 */
export function scanUsage(text: string): { credits: number | null; tokens: { tokensIn: number; tokensOut: number; cacheRead: number; cacheWrite: number } | null } {
  const objects: unknown[] = [];
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      objects.push(JSON.parse(trimmed));
    } catch {
      /* JSONL, read line by line below */
    }
  }
  if (objects.length === 0) {
    for (const line of text.split("\n")) {
      try {
        if (line.trim() !== "") objects.push(JSON.parse(line));
      } catch {
        /* a truncated line */
      }
    }
  }
  let credits: number | null = null;
  const t = { tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheWrite: 0 };
  let sawTokens = false;
  const norm = (k: string): string => k.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
  const visit = (v: unknown, depth: number): void => {
    if (depth > 6 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const nums: Record<string, number> = {};
    for (const [k, x] of Object.entries(o)) if (typeof x === "number" && Number.isFinite(x)) nums[norm(k)] = x;
    for (const k of ["ai_credits", "aic", "total_ai_credits", "cumulative_ai_credits", "ai_credits_total"]) {
      if (nums[k] !== undefined) credits = Math.max(credits ?? 0, nums[k]);
    }
    const inTok = nums["input_tokens"];
    const outTok = nums["output_tokens"];
    if (inTok !== undefined || outTok !== undefined) {
      sawTokens = true;
      t.tokensIn += inTok ?? 0;
      t.tokensOut += outTok ?? 0;
      t.cacheRead += nums["cache_read_input_tokens"] ?? nums["cache_read_tokens"] ?? 0;
      t.cacheWrite += nums["cache_creation_input_tokens"] ?? nums["cache_write_tokens"] ?? nums["cache_creation_tokens"] ?? 0;
      return; // a per-request record: its children are breakdowns of the same tokens
    }
    for (const x of Object.values(o)) visit(x, depth + 1);
  };
  for (const o of objects) visit(o, 0);
  return { credits, tokens: sawTokens ? t : null };
}

/**
 * What threat detection cost, from its uploaded artifact: the proxy's
 * per-request credits, or gh-aw's own cumulative credit total. Null when the
 * artifact holds neither, and the caller then charges its cap.
 */
export function detectionUsd(dir: string, model: string, log: (line: string) => void = () => {}): number | null {
  const files = [...filesUnder(dir)].filter((f) => /detection_usage\.jsonl?$|token[-_]usage\.jsonl$/.test(f));
  // The proxy's per-request log first: it is what the cap was enforced on.
  files.sort((a, b) => Number(/detection_usage/.test(a)) - Number(/detection_usage/.test(b)));
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    const scan = scanUsage(text);
    const metered = text.includes("ai_credits_this_response") ? awfCost(text, model)?.usd ?? null : null;
    const cumulative = scan.credits === null ? null : scan.credits / 100;
    const priced = scan.tokens === null ? null : priceRequest(model, scan.tokens);
    const usd = metered ?? cumulative ?? priced;
    log(`detection usage ${f.slice(dir.length + 1)}: ${usd === null ? "nothing to read" : `$${usd.toFixed(4)}`}`);
    if (usd !== null) return round4(usd);
  }
  log(`no detection usage found under ${dir} (${filesUnder(dir).length} file(s))`);
  return null;
}

/** Threat detection's model and fixed cap, as every role workflow declares it. */
export const DETECTION = { model: "claude-haiku-5-5", capCredits: 50 } as const;

/**
 * Whether a run of this pipeline can start: there must be enough left for a
 * step to do something. A run that could not pay for its first request is not
 * started, so a short budget leaves work queued, not failed.
 */
export function canStart(
  current: BudgetDoc | null,
  limits: BudgetLimits,
  pipeline: string,
  now: string,
): { readonly ok: boolean; readonly reason: string } {
  const doc = rollMonth(current ?? emptyBudget(now), now);
  if (limits.monthlyUsd <= 0) return { ok: false, reason: "the monthly budget is $0" };
  const allowance = allowanceFor(doc, limits, pipeline, DETECTION.capCredits / 100);
  const left = availableUsd(doc, limits, pipeline);
  return allowance <= 0
    ? { ok: false, reason: `$${left.usd.toFixed(2)} is left: ${left.because}` }
    : { ok: true, reason: `$${left.usd.toFixed(2)} is left, and a step would get $${allowance.toFixed(2)}` };
}


/* ----------------------------------------------------------------- verify */

export interface SpendCheck {
  readonly ok: boolean;
  readonly budget_usd: number;
  readonly steps_usd: number;
  readonly difference_usd: number;
}

/**
 * The step record for money charged before 0.8.0 that has none: routing calls
 * and holds settled by the sweep charged the budget and recorded no step. It
 * is written once, by the month's correction, so the two records agree.
 */
export function unrecordedCharge(budget: BudgetDoc, steps: readonly { readonly at: string; readonly cost_usd: number }[], now: string): { readonly path: string; readonly record: Record<string, unknown> } | null {
  const v = verifySpend(budget, steps);
  const gap = round4(v.budget_usd - v.steps_usd);
  if (gap <= 0.01) return null;
  return {
    path: `steps/unrecorded/${budget.month}.json`,
    record: { role: "unrecorded", run_id: "0", attempt: 1, at: now, cost_usd: gap, duration_sec: 0, note: "charged before 0.8.0 without a step record" },
  };
}

/** The work item filed when the two records of spend disagree. */
export function spendMismatchItem(v: SpendCheck, id: string, fingerprint: string, now: string) {
  return {
    schema: "work-item/1" as const, id, created_at: now,
    source: { kind: "review", ref: null, actor: "factory", via: null },
    trigger_class: "self" as const, pipeline: "factory_health" as const,
    title: "The factory's two records of spend disagree",
    body: `budget.json says $${v.budget_usd.toFixed(4)} and steps/ says $${v.steps_usd.toFixed(4)}. They are written by the same command, so a write was lost.`,
    priority: "high" as const, fingerprint, status: "queued" as const, runs: [], pr: null, parent: null, related: [], spec: null,
  };
}

/**
 * Do the two records of the month's spend agree? `budget.json` holds a total
 * per pipeline; `steps/` holds one record per charged step. They are written
 * by the same command, so a difference means one write was lost.
 */
export function verifySpend(budget: BudgetDoc | null, steps: readonly { readonly at: string; readonly cost_usd: number }[], tolerance = 0.01): SpendCheck {
  const month = budget?.month ?? "";
  const budgetUsd = budget === null ? 0 : Object.values(budget.spent_usd).reduce((a, b) => a + b, 0);
  const stepsUsd = steps.filter((s) => month === "" || s.at.startsWith(month)).reduce((a, s) => a + s.cost_usd, 0);
  const diff = Math.abs(round4(budgetUsd) - round4(stepsUsd));
  return { ok: diff <= tolerance, budget_usd: round4(budgetUsd), steps_usd: round4(stepsUsd), difference_usd: round4(diff) };
}
