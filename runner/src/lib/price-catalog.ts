/**
 * The price list for every provider except Claude, and the rules that keep it true over time.
 *
 * A price is read from a public catalog (models.dev, the one OpenCode itself reads for cost). The checked-in copy
 * (model-prices.generated.ts) is only the starting point: every factory refreshes its own copy every day
 * (`bsf prices refresh`, kept in the factory's data ref), and a copy older than PRICE_STALE_DAYS is flagged on the
 * dashboard and in the run's live feed.
 *
 * A catalog is data from the internet that decides how much an agent may spend, so a refresh is never taken on
 * trust: see `checkRefresh`. A model with no price is never run.
 */

import { PRICE_STALE_DAYS } from "@bsf/shared";

/** USD per million tokens. */
export interface CatalogRates { readonly input: number; readonly output: number; readonly cacheRead?: number; readonly cacheWrite?: number }
/** `over` is the prompt size above which `long` prices the whole request. */
export interface CatalogPrice extends CatalogRates { readonly over?: number; readonly long?: CatalogRates }
export type CatalogTable = Readonly<Record<string, Readonly<Record<string, CatalogPrice>>>>;

/** The refreshed copy kept in the data ref as `prices.json`. */
export interface StoredPrices {
  readonly schema: "prices/1";
  /** When the catalog was last read successfully. */
  readonly fetched_at: string;
  readonly source: string;
  readonly providers: CatalogTable;
  /** Models whose new price looked wrong, so the old price was kept. A person reviews these in the next release. */
  readonly held: readonly string[];
}

/** Catalog provider ids the factory can run. A model from anywhere else has no price and is refused. (`anthropic` is read too, to check the Claude prices against.) */
export const CATALOG_PROVIDERS = ["anthropic", "openai", "google", "google-vertex", "azure", "openrouter", "xai", "deepseek", "mistral", "groq", "togetherai", "fireworks-ai", "cerebras", "amazon-bedrock"] as const;

export const CATALOG_URL = "https://models.dev/api.json";
export const CATALOG_SOURCE = "models.dev";

export { PRICE_STALE_DAYS };

const round = (n: number): number => Math.round(n * 1e6) / 1e6;
const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

function ratesOf(c: Record<string, unknown>): CatalogRates | null {
  if (!ok(c["input"]) || !ok(c["output"])) return null;
  return {
    input: round(c["input"]),
    output: round(c["output"]),
    ...(ok(c["cache_read"]) ? { cacheRead: round(c["cache_read"]) } : {}),
    ...(ok(c["cache_write"]) ? { cacheWrite: round(c["cache_write"]) } : {}),
  };
}

/** Reads the catalog's own shape (`{ <provider>: { models: { <id>: { cost } } } }`) into the factory's price table. */
export function buildCatalogTable(api: unknown): CatalogTable {
  const out: Record<string, Record<string, CatalogPrice>> = {};
  if (typeof api !== "object" || api === null) return out;
  for (const p of CATALOG_PROVIDERS) {
    const models = (api as Record<string, { models?: Record<string, { cost?: Record<string, unknown> }> } | undefined>)[p]?.models;
    if (models === undefined || typeof models !== "object" || models === null) continue;
    const row: Record<string, CatalogPrice> = {};
    for (const id of Object.keys(models).sort()) {
      const c = models[id]?.cost;
      if (c === undefined || c === null) continue;
      const base = ratesOf(c);
      if (base === null) continue;
      let entry: CatalogPrice = base;
      const tiers = Array.isArray(c["tiers"]) ? (c["tiers"] as Array<Record<string, unknown>>) : [];
      const tier = tiers.find((t) => (t["tier"] as { type?: string } | undefined)?.type === "context");
      const over200 = c["context_over_200k"] as Record<string, unknown> | undefined;
      if (tier !== undefined) {
        const long = ratesOf(tier);
        const size = (tier["tier"] as { size?: unknown }).size;
        if (long !== null && typeof size === "number") entry = { ...base, over: size, long };
      } else if (over200 !== undefined && over200 !== null) {
        const long = ratesOf(over200);
        if (long !== null) entry = { ...base, over: 200000, long };
      }
      row[id] = entry;
    }
    if (Object.keys(row).length > 0) out[p] = row;
  }
  return out;
}

