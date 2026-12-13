import { setTimeout as wait } from "node:timers/promises";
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

export async function acquireStep(
  gh: GitHub,
  req: ReserveRequest,
  limits: BudgetLimits,
  started: string,
  onWait?: (message: string) => Promise<void>,
): Promise<ReserveOutcome> {
  const deadline = Date.now() + 30 * 60_000;
  let nextNotice = 0;
  let now = started;
  for (;;) {
    const result = await new FactoryStore(gh).data.updateJson<BudgetDoc, ReserveOutcome>(
      BUDGET_PATH,
      (current) => {
        const base = budgetOf(current);
        const outcome = reserve(base, req, limits, now);
        return { next: outcome.doc !== base ? outcome.doc : null, result: outcome };
      },
      `budget: start ${req.key}`,
    );
    if (result.ok || result.busy !== true || Date.now() >= deadline) return result;
    if (Date.now() >= nextNotice && onWait !== undefined) {
      nextNotice = Date.now() + 60_000;
      await onWait(result.reason);
    }
    await wait(15_000);
    now = new Date().toISOString();
  }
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
  const parsed = parseBudgetKey(key);
  const billed = parsed === null || input.billedMinutes === undefined ? null : await input.billedMinutes(parsed.run);
  // The charge and the step record are one commit, checked after it lands and
  // made again if GitHub drops it, so the two cannot disagree about what a run
  // cost. As two writes the record was lost whenever another writer landed
  // over it, and the budget then held money no step accounted for.
  const r = await store.data.updateAll<ReturnType<typeof settle>>(async () => {
    const base = budgetOf(await store.data.readJson<BudgetDoc>(BUDGET_PATH));
    const out = settle(base, input, now);
    if (out.doc === base || (base !== null && base.settled.includes(key))) return { changes: null, result: out };
    const changes = [{ path: BUDGET_PATH, content: `${JSON.stringify(out.doc, null, 2)}\n` }];
    if (parsed !== null && out.chargedUsd > 0) {
      const heldSince = base?.inflight.find((f) => f.key === key)?.started_at;
      const record: StepRecord = {
        role: parsed.role,
        run_id: parsed.run,
        attempt: parsed.attempt,
        at: now,
        cost_usd: out.chargedUsd,
        duration_sec: Math.max(0, Math.round((Date.parse(now) - Date.parse(heldSince ?? now)) / 1000)),
        ...(billed === null ? {} : { billed_minutes: billed }),
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.tokens === undefined ? {} : { tokens: input.tokens }),
      };
      changes.push({ path: `steps/${parsed.run}/${parsed.role}-${parsed.attempt}.json`, content: `${JSON.stringify(record, null, 2)}\n` });
    }
    return { changes, result: out };
  }, `budget: settle ${key}`);
  if (parsed !== null && r.chargedUsd > 0) {
    await advanceLiveFromSteps(gh, parsed.run).catch(() => undefined);
    await advanceLiveForActionsRun(gh, parsed.run, parsed.role, r.chargedUsd).catch(() => undefined);
  }
  return { chargedUsd: r.chargedUsd, reason: r.reason };
}
