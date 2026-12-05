import { describe, it, expect } from "vitest";
import {
  reserve, settle, sweepStale, used, shareLimitUsd, creditsToUsd, emptyBudget, canStart,
  type BudgetDoc, type BudgetLimits, type ReserveRequest,
} from "../src/commands/budget.js";
import { priceRequest } from "../src/lib/prices.js";
import { awfCost } from "../src/lib/awf-cost.js";
import { DataRefStore } from "../src/lib/dataref.js";
import type { GitHub } from "../src/lib/github.js";

const NOW = "2026-11-21T20:00:00.000Z";
const LIMITS: BudgetLimits = {
  monthlyUsd: 35,
  shares: { product_work: 60, gardening: 25, review_and_benchmarks: 15 },
  productHardStopPct: 110,
};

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
  it("hands a step a share of what is left and holds exactly that, with detection's cap", () => {
    const r = reserve(null, step(), LIMITS, NOW);
    expect(r.ok).toBe(true);
    // Product work may use the whole $35; five run slots are free, so one
    // step gets a fifth of what is left after detection's 50 cents.
    if (r.ok) {
      expect(r.allowanceUsd).toBe(6.9);
      expect(r.holdUsd).toBeCloseTo(7.4, 4);
    }
    expect(okDoc(r).inflight[0]).toMatchObject({ agent_ceiling_usd: 6.9, detection_ceiling_usd: 0.5 });
  });

  it("never hands out more than is left, however many steps run at once", () => {
    let doc: BudgetDoc | null = null;
    let n = 0;
    for (; n < 100; n++) {
      const r = reserve(doc, step({ key: `k${n}` }), LIMITS, NOW);
      if (!r.ok) break;
      doc = r.doc;
    }
    // Five run slots: the fifth step takes what the first four left.
    expect(n).toBe(5);
    expect(used(doc!, null).total).toBeLessThanOrEqual(35);
  });

  it("gives the last step everything that is left, and refuses once nothing useful is", () => {
    const doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { product_work: 34 } };
    const r = reserve(doc, step(), LIMITS, NOW);
    expect(r.ok && r.allowanceUsd).toBe(0.5);
    const full: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { product_work: 34.48 } };
    const refused = reserve(full, step(), LIMITS, NOW);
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

  it("keeps gardening within its share while product work may use what is left", () => {
    const doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { gardening: 8.5 } };
    // Gardening's share is 25% of $35 = $8.75: 25 cents cannot cover detection.
    expect(reserve(doc, step({ pipeline: "gardening" }), LIMITS, NOW).ok).toBe(false);
    expect(reserve(doc, step(), LIMITS, NOW).ok).toBe(true);
  });

  it("two steps started at once on a small share never get more than it between them", () => {
    const limits: BudgetLimits = { ...LIMITS, monthlyUsd: 12 };
    const a = reserve(null, step({ key: "a", pipeline: "gardening" }), limits, NOW);
    const b = reserve(okDoc(a), step({ key: "b", pipeline: "gardening" }), limits, NOW);
    expect(used(b.doc, "gardening").share).toBeLessThanOrEqual(3);
  });

  it("never lets the shares add up past the budget", () => {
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
    expect(used(doc!, null).total).toBeLessThanOrEqual(35);
    expect(spent).toBeLessThanOrEqual(35);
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
    expect(r.chargedUsd).toBeCloseTo(6.91, 4);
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
  it("spends, settles and then refuses at the share, the path the old cap never took", () => {
    let doc: BudgetDoc | null = null;
    let runs = 0;
    for (let i = 0; i < 50; i++) {
      const r = reserve(doc, step({ key: `run${i}` }), LIMITS, NOW);
      if (!r.ok) break;
      doc = settle(r.doc, { key: `run${i}`, agentUsd: Math.min(3, r.allowanceUsd), detectionUsd: 0.02 }, NOW).doc;
      runs++;
    }
    const spent = used(doc!, "product_work").share;
    expect(runs).toBeGreaterThan(0);
    // Never past the share, and the last step refused had real money left.
    expect(spent).toBeLessThanOrEqual(shareLimitUsd(LIMITS, "product_work"));
    expect(reserve(doc, step({ key: "next" }), LIMITS, NOW).ok).toBe(false);
  });

  it("charges holds left by a dead run their whole allowance once stale", () => {
    const held = okDoc(reserve(null, step(), LIMITS, "2026-11-21T10:00:00Z"));
    const r = sweepStale(held, NOW, 4 * 3600);
    expect(r.swept).toEqual([step().key]);
    expect(r.doc.inflight).toHaveLength(0);
    expect(r.doc.spent_usd["product_work"]).toBeCloseTo(7.4, 4);
  });
});

