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
