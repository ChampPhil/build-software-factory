import { describe, it, expect } from "vitest";
import { assertValid } from "../src/lib/schema.js";
import {
  reserve, settle, sweepStale, used, creditsToUsd, emptyBudget, canStart, spendMismatchItem, unrecordedCharge, verifySpend,
  type BudgetDoc, type BudgetLimits, type ReserveRequest,
} from "../src/commands/budget.js";
import { priceRequest } from "../src/lib/prices.js";
import { awfCost } from "../src/lib/awf-cost.js";
import { DataRefStore } from "../src/lib/dataref.js";
import type { GitHub } from "../src/lib/github.js";

const NOW = "2026-11-21T20:00:00.000Z";
const LIMITS: BudgetLimits = {
  monthlyUsd: 35,
  productHardStopPct: 110,
};
/** Product work's hard-stop grace, in dollars: the real ceiling for that pipeline. */
const HARD_STOP = (LIMITS.monthlyUsd * LIMITS.productHardStopPct) / 100;

const step = (over: Partial<ReserveRequest> = {}): ReserveRequest => ({
  key: "run1-1-builder-1",
  pipeline: "product_work",
  role: "builder",
  model: "claude-sonnet-5-5",
  detectionCapCredits: 50,
  ...over,
});

const okDoc = (r: ReturnType<typeof reserve>): BudgetDoc => {
  if (!r.ok) throw new Error(r.reason);
  return r.doc;
};

describe("prices", () => {
  it("reproduce the proxy's metering of a real request, five-minute cache write and all", () => {
    // go-cli run 44946845429: 23,243 tokens written to the 5-minute cache,
    // 2 uncached input and 267 out; gh-aw metered 6.07815 credits.
    const usd = priceRequest("claude-sonnet-5-5", { tokensIn: 2, tokensOut: 267, cacheRead: 0, cacheWrite: 23_243 })!;
    expect(usd * 100).toBeCloseTo(6.07815, 4);
  });

  it("charge Claude Haiku 5.5 by the length of each request's prompt", () => {
    // At or under 100k prompt tokens, cache included: $0.10 in, $0.50 out.
    expect(priceRequest("claude-haiku-5-5", { tokensIn: 40_000, tokensOut: 1_000, cacheRead: 60_000, cacheWrite: 0 })).toBeCloseTo(0.0051, 8);
    // One token more, and the whole request is billed at five times that.
    expect(priceRequest("claude-haiku-5-5", { tokensIn: 40_001, tokensOut: 1_000, cacheRead: 60_000, cacheWrite: 0 })).toBeCloseTo(0.0255005, 8);
    expect(priceRequest("not-a-model", { tokensIn: 1, tokensOut: 1, cacheRead: 0, cacheWrite: 0 })).toBeNull();
  });
});

describe("what a step cost", () => {
  const line = (o: object): string => JSON.stringify({ model: "claude-haiku-5-5", ...o });

  it("is the sum of the proxy's credits for each request, a cent a credit", () => {
    const log = [
      line({ input_tokens: 2, output_tokens: 123, ai_credits_this_response: 0.5, ai_credits_total: 0.5 }),
      line({ input_tokens: 2, output_tokens: 388, cache_read_tokens: 900, ai_credits_this_response: 0.86632, ai_credits_total: 1.36632 }),
      '{"half a line',
    ].join("\n");
    const c = awfCost(log)!;
    expect(c.usd).toBeCloseTo(0.0136632, 8);
    expect(c.requests).toBe(2);
    expect(c.tokens).toEqual({ in: 4, out: 511, cached: 900, cacheWrite: 0 });
  });

  it("prices a request the proxy could not, from its own tokens", () => {
    expect(awfCost(line({ input_tokens: 1000, output_tokens: 100 }))!.usd).toBeCloseTo(0.00015, 8);
  });

  it("is absent, not zero, when the log holds no request", () => {
    expect(awfCost("")).toBeNull();
    expect(awfCost("{}")).toBeNull();
  });
});