/** A data ref in memory whose head can be moved under a writer. */
function fakeRef(): { gh: GitHub; moveHead: () => void; clobber: () => void; compareStatus: (sha: string) => string } {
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
    if (method === "POST" && url.endsWith("/git/refs")) {
      head = String(body!["sha"]);
      return {};
    }
    if (method === "PATCH") {
      if (pendingMove) {
        // Another writer lands first: the ref moves to a sibling commit.
        pendingMove = false;
        const c = commits.get(head!)!;
        const sib = id("c");
        commits.set(sib, { tree: c.tree, parents: [head!] });
        head = sib;
      }
      const next = String(body!["sha"]);
      if (commits.get(next)!.parents[0] !== head) throw new Error("422 not a fast forward");
      head = next;
      return {};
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
    // What GitHub did on trinsports: a writer that read the head before ours
    // replaced it anyway, so our commit is no longer on the ref.
    clobber: () => {
      const c = commits.get(head!)!;
      const before = commits.get(c.parents[0]!)!;
      const lostTo = id("c");
      commits.set(lostTo, { tree: before.tree, parents: c.parents });
      head = lostTo;
    },
    compareStatus: (sha: string): string => (head === sha || commits.get(head!)?.parents[0] === sha ? "ahead" : "diverged"),
  };
}

describe("updateJson", () => {
  it("makes the write again when a later writer drops it from the ref", async () => {
    const ref = fakeRef();
    const realGet = (ref.gh as unknown as { get: (u: string) => Promise<unknown> }).get;
    (ref.gh as unknown as { get: (u: string) => Promise<unknown> }).get = async (url: string) => {
      const cmp = /\/compare\/(\w+)\.\.\./.exec(url);
      return cmp !== null ? { status: ref.compareStatus(cmp[1]!) } : realGet(url);
    };
    const store = new DataRefStore(ref.gh, "refs/factory/data");
    await store.updateJson<{ keys: string[] }, void>("b.json", () => ({ next: { keys: [] }, result: undefined }), "init");
    store.verifyDelaysMs = [1];
    let clobbered = false;
    let calls = 0;
    const realSend = (ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown> }).send;
    (ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown> }).send = async (m, u, b) => {
      const r = await realSend(m, u, b);
      if (m === "PATCH" && !clobbered) { clobbered = true; ref.clobber(); }
      return r;
    };
    await store.updateJson<{ keys: string[] }, void>(
      "b.json",
      (cur) => {
        calls++;
        return { next: cur?.keys.includes("settle-1") === true ? null : { keys: [...(cur?.keys ?? []), "settle-1"] }, result: undefined };
      },
      "settle",
    );
    expect(calls).toBe(2);
    expect(JSON.parse((await store.read("b.json"))!)).toEqual({ keys: ["settle-1"] });
  });

  it("a verified commitWithRetry (a request recorded, the ledger) is made again when it is dropped", async () => {
    const ref = fakeRef();
    const realGet = (ref.gh as unknown as { get: (u: string) => Promise<unknown> }).get;
    (ref.gh as unknown as { get: (u: string) => Promise<unknown> }).get = async (url: string) => {
      const cmp = /\/compare\/(\w+)\.\.\./.exec(url);
      return cmp !== null ? { status: ref.compareStatus(cmp[1]!) } : realGet(url);
    };
    const store = new DataRefStore(ref.gh, "refs/factory/data");
    await store.updateJson<{ keys: string[] }, void>("q.jsonl", () => ({ next: { keys: [] }, result: undefined }), "init");
    store.verifyDelaysMs = [1];
    let clobbered = false;
    const realSend = (ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown> }).send;
    (ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown> }).send = async (m, u, b) => {
      const r = await realSend(m, u, b);
      if (m === "PATCH" && !clobbered) { clobbered = true; ref.clobber(); }
      return r;
    };
    let builds = 0;
    await store.commitWithRetry(async () => { builds++; return [{ path: "events.txt", content: "issue #41\n" }]; }, "intake: record", 4, { verify: true });
    expect(builds).toBe(2);
    expect(await store.read("events.txt")).toBe("issue #41\n");
  });

  it("a role's report stored with verify is made again when GitHub drops it (harness #52)", async () => {
    const ref = fakeRef();
    const realGet = (ref.gh as unknown as { get: (u: string) => Promise<unknown> }).get;
    (ref.gh as unknown as { get: (u: string) => Promise<unknown> }).get = async (url: string) => {
      const cmp = /\/compare\/(\w+)\.\.\./.exec(url);
      return cmp !== null ? { status: ref.compareStatus(cmp[1]!) } : realGet(url);
    };
    const { FactoryStore } = await import("../src/lib/store.js");
    const fs0 = new FactoryStore(ref.gh);
    await fs0.data.updateJson<{ keys: string[] }, void>("q.jsonl", () => ({ next: { keys: [] }, result: undefined }), "init");
    fs0.data.verifyDelaysMs = [1];
    let clobbered = false;
    const realSend = (ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown> }).send;
    (ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown> }).send = async (m, u, b) => {
      const r = await realSend(m, u, b);
      if (m === "PATCH" && !clobbered) { clobbered = true; ref.clobber(); }
      return r;
    };
    let builds = 0;
    const realCommit = fs0.data.commit.bind(fs0.data);
    fs0.data.commit = async (...a: Parameters<typeof realCommit>) => { builds++; return realCommit(...a); };
    await fs0.put([{ path: "reports/wi_R/notes.txt", content: "verified\n" }], "verifier report", { verify: true });
    expect(builds).toBe(2);
    expect(await fs0.data.read("reports/wi_R/notes.txt")).toBe("verified\n");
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
    expect(canStart(null, LIMITS, "product_work", NOW).ok).toBe(true);
    expect(canStart({ ...emptyBudget(NOW), spent_usd: { product_work: 34 } }, LIMITS, "product_work", NOW).ok).toBe(true);
    const gone = canStart({ ...emptyBudget(NOW), spent_usd: { product_work: 34.6 } }, LIMITS, "product_work", NOW);
    expect(gone.ok).toBe(false);
    expect(gone.reason).toMatch(/is left/);
  });
});

