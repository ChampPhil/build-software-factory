import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { readAwfCost } from "../lib/awf-cost.js";
import { priceRequest } from "../lib/prices.js";
import { readSessionUsage } from "../lib/session.js";
import type { Harness } from "../lib/types.js";
import { join, dirname } from "node:path";

/**
 * `bsf step-report` — writes one role's step report (doc 09).
 *
 * This runs in the role workflow's `post-steps`, after the agent has finished,
 * and asks in order:
 *
 * 1. **The API proxy's log**, `token-usage.jsonl`: the metering the step's
 *    credit cap was enforced on, and the one cost the factory records.
 * 2. **Tokens from the session evidence**, priced at list price, when the
 *    proxy's log is missing.
 * 3. **Nothing** — `cost_source: "unknown"`.
 *
 * A harness's own dollar figure is never used: it disagreed with the proxy by
 * about 8x. And absence is not zero: a cost invented here would quietly raise
 * what the factory may spend.
 */

/** The harnesses the schemas name (schema/_common.json). */
export type { Harness } from "../lib/types.js";

export interface StepReportInput {
  readonly harness: Harness;
  readonly role: string;
  readonly model: string;
  readonly exit: "ok" | "failed" | "timeout" | "cancelled";
  readonly durationSec: number;
  readonly filesChanged: readonly string[];
  readonly transcript: string;
  /** The harness's own usage file (memex's output), when it wrote one. */
  readonly usagePath?: string;
  /** Where gh-aw left its session evidence in this job. */
  readonly sessionDirs?: readonly string[];
  /** The proxy's log, when it is not at its usual place. */
  readonly proxyLog?: string;
}

export interface StepReport {
  readonly schema: "step-report/1";
  readonly harness: Harness;
  readonly role: string;
  readonly model: string;
  readonly exit: string;
  readonly duration_sec: number;
  readonly tokens: { readonly in: number; readonly out: number };
  readonly cost_usd: number;
  readonly cost_source: "proxy" | "price_table" | "unknown";
  /** Which evidence the numbers came from, for diagnosing a missing cost. */
  readonly usage_source?: "proxy_log" | "agent_session" | "token_usage" | "harness_log";
  readonly files_changed: readonly string[];
  readonly transcript: string;
}

interface Usage {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number };
}

/** Read whichever of the harnesses' usage shapes is present. */
export function readUsage(path: string): { tokensIn: number; tokensOut: number } | null {
  if (!existsSync(path)) return null;
  let doc: Usage;
  try {
    doc = JSON.parse(readFileSync(path, "utf8")) as Usage;
  } catch {
    return null;
  }
  const tokensIn = doc.input_tokens ?? doc.usage?.input_tokens ?? 0;
  const tokensOut = doc.output_tokens ?? doc.usage?.output_tokens ?? 0;
  if (tokensIn === 0 && tokensOut === 0) return null;
  return { tokensIn, tokensOut };
}

export function buildStepReport(input: StepReportInput): StepReport {
  const proxy = readAwfCost(input.sessionDirs ?? [], input.model, input.proxyLog);
  // gh-aw's session evidence next, the harness's own log last.
  const session = proxy !== null || input.sessionDirs === undefined ? null : readSessionUsage(input.sessionDirs);
  const harnessLog = proxy !== null || input.usagePath === undefined ? null : readUsage(input.usagePath);

  const usage: { tokensIn: number; tokensOut: number; cacheRead: number; cacheWrite: number; from: StepReport["usage_source"] } | null =
    proxy !== null
      ? { tokensIn: proxy.tokens.in, tokensOut: proxy.tokens.out, cacheRead: proxy.tokens.cached, cacheWrite: proxy.tokens.cacheWrite, from: "proxy_log" }
      : session !== null
        ? { tokensIn: session.tokensIn, tokensOut: session.tokensOut, cacheRead: session.cacheRead, cacheWrite: session.cacheWrite, from: session.from }
        : harnessLog !== null
          ? { tokensIn: harnessLog.tokensIn, tokensOut: harnessLog.tokensOut, cacheRead: 0, cacheWrite: 0, from: "harness_log" }
          : null;

  let cost = proxy === null ? 0 : round4(proxy.usd);
  let source: StepReport["cost_source"] = proxy === null ? "unknown" : "proxy";
  const priced = proxy === null && usage !== null ? priceRequest(input.model, usage) : null;
  if (priced !== null) {
    cost = round4(priced);
    source = "price_table";
  }

  return {
    schema: "step-report/1",
    harness: input.harness,
    role: input.role,
    model: input.model,
    exit: input.exit,
    duration_sec: Math.max(0, Math.round(input.durationSec)),
    tokens: { in: usage?.tokensIn ?? 0, out: usage?.tokensOut ?? 0 },
    cost_usd: cost,
    cost_source: source,
    ...(usage?.from === undefined ? {} : { usage_source: usage.from }),
    files_changed: [...input.filesChanged],
    transcript: input.transcript,
  };
}

/** Write it where the role workflow's upload step expects it. */
export function writeStepReport(path: string, report: StepReport): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** Files the agent changed, from git, so a role cannot under-report its diff. */
export function changedFilesFromGit(root: string): readonly string[] {
  try {
    const out = execFileSync("git", ["status", "--porcelain=v1"], { cwd: root, encoding: "utf8" });
    return out
      .split("\n")
      .map((l) => l.slice(3).trim())
      .filter((l) => l !== "")
      .map((l) => (l.includes(" -> ") ? l.split(" -> ")[1]! : l));
  } catch {
    return [];
  }
}

/** The path the role workflow uploads from. */
export const stepReportFile = (dir: string, role: string): string => join(dir, `${role}.json`);