describe("reserve", () => {
  it("hands a step everything that is left, not a slice divided by how many runs may happen at once", () => {
    const r = reserve(null, step(), LIMITS, NOW);
    expect(r.ok).toBe(true);
    // Product work (urgent) may use the whole $35 plus its 10% grace, less detection's 50 cents.
    if (r.ok) {
      expect(r.allowanceUsd).toBe(38);
    }
    expect(okDoc(r).inflight[0]).toMatchObject({ agent_ceiling_usd: 38, detection_ceiling_usd: 0.5 });
  });

  it("never hands out more than is left: the first step to ask takes it all, so a second waits", () => {
    const a = reserve(null, step({ key: "a" }), LIMITS, NOW);
    expect(a.ok).toBe(true);
    const b = reserve(okDoc(a), step({ key: "b" }), LIMITS, NOW);
    expect(b.ok).toBe(false);
    expect(b).toMatchObject({ ok: false, busy: true });
    expect(b.doc.refused).toBeUndefined();
    expect(used(okDoc(a))).toBe(0);
    const next = settle(okDoc(a), { key: "a", agentUsd: 1, detectionUsd: 0.1 }, NOW).doc;
    expect(reserve(next, step({ key: "b" }), LIMITS, NOW)).toMatchObject({ ok: true, allowanceUsd: 36.9 });
  });

  it("gives the last step everything that is left, and refuses once nothing useful is", () => {
    // Gardening is not urgent, so its ceiling is the plain $35, same as before.
    const doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { gardening: 34 } };
    const r = reserve(doc, step({ pipeline: "gardening" }), LIMITS, NOW);
    expect(r.ok && r.allowanceUsd).toBe(0.5);
    const full: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { gardening: 34.48 } };
    const refused = reserve(full, step({ pipeline: "gardening" }), LIMITS, NOW);
    expect(refused.ok).toBe(false);
    expect(refused.reason).toMatch(/\$0\.52 left/);
  });

  it("keeps to an owner's per-step limit, and to a caller's", () => {
    const a = reserve(null, step(), { ...LIMITS, maxStepUsd: 2 }, NOW);
    expect(a.ok && a.allowanceUsd).toBe(2);
    const b = reserve(null, step({ maxUsd: 0.25 }), LIMITS, NOW);
    expect(b.ok && b.allowanceUsd).toBe(0.25);
  });

  it("refuses a model with no list price, since the proxy could not cap it", () => {
    const r = reserve(null, step({ model: "auto" }), LIMITS, NOW);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/no list price for auto/);
  });

  it("refuses everything when the budget is zero", () => {
    expect(reserve(null, step(), { ...LIMITS, monthlyUsd: 0 }, NOW).ok).toBe(false);
  });

  it("holds once when the same step asks twice, and never reruns a charged step", () => {
    const once = okDoc(reserve(null, step(), LIMITS, NOW));
    const twice = reserve(once, step(), LIMITS, NOW);
    expect(twice.ok && twice.doc.inflight.length).toBe(1);
    const charged = settle(once, { key: step().key, agentUsd: 1, detectionUsd: 0.01 }, NOW).doc;
    expect(reserve(charged, step(), LIMITS, NOW).ok).toBe(false);
  });

  it("there is one pool, not a share per pipeline: once it is spent, only urgent work's grace is left", () => {
    // Every pipeline draws on the same $35; once it is fully spent, a
    // non-urgent pipeline (gardening) stops, but product work (urgent) may
    // still spend into its 10% grace, because that is work a person is waiting on.
    const doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { product_work: 35 } };
    expect(reserve(doc, step({ pipeline: "gardening" }), LIMITS, NOW).ok).toBe(false);
    expect(reserve(doc, step({ pipeline: "conflict" }), LIMITS, NOW).ok).toBe(false);
    expect(reserve(doc, step(), LIMITS, NOW).ok).toBe(true);
  });

  it("the first of two steps on a small budget takes what is left; the second waits", () => {
    const limits: BudgetLimits = { ...LIMITS, monthlyUsd: 12 };
    const a = reserve(null, step({ key: "a", pipeline: "gardening" }), limits, NOW);
    expect(a.ok).toBe(true);
    const b = reserve(okDoc(a), step({ key: "b", pipeline: "gardening" }), limits, NOW);
    expect(b.ok).toBe(false);
    expect(used(okDoc(a))).toBeLessThanOrEqual(12);
  });

  it("never lets total spend across every pipeline pass the hard-stop cap", () => {
    let doc: BudgetDoc | null = null;
    let spent = 0;
    for (let i = 0; i < 40; i++) {
      for (const pipeline of ["product_work", "gardening", "review"]) {
        const r = reserve(doc, step({ key: `${pipeline}${i}`, pipeline }), LIMITS, NOW);
        if (!r.ok) continue;
        const agentUsd = Math.min(2, r.allowanceUsd);
        doc = settle(r.doc, { key: `${pipeline}${i}`, agentUsd, detectionUsd: 0.01 }, NOW).doc;
        spent += agentUsd + 0.01;
      }
    }
    expect(used(doc!)).toBeLessThanOrEqual(HARD_STOP);
    expect(spent).toBeLessThanOrEqual(HARD_STOP);
  });

  it("remembers a refused key, so the setup finish can tell a refused writer from one that ran", () => {
    // Live: a refused writer's threat-detection job still spent $0.07 and was
    // settled, which put its key in `settled`. Only `refused` says it never ran.
    const full: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { setup: 34.6 } };
    const refused = reserve(full, step({ key: "r1-1-writer", pipeline: "setup", role: "setup" }), LIMITS, NOW);
    expect(refused.ok).toBe(false);
    expect(refused.doc.refused).toEqual(["r1-1-writer"]);
    const settledAfter = settle(refused.doc, { key: "r1-1-writer", agentUsd: null, detectionUsd: 0.0749, pipeline: "setup" }, NOW).doc;
    expect(settledAfter.settled).toContain("r1-1-writer");
    expect(settledAfter.refused).toEqual(["r1-1-writer"]);
    // A step that holds is not marked, and a repeat of a charged step is not a refusal.
    expect(reserve(null, step(), LIMITS, NOW).doc.refused).toBeUndefined();
    const once = okDoc(reserve(null, step(), LIMITS, NOW));
    const charged = settle(once, { key: step().key, agentUsd: 1, detectionUsd: 0.01 }, NOW).doc;
    expect(reserve(charged, step(), LIMITS, NOW).doc.refused).toBeUndefined();
  });

  it("keeps only the most recent refused keys", () => {
    let doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { setup: 34.6 } };
    for (let i = 0; i < 60; i++) doc = reserve(doc, step({ key: `k${i}`, pipeline: "setup", role: "setup" }), LIMITS, NOW).doc;
    expect(doc.refused).toHaveLength(50);
    expect(doc.refused?.at(-1)).toBe("k59");
    expect(doc.refused).not.toContain("k0");
  });

  it("charges setup against the total only", () => {
    const r = reserve(null, step({ pipeline: "setup", role: "setup" }), LIMITS, NOW);
    expect(r.ok).toBe(true);
  });

  it("starts a new month with nothing spent", () => {
    const doc: BudgetDoc = { ...emptyBudget("2026-10-31T23:00:00Z"), spent_usd: { product_work: 34 } };
    expect(reserve(doc, step(), LIMITS, NOW).ok).toBe(true);
  });
});

