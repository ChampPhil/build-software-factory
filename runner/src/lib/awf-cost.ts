import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { priceRequest } from "./prices.js";

/**
 * What a step cost, as the AWF API proxy metered it.
 *
 * The proxy writes one line per model request to `token-usage.jsonl`, with the
 * request's tokens and `ai_credits_this_response` (1 AI credit = $0.01, the
 * unit gh-aw's cap is enforced in). Summing those is the cost: the live meter,
 * the budget, the step record and the run record all read this one number.
 *
 * A line without credits (a model AWF could not price) is priced from its own
 * tokens at list price. Claude Code's own `total_cost_usd` is not used: it
 * disagreed with the proxy by about 8x on Claude Haiku 5.5.
 */
export interface AwfCost {
  readonly usd: number;
  readonly requests: number;
  readonly tokens: { readonly in: number; readonly out: number; readonly cached: number; readonly cacheWrite: number };
}

export const USD_PER_CREDIT = 0.01;

/** Where the proxy writes its log inside an agent job. */
export const AWF_USAGE_LOG = "/tmp/gh-aw/sandbox/firewall/logs/api-proxy-logs/token-usage.jsonl";

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const round8 = (n: number): number => Math.round(n * 100_000_000) / 100_000_000;

/** The cost of a proxy usage log, or null when it holds no request. */
export function awfCost(text: string, fallbackModel?: string): AwfCost | null {
  let usd = 0;
  let requests = 0;
  const t = { in: 0, out: 0, cached: 0, cacheWrite: 0 };
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // the last line of a log still being written
    }
    const tokensIn = num(o["input_tokens"]);
    const tokensOut = num(o["output_tokens"]);
    const cacheRead = num(o["cache_read_tokens"] ?? o["cache_read_input_tokens"]);
    const cacheWrite = num(o["cache_write_tokens"] ?? o["cache_creation_input_tokens"]);
    const credits = o["ai_credits_this_response"];
    if (typeof credits !== "number" && tokensIn + tokensOut + cacheRead + cacheWrite === 0) continue;
    requests += 1;
    t.in += tokensIn;
    t.out += tokensOut;
    t.cached += cacheRead;
    t.cacheWrite += cacheWrite;
    if (typeof credits === "number" && Number.isFinite(credits)) usd += credits * USD_PER_CREDIT;
    else {
      const model = typeof o["model"] === "string" ? o["model"] : fallbackModel;
      usd += (model === undefined ? null : priceRequest(model, { tokensIn, tokensOut, cacheRead, cacheWrite })) ?? 0;
    }
  }
  return requests === 0 ? null : { usd: round8(usd), requests, tokens: t };
}

/** The first proxy log found among the given directories, then the job's own. */
export function readAwfCost(dirs: readonly string[], fallbackModel?: string, log: string = AWF_USAGE_LOG): AwfCost | null {
  const files = [log, ...dirs.flatMap((d) => [join(d, "token-usage.jsonl"), join(d, "token_usage.jsonl")])];
  for (const f of files) {
    if (!existsSync(f)) continue;
    const c = awfCost(readFileSync(f, "utf8"), fallbackModel);
    if (c !== null) return c;
  }
  return null;
}
