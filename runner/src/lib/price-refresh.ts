import type { FactoryStore } from "../state/store.js";
import { buildCatalogTable, CATALOG_SOURCE, CATALOG_URL, checkRefresh, parseStoredPrices, priceFreshness, setPriceOverlay, type CatalogTable, type PriceFreshness, type StoredPrices } from "./price-catalog.js";
import { MODEL_CATALOG, PRICES_BUILT_AT } from "./model-prices.generated.js";

const PRICES_PATH = "prices.json";

/** The newest list the factory has: its own refreshed copy when that is newer than the checked-in one. */
function currentTable(stored: StoredPrices | null): CatalogTable {
  return stored !== null && Date.parse(stored.fetched_at) > Date.parse(PRICES_BUILT_AT) ? stored.providers : MODEL_CATALOG;
}

async function fetchCatalog(): Promise<unknown> {
  const res = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(30_000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

/**
 * Reads the price catalog and keeps this factory's own copy of it current. Runs daily from the schedule.
 * Never throws: when the catalog cannot be reached or looks wrong, the copy stays as it is and the dashboard says
 * how old it is.
 */
export async function refreshPrices(opts: { readonly store: FactoryStore; readonly fetchApi?: () => Promise<unknown>; readonly now?: Date }): Promise<{ readonly status: string }> {
  const now = opts.now ?? new Date();
  try {
    const stored = parseStoredPrices(await opts.store.data.readJson<unknown>(PRICES_PATH));
    const prev = currentTable(stored);
    let api: unknown;
    try {
      api = await (opts.fetchApi ?? fetchCatalog)();
    } catch (err) {
      return { status: `could not read the price catalog (${err instanceof Error ? err.message : String(err)}); keeping the prices from ${(stored?.fetched_at ?? PRICES_BUILT_AT).slice(0, 10)}` };
    }
    const checked = checkRefresh(prev, buildCatalogTable(api));
    if (checked.problems.length > 0) return { status: `the price catalog looked wrong, so it was not used: ${checked.problems.join(" ")}` };
    const next: StoredPrices = { schema: "prices/1", fetched_at: now.toISOString(), source: CATALOG_SOURCE, providers: checked.table, held: checked.held };
    const changed = JSON.stringify(checked.table) !== JSON.stringify(prev);
    await opts.store.data.updateJson<StoredPrices, null>(PRICES_PATH, () => ({ next, result: null }), `prices: refreshed${changed ? "" : " (no changes)"}`);
    return { status: `prices refreshed${changed ? "" : " (no changes)"}${checked.held.length > 0 ? `; kept the old price for ${checked.held.length} model(s) whose new price looked wrong` : ""}` };
  } catch (err) {
    return { status: `could not save the refreshed prices (${err instanceof Error ? err.message : String(err)})` };
  }
}

/** Starts a run on the refreshed list, when there is one. Best effort: without it the checked-in list is used. */
export async function loadStoredPrices(store: FactoryStore, now: Date = new Date()): Promise<PriceFreshness> {
  try {
    const stored = parseStoredPrices(await store.data.readJson<unknown>(PRICES_PATH));
    // A refreshed copy older than the checked-in list (a release carried newer prices) is not used.
    setPriceOverlay(stored !== null && Date.parse(stored.fetched_at) > Date.parse(PRICES_BUILT_AT) ? stored : null);
  } catch {
    setPriceOverlay(null);
  }
  return priceFreshness(now, PRICES_BUILT_AT);
}

/** The plain sentence for a list that is out of date, or null when it is current. */
export function stalePriceNotice(f: PriceFreshness): string | null {
  return f.stale
    ? `The price list is ${f.age_days} days old, because the daily refresh has not worked. Spend limits use the old prices until it does.`
    : null;
}