describe("settle", () => {
  it("replaces the hold with the measured cost", () => {
    const held = okDoc(reserve(null, step(), LIMITS, NOW));
    const r = settle(held, { key: step().key, agentUsd: 1.234, detectionUsd: 0.01 }, NOW);
    expect(r.chargedUsd).toBeCloseTo(1.244, 4);
    expect(r.doc.inflight).toHaveLength(0);
    expect(r.doc.spent_usd["product_work"]).toBeCloseTo(1.244, 4);
  });

  it("charges the whole allowance when a cost is missing: absence is not zero", () => {
    const held = okDoc(reserve(null, step(), LIMITS, NOW));
    const r = settle(held, { key: step().key, agentUsd: null, detectionUsd: 0.01 }, NOW);
    expect(r.chargedUsd).toBeCloseTo(38.01, 4);
  });

  it("records nothing for a step whose hold was refused", () => {
    const r = settle(null, { key: "refused", agentUsd: null, detectionUsd: null }, NOW);
    expect(r.chargedUsd).toBe(0);
    expect(r.reason).toMatch(/never started/);
    expect(r.doc.spent_usd).toEqual({});
  });

  it("charges nothing twice", () => {
    const held = okDoc(reserve(null, step(), LIMITS, NOW));
    const once = settle(held, { key: step().key, agentUsd: 1, detectionUsd: 0 }, NOW).doc;
    const twice = settle(once, { key: step().key, agentUsd: 1, detectionUsd: 0 }, NOW);
    expect(twice.chargedUsd).toBe(0);
    expect(twice.doc.spent_usd["product_work"]).toBe(1);
  });

  it("releases a skipped step's hold and charges nothing", () => {
    const held = okDoc(reserve(null, step(), LIMITS, NOW));
    const r = settle(held, { key: step().key, agentUsd: null, detectionUsd: null, release: true }, NOW);
    expect(r.chargedUsd).toBe(0);
    expect(r.doc.inflight).toEqual([]);
    expect(r.doc.spent_usd).toEqual({});
    expect(r.reason).toMatch(/did not run/);
  });

  it("reads gh-aw's credits as dollars, and an empty output as missing", () => {
    expect(creditsToUsd("6.07815")).toBeCloseTo(0.0607815, 7);
    expect(creditsToUsd("")).toBeNull();
    expect(creditsToUsd(undefined)).toBeNull();
    expect(creditsToUsd("n/a")).toBeNull();
  });
});

