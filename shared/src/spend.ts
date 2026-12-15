/**
 * What the factory spent: one list of settled charges, summed one way.
 *
 * A charge is a step record (`steps/<run>/<role>-<attempt>.json`), written
 * once when the budget settles it. Every number about money is this sum over
 * a stated window, so two pages can only differ by the window they say.
 */

export interface Charge {
  readonly at: string;
  readonly cost_usd: number;
}

/** A span of time, from (inclusive) to (exclusive), with the words that name it. */
export interface Window {
  readonly from: string;
  readonly to: string;
  readonly words: string;
}

/** The calendar month an ISO time falls in, as the budget counts it. */
export function monthWindow(month: string): Window {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const from = new Date(Date.UTC(y, m - 1, 1)).toISOString();
  const to = new Date(Date.UTC(y, m, 1)).toISOString();
  const words = new Date(from).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return { from, to, words };
}

/** The last `days` days up to `now`. */
export function daysWindow(now: string, days: number): Window {
  const to = new Date(Date.parse(now) + 1).toISOString();
  return { from: new Date(Date.parse(now) - days * 86_400_000).toISOString(), to, words: `the last ${days} days` };
}

/** The sum of the charges inside the window, in whole cents. */
export function spentIn(charges: readonly Charge[], w: Window): number {
  const from = Date.parse(w.from);
  const to = Date.parse(w.to);
  const total = charges.reduce((n, c) => {
    const t = Date.parse(c.at);
    return t >= from && t < to ? n + (c.cost_usd ?? 0) : n;
  }, 0);
  return Math.round(total * 100) / 100;
}

export interface BudgetInput {
  readonly monthlyCapUsd: number;
  readonly monthlySpentUsd: number;
  readonly perItemCapUsd: number;
  readonly itemSpentUsd: number;
  readonly hardStopPct: number;
  readonly pipeline: string;
  readonly stepCapUsd?: number;
}

/**
 * Remaining spend allowance in USD for the current step.
 * Product work and conflict rebuilds may use up to `hardStopPct` (default 110%)
 * of the monthly cap so an active fix does not stop right before finishing.
 */
export function budgetAllowance(b: BudgetInput): number {
  const mult = b.pipeline === "product_work" || b.pipeline === "conflict" ? b.hardStopPct / 100 : 1;
  const monthlyRemaining = Math.max(0, b.monthlyCapUsd * mult - b.monthlySpentUsd);
  const itemRemaining = Math.max(0, b.perItemCapUsd - b.itemSpentUsd);
  const raw = Math.min(monthlyRemaining, itemRemaining, b.stepCapUsd ?? Number.POSITIVE_INFINITY);
  return Math.round(raw * 100) / 100;
}
