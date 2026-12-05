import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { awfCost } from "../lib/awf-cost.js";
import type { BudgetDoc } from "./budget.js";
import { parseBudgetKey } from "./run-lifecycle.js";

/**
 * Corrects this month's charges to what the AWF proxy metered.
 *
 * Before 0.8.0 a step was charged the larger of Claude Code's own figure and
 * a list price at the dearest tier, which overcharged Claude Haiku 5.5 steps
 * about eight times. The proxy's record of every request is still in each
 * run's `…-usage` artifact, so the right figure can be read back. Nothing is
 * estimated: a step whose artifact is gone, or cannot be matched to it by its
 * exact token counts, keeps the charge it has.
 */

export interface StepOnRef {
  readonly path: string;
  readonly role: string;
  readonly run_id: string;
  readonly attempt: number;
  readonly at: string;
  readonly cost_usd: number;
  readonly model?: string;
  readonly tokens?: { readonly in: number; readonly out: number; readonly cached?: number };
}

/** What one usage artifact says one step spent. */
export interface MeteredStep {
  readonly usd: number;
  readonly tokens: { readonly in: number; readonly out: number; readonly cached: number };
}

/** Reads an unpacked `…-usage` artifact: the agent's log, plus its threat detection's. */
export function meteredFrom(dir: string, model?: string): MeteredStep | null {
  const read = (part: string) => {
    const file = join(dir, part, "token_usage.jsonl");
    return existsSync(file) ? awfCost(readFileSync(file, "utf8"), model) : null;
  };
  const agent = read("agent");
  if (agent === null) return null;
  return { usd: Math.round((agent.usd + (read("detection")?.usd ?? 0)) * 10_000) / 10_000, tokens: agent.tokens };
}

export interface Correction {
  readonly path: string;
  readonly key: string;
  readonly from: number;
  readonly to: number;
}

/** The corrections this month's steps need, matching each step to the artifact with its exact token counts. */
export async function corrections(
  steps: readonly StepOnRef[],
  month: string,
  meteredRuns: (run: string) => Promise<readonly MeteredStep[]>,
): Promise<{ readonly changes: readonly Correction[]; readonly unmatched: readonly string[] }> {
  const changes: Correction[] = [];
  const unmatched: string[] = [];
  const byRun = new Map<string, StepOnRef[]>();
  for (const s of steps) if (s.at.startsWith(month)) byRun.set(s.run_id, [...(byRun.get(s.run_id) ?? []), s]);
  for (const [run, inRun] of byRun) {
    const free = [...(await meteredRuns(run))];
    for (const s of inRun) {
      const key = `${s.run_id}-${s.attempt}-${s.role}`;
      const i = s.tokens === undefined ? -1 : free.findIndex((m) => m.tokens.in === s.tokens!.in && m.tokens.out === s.tokens!.out && m.tokens.cached === (s.tokens!.cached ?? 0));
      if (i < 0) {
        unmatched.push(key);
        continue;
      }
      const [m] = free.splice(i, 1);
      if (Math.abs(m!.usd - s.cost_usd) >= 0.0001) changes.push({ path: s.path, key, from: s.cost_usd, to: m!.usd });
    }
  }
  return { changes, unmatched };
}

/** The month's totals with the corrections applied, each to the pipeline that paid. */
export function correctedBudget(doc: BudgetDoc, changes: readonly Correction[], pipelineOf: (key: string) => string | null, now: string): BudgetDoc {
  const spent: Record<string, number> = { ...doc.spent_usd };
  for (const c of changes) {
    const said = pipelineOf(c.key);
    // A step whose pipeline is not known is taken from the largest total, so
    // the month's total stays right; its role is in the key either way.
    const largest = Object.entries(spent).sort((a, b) => b[1] - a[1])[0]?.[0];
    const pipeline = said !== null && spent[said] !== undefined ? said : largest;
    if (pipeline === undefined || parseBudgetKey(c.key) === null) continue;
    spent[pipeline] = Math.max(0, Math.round((spent[pipeline]! + c.to - c.from) * 10_000) / 10_000);
  }
  return { ...doc, spent_usd: spent, updated_at: now };
}

/** Written once the month has been corrected, in the same commit as the corrections. */
export const rederivedPath = (month: string): string => `rederived/${month}.json`;