describe("a run through the budget", () => {
  it("spends, settles, and then refuses once product work's hard-stop grace is used", () => {
    let doc: BudgetDoc | null = null;
    let runs = 0;
    for (let i = 0; i < 50; i++) {
      const r = reserve(doc, step({ key: `run${i}` }), LIMITS, NOW);
      if (!r.ok) break;
      doc = settle(r.doc, { key: `run${i}`, agentUsd: Math.min(3, r.allowanceUsd), detectionUsd: 0.02 }, NOW).doc;
      runs++;
    }
    expect(runs).toBeGreaterThan(0);
    // Never past the hard-stop cap, and the last step refused had real money left.
    expect(used(doc!)).toBeLessThanOrEqual(HARD_STOP);
    expect(reserve(doc, step({ key: "next" }), LIMITS, NOW).ok).toBe(false);
  });

  it("charges holds left by a dead run their whole allowance once stale", () => {
    const held = okDoc(reserve(null, step(), LIMITS, "2026-11-21T10:00:00Z"));
    const r = sweepStale(held, NOW, 4 * 3600);
    expect(r.swept).toEqual([step().key]);
    expect(r.doc.inflight).toHaveLength(0);
    expect(r.doc.spent_usd["product_work"]).toBeCloseTo(38.5, 4);
  });
});

