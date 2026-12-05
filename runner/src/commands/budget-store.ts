import type { GitHub } from "../lib/github.js";
import { FactoryStore } from "../lib/store.js";
import {
  BUDGET_PATH,
  reserve,
  settle,
  type BudgetDoc,
  type BudgetLimits,
  type BudgetMeasure,
  type ReserveOutcome,
  type ReserveRequest,
  type SettleInput,
} from "./budget.js";
import { advanceLiveForActionsRun, advanceLiveFromSteps, parseBudgetKey, type StepRecord } from "./run-lifecycle.js";

/**
 * The budget record on the data ref: holding an allowance before a step and
 * charging what it spent after. Every agent step goes through these two, the
 * pipeline's roles and the conversation alike, so the budget and the step
 * records cannot disagree.
 */

const budgetOf = (raw: BudgetDoc | null): BudgetDoc | null => (raw !== null && raw.schema === "budget/2" ? raw : null);

export async function holdStep(gh: GitHub, req: ReserveRequest, limits: BudgetLimits, now: string): Promise<ReserveOutcome> {
  return new FactoryStore(gh).data.updateJson<BudgetDoc, ReserveOutcome>(
    BUDGET_PATH,
    (current) => {
      const base = budgetOf(current);
      const r = reserve(base, req, limits, now);
      // A refusal is written too: it records the key under `refused`.
      return { next: r.doc !== base ? r.doc : null, result: r };
    },
    `budget: reserve ${req.key}`,
  );
}

export interface ChargeInput extends SettleInput {
  readonly model?: string | undefined;
  readonly tokens?: BudgetMeasure["tokens"] | undefined;
  readonly now: string;
  /** Minutes GitHub billed for the step's job, when they can be read. */
  readonly billedMinutes?: (run: string) => Promise<number | null>;
}

export async function chargeStep(gh: GitHub, input: ChargeInput): Promise<{ readonly chargedUsd: number; readonly reason: string }> {
  const store = new FactoryStore(gh);
  const { key, now } = input;
  let heldSince: string | null = null;
  const r = await store.data.updateJson<BudgetDoc, ReturnType<typeof settle>>(
    BUDGET_PATH,
    (current) => {
      const base = budgetOf(current);
      heldSince = base?.inflight.find((f) => f.key === key)?.started_at ?? null;
      const out = settle(base, input, now);
      return { next: out.doc === base || (base !== null && base.settled.includes(key)) ? null : out.doc, result: out };
    },
    `budget: settle ${key}`,
  );
  // The same call that charged the budget records the step, so the two cannot
  // disagree about what a run cost.
  const parsed = parseBudgetKey(key);
  if (parsed !== null && r.chargedUsd > 0) {
    const started = heldSince === null ? Date.parse(now) : Date.parse(heldSince);
    const billed = input.billedMinutes === undefined ? null : await input.billedMinutes(parsed.run);
    const record: StepRecord = {
      role: parsed.role,
      run_id: parsed.run,
      attempt: parsed.attempt,
      at: now,
      cost_usd: r.chargedUsd,
      duration_sec: Math.max(0, Math.round((Date.parse(now) - started) / 1000)),
      ...(billed === null ? {} : { billed_minutes: billed }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.tokens === undefined ? {} : { tokens: input.tokens }),
    };
    await store.put([{ path: `steps/${parsed.run}/${parsed.role}-${parsed.attempt}.json`, content: `${JSON.stringify(record, null, 2)}\n` }], `steps: ${key}`);
    await advanceLiveFromSteps(gh, parsed.run).catch(() => undefined);
    await advanceLiveForActionsRun(gh, parsed.run, parsed.role, r.chargedUsd).catch(() => undefined);
  }
  return { chargedUsd: r.chargedUsd, reason: r.reason };
}
