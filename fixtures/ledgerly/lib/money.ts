/**
 * Format an amount in cents for display. Money is always integer cents.
 *
 * cents: the amount.
 * currency: ISO code, lower or upper case.
 */
export function formatMoney(cents: number, currency = "usd"): string {
  if (!Number.isInteger(cents)) throw new Error(`amount must be integer cents, got ${cents}`);
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
}

/**
 * Sum amounts in cents without floating point drift.
 *
 * amounts: integer cents.
 */
export function sumCents(amounts: readonly number[]): number {
  return amounts.reduce((total, n) => total + n, 0);
}