/** A data ref in memory whose head can be moved under a writer. */
function fakeRef(): { gh: GitHub; moveHead: () => void } {
  const commits = new Map<string, { tree: string; parents: string[] }>();
  const trees = new Map<string, Map<string, string>>();
  const blobs = new Map<string, string>();
  let head: string | null = null;
  let n = 0;
  let pendingMove = false;
  const id = (p: string): string => `${p}${++n}`;
  const send = async (method: string, url: string, body?: Record<string, unknown>): Promise<unknown> => {
    if (url.endsWith("/git/blobs")) {
      const sha = id("b");
      blobs.set(sha, Buffer.from(String(body!["content"]), "base64").toString("utf8"));
      return { sha };
    }
    if (url.endsWith("/git/trees")) {
      const base = body!["base_tree"] as string | undefined;
      const files = new Map(base === undefined ? [] : trees.get(base)!);
      for (const e of body!["tree"] as { path: string; sha: string }[]) files.set(e.path, e.sha);
      const sha = id("t");
      trees.set(sha, files);
      return { sha };
    }
    if (url.endsWith("/git/commits")) {
      const sha = id("c");
      commits.set(sha, { tree: String(body!["tree"]), parents: body!["parents"] as string[] });
      return { sha };
    }
    if (method === "POST" && url === "graphql") {
      const query = String(body!["query"]);
      if (!query.includes("updateRefs(")) return { data: { repository: { id: "R_o_r" } } };
      if (pendingMove && head !== null) {
        // Another writer lands first: the ref moves to a sibling commit.
        pendingMove = false;
        const c = commits.get(head)!;
        const sib = id("c");
        commits.set(sib, { tree: c.tree, parents: [head] });
        head = sib;
      }
      const u = (body!["variables"] as { updates: { afterOid: string; beforeOid: string }[] }).updates[0]!;
      if (u.beforeOid !== (head ?? "0".repeat(40))) throw new Error("gh: Something went wrong while executing your query.");
      head = u.afterOid;
      return { data: { updateRefs: { clientMutationId: null } } };
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const get = async (url: string): Promise<unknown> => {
    if (url.includes("/git/ref/")) {
      if (head === null) throw new Error("404");
      return { object: { sha: head } };
    }
    const commit = /\/git\/commits\/(\w+)$/.exec(url);
    if (commit !== null) return { tree: { sha: commits.get(commit[1]!)!.tree } };
    const tree = /\/git\/trees\/(\w+)/.exec(url);
    if (tree !== null) {
      return { sha: tree[1], tree: [...trees.get(tree[1]!)!].map(([path, sha]) => ({ path, sha, type: "blob" })) };
    }
    const blob = /\/git\/blobs\/(\w+)$/.exec(url);
    if (blob !== null) return { content: blobs.get(blob[1]!)!, encoding: "utf-8" };
    throw new Error(`unexpected GET ${url}`);
  };
  const gh = { repo: "o/r", send, get } as unknown as GitHub;
  return {
    gh,
    moveHead: () => { pendingMove = true; },
  };
}

describe("updateJson", () => {
  it("a charge and its step record are one commit, so neither can land without the other", async () => {
    const ref = fakeRef();
    const { chargeStep } = await import("../src/commands/budget-store.js");
    const held = okDoc(reserve(null, step({ key: "41-1-spec" }), LIMITS, NOW));
    await new DataRefStore(ref.gh, "refs/factory/data").commit([{ path: "budget.json", content: JSON.stringify(held) }], "seed");
    const messages: string[] = [];
    const realSend = (ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown> }).send;
    (ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown> }).send = async (m, u, b) => {
      if (u.endsWith("/git/commits")) messages.push((b as { message: string }).message);
      return realSend(m, u, b);
    };
    const charged = await chargeStep(ref.gh, { key: "41-1-spec", agentUsd: 0.5, detectionUsd: 0.01, now: NOW });
    expect(charged.chargedUsd).toBeCloseTo(0.51, 4);
    expect(messages.filter((m) => m.includes("41-1-spec"))).toEqual(["budget: settle 41-1-spec"]);
    const after = new DataRefStore(ref.gh, "refs/factory/data");
    expect(JSON.parse((await after.read("budget.json"))!).settled).toEqual(["41-1-spec"]);
    expect(JSON.parse((await after.read("steps/41/spec-1.json"))!).cost_usd).toBeCloseTo(0.51, 4);
  });

  it("re-reads and recomputes when another writer lands first, instead of writing a stale value", async () => {
    const { gh, moveHead } = fakeRef();
    const store = new DataRefStore(gh, "refs/factory/data");
    await store.updateJson<{ n: number }, void>("c.json", () => ({ next: { n: 1 }, result: undefined }), "init");
    let calls = 0;
    moveHead();
    await store.updateJson<{ n: number }, void>(
      "c.json",
      (cur) => {
        calls++;
        return { next: { n: (cur?.n ?? 0) + 1 }, result: undefined };
      },
      "inc",
    );
    expect(calls).toBe(2);
    expect(JSON.parse((await store.read("c.json"))!)).toEqual({ n: 2 });
  });
});

