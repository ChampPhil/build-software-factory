/** A price list older than this many days is flagged (the daily refresh normally keeps it under two). */
export const PRICE_STALE_DAYS = 14;

/** What the dashboard says about the factory's own price list, or null when there is nothing to say. */
export function priceListNotice(fetchedAt: string | undefined | null, now: Date = new Date()): { readonly text: string; readonly stale: boolean } | null {
  if (typeof fetchedAt !== "string") return null;
  const t = Date.parse(fetchedAt);
  if (Number.isNaN(t)) return null;
  const days = Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
  if (days > PRICE_STALE_DAYS) {
    return { stale: true, text: `The price list is ${days} days old, because the daily refresh has not worked. Spend limits use the old prices until it does.` };
  }
  return { stale: false, text: days === 0 ? "Model prices were checked today." : `Model prices were checked ${days} day${days === 1 ? "" : "s"} ago.` };
}
