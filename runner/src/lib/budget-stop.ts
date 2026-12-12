import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAwfCost, USD_PER_CREDIT } from "./awf-cost.js";

/**
 * A step that the AWF API proxy stopped at its AI-credit cap.
 *
 * The proxy refuses the next request with HTTP 403, Claude Code calls that
 * `authentication_failed` ("Failed to authenticate. API Error: 403 Maximum AI
 * credits exceeded (2.400780 / 2)."), and gh-aw's harness then ends the agent
 * with exit 0, "budget control, not an error". So the job succeeds, with
 * whatever the agent had done so far. Only the proxy's own words tell it apart
 * from an agent that finished or a credential that is wrong.
 *
 * Forms read, from gh-aw v1.3.1 (github/gh-aw-actions@dfe97a19):
 * `setup/js/claude_harness.cjs` logs "AWF API proxy rejected the request with
 * HTTP 403 max-AI-credits (used/max)"; `setup/js/ai_credits_context.cjs`
 * matches "403 Maximum AI credits exceeded (used / max)"; and the agent job's
 * `agent-errors.jsonl` carries the category `max_ai_credits_exceeded`.
 */
export interface BudgetStop {
  /** What the proxy had metered when it refused, in dollars; null when unreadable. */
  readonly spent_usd: number | null;
  /** The step's cap, in dollars; null when unreadable. */
  readonly cap_usd: number | null;
}

const NUM = String.raw`(\d+(?:\.\d+)?)`;
const HARNESS = new RegExp(String.raw`^\[claude-harness\] .*?AWF API proxy rejected the request with HTTP 403 max-AI-credits \(${NUM}\s*\/\s*${NUM}\)`, "m");
const REFUSAL = new RegExp(String.raw`^(?:Failed to authenticate\.\s*)?(?:API Error:\s*)?(?:403\s+)?Maximum AI credits exceeded(?:\s*\(${NUM}\s*\/\s*${NUM}\))?\.?$`, "i");

const round6 = (n: number): number => Math.round(n * 1_000_000) / 1_000_000;
const fromCredits = (used: string | undefined, max: string | undefined): BudgetStop => ({
  spent_usd: used === undefined ? null : round6(Number(used) * USD_PER_CREDIT),
  cap_usd: max === undefined ? null : round6(Number(max) * USD_PER_CREDIT),
});

/** Whether a text is the proxy's budget refusal as Claude Code repeats it, and its numbers. */
export function budgetRefusal(text: string): BudgetStop | null {
  const m = REFUSAL.exec(text.trim());
  return m === null ? null : fromCredits(m[1], m[2]);
}

function records(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    if (!line.trimStart().startsWith("{")) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      /* a line cut short */
    }
  }
  return out;
}

/**
 * The budget stop in an agent job's logs, or null. Only the harness's own
 * line, the engine's own final error record and gh-aw's classification count:
 * words an agent wrote or read inside a message do not.
 *
 * @param logs.stdio - `agent-stdio.log`
 * @param logs.errors - `agent-errors.jsonl`
 */
export function budgetStopFrom(logs: { readonly stdio?: string; readonly errors?: string }): BudgetStop | null {
  const harness = HARNESS.exec(logs.stdio ?? "");
  if (harness !== null) return fromCredits(harness[1], harness[2]);
  for (const r of records(logs.stdio ?? "")) {
    if (r["type"] !== "result" || r["is_error"] !== true || r["api_error_status"] !== 403 || typeof r["result"] !== "string") continue;
    const refused = budgetRefusal(r["result"]);
    if (refused !== null) return refused;
  }
  const classified = records(logs.errors ?? "").some((r) => {
    const categories = (r["data"] as { categories?: unknown } | undefined)?.categories;
    return Array.isArray(categories) && categories.includes("max_ai_credits_exceeded");
  });
  return classified ? { spent_usd: null, cap_usd: null } : null;
}

/** Where gh-aw leaves its logs in an agent job. */
export const AGENT_LOG_DIR = "/tmp/gh-aw";