describe("reading gh-aw's usage files", () => {
  it("takes the cumulative credit total and the per-request tokens, under either naming", async () => {
    const { scanUsage } = await import("../src/commands/budget.js");
    const jsonl = [
      JSON.stringify({ model: "claude-haiku-5-5", inputTokens: 2, outputTokens: 178, cacheReadTokens: 0, cacheWriteTokens: 48795, aiCredits: 0.618858 }),
      JSON.stringify({ model: "claude-haiku-5-5", input_tokens: 2, output_tokens: 191, cache_read_input_tokens: 48795, cache_creation_input_tokens: 543, ai_credits: 0.68401 }),
    ].join("\n");
    const r = scanUsage(jsonl);
    expect(r.credits).toBeCloseTo(0.68401, 6);
    expect(r.tokens).toEqual({ tokensIn: 4, tokensOut: 369, cacheRead: 48795, cacheWrite: 49338 });
    expect(scanUsage("{}").tokens).toBeNull();
  });
});

describe("the tokens a step record may carry", () => {
  const cost = (over: Partial<import("../src/lib/awf-cost.js").AwfCost["tokens"]> = {}): import("../src/lib/awf-cost.js").AwfCost => ({
    usd: 0.5, requests: 1, tokens: { in: 900, out: 120, cached: 0, cacheWrite: 0, ...over },
  });

  it("are the counts the proxy metered", async () => {
    const { measuredTokens } = await import("../src/commands/budget.js");
    expect(measuredTokens(cost())).toEqual({ in: 900, out: 120 });
    expect(measuredTokens(cost({ cached: 40 }))).toEqual({ in: 900, out: 120, cached: 40 });
  });

  it("are absent, never a zero pair, when nothing was metered", async () => {
    const { measuredTokens } = await import("../src/commands/budget.js");
    expect(measuredTokens(null)).toBeUndefined();
    expect(measuredTokens(cost({ in: 0, out: 0 }))).toBeUndefined();
  });
});

describe("whether a run can start", () => {
  it("waits when a step could not be given anything, and not before", () => {
    expect(canStart(null, LIMITS, "gardening", NOW).ok).toBe(true);
    expect(canStart({ ...emptyBudget(NOW), spent_usd: { gardening: 34 } }, LIMITS, "gardening", NOW).ok).toBe(true);
    const gone = canStart({ ...emptyBudget(NOW), spent_usd: { gardening: 34.6 } }, LIMITS, "gardening", NOW);
    expect(gone.ok).toBe(false);
    expect(gone.reason).toMatch(/is left/);
  });

  it("lets product work start past the plain cap, into its hard-stop grace", () => {
    expect(canStart({ ...emptyBudget(NOW), spent_usd: { product_work: 35 } }, LIMITS, "gardening", NOW).ok).toBe(false);
    expect(canStart({ ...emptyBudget(NOW), spent_usd: { product_work: 35 } }, LIMITS, "product_work", NOW).ok).toBe(true);
  });
});

describe("a report written a little too long", () => {
  const long = {
    schema: "pr-report/2" as const,
    summary: ["x".repeat(260), "ok", "fine", "a fourth"],
    blocks: [{ type: "diagram" as const, title: "t".repeat(250), mermaid: "graph TD; a-->b" }],
  };

  it("is written again, shorter, by the rewriter, and kept", async () => {
    const { fitReport } = await import("../src/commands/pr-report.js");
    const { validate } = await import("../src/lib/schema.js");
    const rewriter = {
      shorter: async (_t: string, max: number) => "y".repeat(Math.floor(max / 2)),
      fewer: async (lines: readonly string[]) => [lines.slice(0, 2).join(" "), lines.slice(2).join(" ")],
      clearer: async () => null,
    };
    const r = await fitReport(long, rewriter);
    expect(r.unresolved).toEqual([]);
    expect(validate("pr-report", r.report).ok).toBe(true);
    expect(r.report.summary).toHaveLength(2);
    expect(r.rewritten.join("; ")).toMatch(/was too long, so it was written again/);
  });

  it("is never cut when nothing can write it again: it stays whole, and the exact numbers are given", async () => {
    const { fitReport } = await import("../src/commands/pr-report.js");
    const r = await fitReport(long, null);
    expect(r.report.summary[0]).toBe("x".repeat(260));
    expect(r.report.summary).toHaveLength(4);
    expect(r.unresolved.join(" ")).toMatch(/The summary has 4 lines, over the 3/);
    expect(r.unresolved.join(" ")).toMatch(/Summary line 1 is 260 characters, over the 200 allowed, and it could not be made shorter/);
  });
});