const count = (t: CatalogTable): number => Object.values(t).reduce((n, m) => n + Object.keys(m).length, 0);

/**
 * Decides what to do with a freshly read catalog, given the list the factory has now.
 *
 * The catalog comes from the internet and sets how much an agent may spend, so a bad read must never make the limits
 * looser:
 *  - A catalog that lost many models (an empty or broken download) is thrown away.
 *  - A model whose price fell by half or more, or to zero, keeps its old price and is named in `held`.
 *  - A model the new catalog no longer lists keeps its old price, so nothing that was priced becomes unpriced.
 * Everything else is taken as it is, so real price changes arrive within a day.
 */
export function checkRefresh(prev: CatalogTable, next: CatalogTable): { readonly table: CatalogTable; readonly held: readonly string[]; readonly problems: readonly string[] } {
  const problems: string[] = [];
  if (count(next) === 0) problems.push("The catalog had no prices.");
  const before = count(prev);
  if (before > 0 && count(next) < before * 0.8) problems.push(`The catalog lists ${count(next)} models, down from ${before}.`);
  for (const [p, models] of Object.entries(prev)) {
    const n = Object.keys(models).length;
    const now = Object.keys(next[p] ?? {}).length;
    if (n >= 10 && now < n * 0.7) problems.push(`The catalog lists ${now} ${p} models, down from ${n}.`);
  }
  if (problems.length > 0) return { table: prev, held: [], problems };

  const held: string[] = [];
  const table: Record<string, Record<string, CatalogPrice>> = {};
  for (const p of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const row: Record<string, CatalogPrice> = { ...(prev[p] ?? {}) };
    for (const [id, price] of Object.entries(next[p] ?? {})) {
      const old = prev[p]?.[id];
      const dropped = old !== undefined && ((old.input > 0 && price.input < old.input * 0.5) || (old.output > 0 && price.output < old.output * 0.5));
      if (dropped) held.push(`${p}/${id}`);
      else row[id] = price;
    }
    table[p] = row;
  }
  return { table, held: held.sort(), problems };
}

/* ------------------------------------------------------ the list in use */

let overlay: StoredPrices | null = null;

/** The refreshed list the runner reads prices from before the checked-in one. Set once at the start of a run. */
export function setPriceOverlay(p: StoredPrices | null): void { overlay = p; }
export function priceOverlay(): CatalogTable | null { return overlay?.providers ?? null; }

export interface PriceFreshness {
  /** When the list in use was read from the catalog. */
  readonly as_of: string;
  readonly age_days: number;
  readonly from: "refresh" | "bundled";
  /** Older than PRICE_STALE_DAYS: the daily refresh has not worked for a while. */
  readonly stale: boolean;
}

/** How old the price list in use is. `bundledBuiltAt` is when the checked-in list was read. */
export function priceFreshness(now: Date, bundledBuiltAt: string): PriceFreshness {
  const useRefresh = overlay !== null && Date.parse(overlay.fetched_at) > Date.parse(bundledBuiltAt);
  const as_of = useRefresh ? overlay!.fetched_at : bundledBuiltAt;
  const age = Math.max(0, (now.getTime() - Date.parse(as_of)) / 86_400_000);
  return { as_of, age_days: Math.floor(age), from: useRefresh ? "refresh" : "bundled", stale: age > PRICE_STALE_DAYS };
}

/** Reads `prices.json` as stored. Anything that is not a well-formed list is ignored, so a bad file never loosens a limit. */
export function parseStoredPrices(doc: unknown): StoredPrices | null {
  if (typeof doc !== "object" || doc === null) return null;
  const d = doc as Partial<StoredPrices>;
  if (d.schema !== "prices/1" || typeof d.fetched_at !== "string" || Number.isNaN(Date.parse(d.fetched_at))) return null;
  if (typeof d.providers !== "object" || d.providers === null) return null;
  for (const models of Object.values(d.providers)) {
    if (typeof models !== "object" || models === null) return null;
    for (const price of Object.values(models)) {
      if (typeof price !== "object" || price === null || !ok(price.input) || !ok(price.output)) return null;
    }
  }
  return { schema: "prices/1", fetched_at: d.fetched_at, source: typeof d.source === "string" ? d.source : CATALOG_SOURCE, providers: d.providers, held: Array.isArray(d.held) ? d.held.filter((h): h is string => typeof h === "string") : [] };
}