/**
 * The budget stop of the agent job this runs in, or of the logs in a directory.
 * Numbers the logs do not give come from the step's allowance and the proxy's
 * metering.
 */
export function readBudgetStop(dir: string = process.env["BSF_AGENT_LOG_DIR"] ?? AGENT_LOG_DIR): BudgetStop | null {
  const read = (name: string): string => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
  const stop = budgetStopFrom({ stdio: read("agent-stdio.log"), errors: read("agent-errors.jsonl") });
  if (stop === null) return null;
  const allowance = Number(process.env["BSF_ALLOWANCE_CREDITS"] ?? "");
  return {
    spent_usd: stop.spent_usd ?? readAwfCost([dir])?.usd ?? null,
    cap_usd: stop.cap_usd ?? (allowance > 0 ? round6(allowance * USD_PER_CREDIT) : null),
  };
}

/** Dollars to a tenth of a cent, with at least cents. */
export function dollars(n: number | null): string {
  return n === null ? "an unread amount" : `$${n.toFixed(4).replace(/0{1,2}$/, "")}`;
}

export const BUDGET_REASON = "stopped on budget";

/**
 * What to change when a step ran out. A step is given whatever is left of the
 * month's money, up to `limits.max_step_usd` if that is set lower. So the fix
 * is more money for the month (or, for product work waiting on a person, a
 * higher hard-stop percentage) or a higher `limits.max_step_usd`.
 */
export const BUDGET_REMEDY =
  "Give the factory more money: raise `budget.monthly_usd` in `.factory/definition/factory.yaml`, or raise `limits.max_step_usd` if that is what capped this step. Product work and conflict resolution may spend past the plain budget up to `budget.product_work_hard_stop_pct` of it, since that is work a person is waiting on; raise that percentage if it is this kind of work that stopped. Then comment `/retry` — the same branch and pull request continue from where they stopped.";

/** One sentence: which step stopped, what it spent, and its cap. */
export function budgetReason(role: string, stop: BudgetStop): string {
  return `${BUDGET_REASON}: the ${role} step spent ${dollars(stop.spent_usd)} and reached its cap of ${dollars(stop.cap_usd)}, so it did not finish`;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The comment for the issue or pull request of work that stopped on budget. */
export function budgetComment(reason: string, pr: number | null): string {
  const unfinished =
    pr === null
      ? "Nothing from this step counts as done."
      : `PR #${pr} holds **unfinished** work: it is not ready for review and the factory will not merge it.`;
  return [
    `**The factory stopped on budget.** ${capital(reason)}.`,
    "",
    `${unfinished} It was not retried, because another try under the same cap would stop the same way.`,
    "",
    `What to change: ${BUDGET_REMEDY}.`,
  ].join("\n");
}

/** The line `factory/gates` carries when the verifier stopped on budget, which is never a pass. */
export function budgetGateLine(stop: BudgetStop): string {
  return `agent: ${budgetReason("verifier", stop)}`;
}

/** The verifier's budget stop as a gates summary tells it, or null. */
export function budgetGateReason(summary: string | null | undefined): string | null {
  const line = (summary ?? "").split("\n").map((l) => l.trim()).find((l) => l.startsWith(`agent: ${BUDGET_REASON}`));
  return line === undefined ? null : line.slice("agent: ".length);
}

/** A verifier that was stopped cannot have passed the change: a `pass` it wrote becomes `could_not_verify`. */
export function withdrawPass(reportDir: string): boolean {
  const file = join(reportDir, "report.json");
  if (!existsSync(file)) return false;
  try {
    const report = JSON.parse(readFileSync(file, "utf8")) as { verdict?: string };
    if (report.verdict !== "pass") return false;
    writeFileSync(file, `${JSON.stringify({ ...report, verdict: "could_not_verify" }, null, 2)}\n`);
    return true;
  } catch {
    return false; // an unreadable report is no verdict
  }
}
