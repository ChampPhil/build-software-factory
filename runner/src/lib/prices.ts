import { MODEL_CATALOG } from "./model-prices.generated.js";
import { priceOverlay, type CatalogPrice, type CatalogRates } from "./price-catalog.js";
/** One request's tokens, as the API and the AWF proxy report them. */
export interface RequestUsage {
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly cacheRead: number;
  /** Cache writes with a five-minute life, or all writes when the split is unknown. */
  readonly cacheWrite: number;
  readonly cacheWrite1h?: number;
}

/**
 * Anthropic documents the one-hour cache write as twice the base input price. The catalog lists only the five-minute
 * write, so this one documented rule is the only Claude figure not read from the catalog.
 */
const CACHE_WRITE_1H_TIMES_INPUT = 2;

/** What one request costs at list price. Null for a model with no listed price. Claude is read from the catalog like every other provider. */
export function priceRequest(model: string, u: RequestUsage): number | null {
  const p = catalogEntry("anthropic", model);
  if (p === null) return null;
  const prompt = u.tokensIn + u.cacheRead + u.cacheWrite + (u.cacheWrite1h ?? 0);
  const r: CatalogRates = p.long !== undefined && p.over !== undefined && prompt > p.over ? p.long : p;
  const cacheRead = r.cacheRead ?? r.input;
  const cacheWrite = r.cacheWrite ?? r.input;
  return (u.tokensIn * r.input + u.tokensOut * r.output + u.cacheRead * cacheRead + u.cacheWrite * cacheWrite + (u.cacheWrite1h ?? 0) * r.input * CACHE_WRITE_1H_TIMES_INPUT) / 1_000_000;
}

/**
 * What a request costs at the dearest Claude price on the list. This is the charge for a Claude model the list does
 * not know, so the cap never counts it as free.
 */
export function priceRequestAtHighestClaudeRate(u: RequestUsage): number | null {
  const ids = new Set([...Object.keys(MODEL_CATALOG["anthropic"] ?? {}), ...Object.keys(priceOverlay()?.["anthropic"] ?? {})]);
  let top: number | null = null;
  for (const id of ids) {
    const c = priceRequest(id, u);
    if (c !== null && (top === null || c > top)) top = c;
  }
  return top;
}

/**
 * Prices for every other provider, from the models.dev catalog (the one OpenCode reads for cost), checked in as
 * model-prices.generated.ts by runner/scripts/build-model-prices.mjs and refreshed daily by `bsf prices refresh`
 * (price-refresh.ts). `provider` is the catalog's own id
 * ("openai", "google", "openrouter", ...). A model the catalog does not list has no price, and the same rule applies
 * as for Claude models: nothing that spends starts on it.
 */
function catalogEntry(provider: string, model: string): CatalogPrice | null {
  // The factory's own refreshed list first (it is newer), then the checked-in one.
  const tables = [priceOverlay()?.[provider], MODEL_CATALOG[provider]].filter((t): t is NonNullable<typeof t> => t !== undefined);
  if (tables.length === 0) return null;
  const bare = model.replace(/^models\//, "");
  const candidates = [bare, bare.replace(/:latest$/, ""), bare.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, "")];
  for (const c of candidates) {
    for (const models of tables) {
      const hit = Object.hasOwn(models, c) ? models[c] : undefined;
      if (hit !== undefined) return hit;
    }
  }
  return null;
}

/** True when the model has a listed price under this catalog provider. */
export function isCatalogModelPriced(provider: string, model: string): boolean {
  return catalogEntry(provider, model) !== null;
}

/**
 * What one request costs at list price, for a catalog provider. `tokensIn` is the prompt tokens that were NOT read
 * from cache, `tokensOut` already includes reasoning/thinking tokens (every vendor bills them at the output rate),
 * so the caller folds a vendor's separate thinking count into `tokensOut` first. Null for an unlisted model.
 */
export function priceCatalogRequest(provider: string, model: string, u: RequestUsage): number | null {
  const p = catalogEntry(provider, model);
  if (p === null) return null;
  const prompt = u.tokensIn + u.cacheRead + u.cacheWrite;
  const r: CatalogRates = p.long !== undefined && p.over !== undefined && prompt > p.over ? p.long : p;
  const cacheRead = r.cacheRead ?? r.input;
  const cacheWrite = r.cacheWrite ?? r.input;
  return (u.tokensIn * r.input + u.tokensOut * r.output + u.cacheRead * cacheRead + (u.cacheWrite + (u.cacheWrite1h ?? 0)) * cacheWrite) / 1_000_000;
}
