import { MODEL_CATALOG } from "./model-prices.generated.js";
import { priceOverlay, type CatalogPrice, type CatalogRates } from "./price-catalog.js";
/**
 * Anthropic list prices, USD per million tokens, and each model's limits.
 *
 * Source: platform.claude.com/docs/en/about-claude/pricing, read 2026-12-04.
 * They price a request from its usage, the same way the AWF proxy does: a
 * model with a long-prompt tier (Claude Haiku 5.5 above 100,000 prompt
 * tokens, counting cache reads and writes) charges that whole request,
 * output included, at the higher row.
 *
 * A model missing here cannot be priced, so nothing that spends starts on it.
 */
export interface Rates {
  readonly input: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly cacheRead: number;
  readonly output: number;
}

export interface ModelPrice extends Rates {
  /** Above this many prompt tokens, `long` applies to the whole request. */
  readonly longOver?: number;
  readonly long?: Rates;
  readonly contextTokens: number;
  readonly maxOutputTokens: number;
}

const rates = (input: number, cacheWrite5m: number, cacheWrite1h: number, cacheRead: number, output: number): Rates =>
  ({ input, cacheWrite5m, cacheWrite1h, cacheRead, output });
const LIMITS = { contextTokens: 1_000_000, maxOutputTokens: 128_000 } as const;

export const PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-opus-5-5": { ...rates(4, 5, 8, 0.2, 20), ...LIMITS },
  "claude-sonnet-5-5": { ...rates(2, 2.5, 4, 0.1, 10), ...LIMITS },
  "claude-haiku-5-5": { ...rates(0.1, 0.125, 0.2, 0.01, 0.5), longOver: 100_000, long: rates(0.5, 0.625, 1, 0.05, 2.5), ...LIMITS },
  "claude-opus-5": { ...rates(5, 6.25, 10, 0.5, 25), ...LIMITS },
  "claude-sonnet-5": { ...rates(2, 2.5, 4, 0.2, 10), ...LIMITS },
};

/**
 * Where the Claude prices above differ from the catalog's, in plain words. Empty when they agree. The Claude prices
 * are typed in (they also carry the one-hour cache write and the model's limits, which no catalog has), so this is
 * what keeps them honest: the weekly refresh prints it, and a test fails on it.
 */
export function claudePriceDrift(): readonly string[] {
  const cat = MODEL_CATALOG["anthropic"] ?? {};
  const out: string[] = [];
  for (const [id, p] of Object.entries(PRICES)) {
    const c = cat[id];
    if (c === undefined) { out.push(`${id} is not in the price catalog`); continue; }
    const pairs: ReadonlyArray<readonly [string, number, number | undefined]> = [
      ["input", p.input, c.input], ["output", p.output, c.output], ["cache read", p.cacheRead, c.cacheRead], ["cache write", p.cacheWrite5m, c.cacheWrite],
    ];
    for (const [what, ours, theirs] of pairs) if (theirs !== undefined && ours !== theirs) out.push(`${id} ${what}: ${ours} here, ${theirs} in the catalog`);
    if ((p.longOver ?? 0) !== (c.over ?? 0)) out.push(`${id}: the long-prompt tier differs`);
  }
  return out;
}

/**
 * What Claude Code lets one request carry, as every role workflow configures
 * it: CLAUDE_CODE_DISABLE_1M_CONTEXT keeps the window at 200k, and
 * CLAUDE_CODE_MAX_OUTPUT_TOKENS caps output at 32k. A request past the credit
 * cap still goes through, so these also bound how far a step can overshoot.
 */
export const HARNESS_LIMITS = { contextTokens: 250_000, maxOutputTokens: 32_000 } as const;

/** One request's tokens, as the API and the AWF proxy report them. */
export interface RequestUsage {
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly cacheRead: number;
  /** Cache writes with a five-minute life, or all writes when the split is unknown. */
  readonly cacheWrite: number;
  readonly cacheWrite1h?: number;
}

/** What one request costs at list price. Null for a model with no listed price. */
export function priceRequest(model: string, u: RequestUsage): number | null {
  const p = PRICES[model];
  if (p === undefined) return null;
  const prompt = u.tokensIn + u.cacheRead + u.cacheWrite + (u.cacheWrite1h ?? 0);
  const r: Rates = p.long !== undefined && p.longOver !== undefined && prompt > p.longOver ? p.long : p;
  return (u.tokensIn * r.input + u.tokensOut * r.output + u.cacheRead * r.cacheRead + u.cacheWrite * r.cacheWrite5m + (u.cacheWrite1h ?? 0) * r.cacheWrite1h) / 1_000_000;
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