describe("correcting this month to what was metered", () => {
  const step = (role: string, cost_usd: number, tokensIn: number, at = "2026-12-02T00:00:00Z") => ({
    path: `steps/100/${role}-1.json`, role, run_id: "100", attempt: 1, at, cost_usd, tokens: { in: tokensIn, out: 5, cached: 7 },
  });

  it("takes each step's figure from the usage record with its exact token counts, and keeps the rest", async () => {
    const { corrections, correctedBudget } = await import("../src/commands/budget-rederive.js");
    const found = await corrections(
      [step("triage", 0.18, 10), step("builder", 1.2, 20), step("spec", 0.5, 30), step("triage", 9, 10, "2026-11-30T00:00:00Z")],
      "2026-12",
      async () => [
        { usd: 1.2, tokens: { in: 20, out: 5, cached: 7 } },
        { usd: 0.0224, tokens: { in: 10, out: 5, cached: 7 } },
      ],
    );
    expect(found.changes).toEqual([{ path: "steps/100/triage-1.json", key: "100-1-triage", from: 0.18, to: 0.0224 }]);
    expect(found.unmatched).toEqual(["100-1-spec"]);
    const doc = correctedBudget(
      { schema: "budget/2", month: "2026-12", spent_usd: { product_work: 2, gardening: 1 }, inflight: [], settled: [], updated_at: "2026-12-02T00:00:00Z" },
      found.changes,
      () => "gardening",
      "2026-12-04T00:00:00Z",
    );
    expect(doc.spent_usd).toEqual({ product_work: 2, gardening: 0.8424 });
  });
});

describe("when the two records of spend disagree", () => {
  const budget = { ...emptyBudget("2026-12-04T00:00:00Z"), month: "2026-12", spent_usd: { product_work: 3, setup: 1 } };
  const steps = [{ at: "2026-12-02T00:00:00Z", cost_usd: 2.5 }, { at: "2026-11-30T00:00:00Z", cost_usd: 9 }];

  it("files an item the schema accepts", () => {
    const item = spendMismatchItem(verifySpend(budget, steps), "wi_01M7ZGEAFGTTWNPPHGYVCCPVAK", `sha256:${"f".repeat(64)}`, "2026-12-04T00:00:00Z");
    expect(() => assertValid("work-item", item)).not.toThrow();
  });

  it("records once what was charged without a step record, and then they agree", () => {
    const missing = unrecordedCharge(budget, steps, "2026-12-04T00:00:00Z")!;
    expect(missing.record["cost_usd"]).toBe(1.5);
    expect(verifySpend(budget, [...steps, missing.record as { at: string; cost_usd: number }]).ok).toBe(true);
    expect(unrecordedCharge(budget, [...steps, missing.record as { at: string; cost_usd: number }], "x")).toBeNull();
  });
});

it("counts measured spend toward a request cap across roles, attempts and months", () => {
  const workItem = "wi_123";
  const limits = { ...LIMITS, perItemUsd: 5 };
  const first = reserve(null, step({ workItem }), limits, NOW);
  expect(first).toMatchObject({ ok: true, allowanceUsd: 4.5 });
  const settled = settle(okDoc(first), { key: "run1-1-builder-1", agentUsd: 2.25, detectionUsd: 0.25 }, NOW).doc;
  const next = reserve(settled, step({ key: "run2-1-verifier-1", role: "verifier", workItem }), limits, "2026-12-01T00:00:00Z");
  expect(next).toMatchObject({ ok: true, allowanceUsd: 2 });
  const retry = reserve(okDoc(next), step({ key: "run3-1-builder-2", workItem }), limits, "2026-12-01T00:00:00Z");
  expect(retry).toMatchObject({ ok: false });
});