describe("a report written a little too long", () => {
  it("is shortened and kept, not rejected", async () => {
    const { fitReport } = await import("../src/commands/pr-report.js");
    const { validate } = await import("../src/lib/schema.js");
    const r = fitReport({
      schema: "pr-report/1",
      summary: ["x".repeat(260), "ok", "fine", "a fourth"],
      blocks: [{ type: "diagram", title: "t".repeat(250), mermaid: "graph TD; a-->b" }],
    });
    expect(validate("pr-report", r.report).ok).toBe(true);
    expect(r.report.summary[0]!.length).toBe(200);
    expect(r.trimmed.join("; ")).toMatch(/summary line 1 was shortened/);
  });
});

describe("a brainstorm turn on a busy data ref", () => {
  it("say meets a moved ref: the question goes out once and is recorded once", async () => {
    const ref = fakeRef();
    const store = new DataRefStore(ref.gh, "refs/factory/data");
    await store.updateJson<{ n: number }, void>("seed.json", () => ({ next: { n: 1 }, result: undefined }), "init");
    const g = ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown>; get: (u: string) => Promise<unknown> };
    const realSend = g.send;
    const comments: string[] = [];
    g.send = async (m, u, b) => {
      if (u.includes("/issues/")) {
        if (u.endsWith("/comments")) comments.push(String((b as { body: string }).body));
        return { id: 77 };
      }
      return realSend(m, u, b);
    };
    ref.moveHead();
    const { say, brainstormPath } = await import("../src/commands/brainstorm.js");
    await say(ref.gh, { workItem: "wi_A", issue: 41, text: "Internal memo or customer-facing?", now: "2026-12-04T13:55:20Z" });
    expect(comments).toHaveLength(1);
    const doc = JSON.parse((await store.read(brainstormPath("wi_A")))!) as { turns: { text: string }[]; last_comment_id: number };
    expect(doc.turns.map((t) => t.text)).toEqual(["Internal memo or customer-facing?"]);
    expect(doc.last_comment_id).toBe(77);
  });
});

describe("a turn asked again after its record failed", () => {
  it("is found on the issue and recorded, not posted a second time", async () => {
    const ref = fakeRef();
    const store = new DataRefStore(ref.gh, "refs/factory/data");
    await store.updateJson<{ n: number }, void>("seed.json", () => ({ next: { n: 1 }, result: undefined }), "init");
    const g = ref.gh as unknown as { send: (m: string, u: string, b?: unknown) => Promise<unknown>; get: (u: string) => Promise<unknown> };
    const { say, brainstormPath, FACTORY_MARKER } = await import("../src/commands/brainstorm.js");
    const q = "Internal memo or customer-facing?";
    const realGet = g.get;
    g.get = async (u) => (u.includes("/issues/41/comments") ? [{ id: 5, body: "an earlier reply" }, { id: 76, body: `${q}\n\n${FACTORY_MARKER}` }] : realGet(u));
    const realSend = g.send;
    const posts: string[] = [];
    g.send = async (m, u, b) => {
      if (u.includes("/issues/")) { if (u.endsWith("/comments")) posts.push(u); return { id: 99 }; }
      return realSend(m, u, b);
    };
    await say(ref.gh, { workItem: "wi_A", issue: 41, text: q, now: "2026-12-04T13:55:26Z" });
    expect(posts).toEqual([]);
    const doc = JSON.parse((await store.read(brainstormPath("wi_A")))!) as { turns: unknown[]; last_comment_id: number };
    expect(doc.turns).toHaveLength(1);
    expect(doc.last_comment_id).toBe(76);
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
