import { describe, it, expect } from "vitest";
import {
  reserve, settle, sweepStale, ceilingUsd, used, shareLimitUsd, creditsToUsd, emptyBudget,
  type BudgetDoc, type BudgetLimits, type ReserveRequest,
} from "../src/commands/budget.js";
import { worstRequestUsd, PRICES } from "../src/lib/prices.js";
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
  capCredits: 400,
  detectionModel: "claude-haiku-5-5",
  detectionCapCredits: 50,
  ...over,
});

const okDoc = (r: ReturnType<typeof reserve>): BudgetDoc => {
  if (!r.ok) throw new Error(r.reason);
  return r.doc;
};

describe("prices", () => {
  it("bound one request by the largest input Claude Code sends at the dearest rate, plus its output cap", () => {
    // Sonnet 5.5: 250k x $4 (1h cache write) + 32k x $10 = $1.32.
    expect(worstRequestUsd("claude-sonnet-5-5")).toBeCloseTo(1.32, 6);
    // Opus 5.5: 250k x $8 + 32k x $20 = $2.64.
    expect(worstRequestUsd("claude-opus-5-5")).toBeCloseTo(2.64, 6);
    expect(worstRequestUsd("not-a-model")).toBeNull();
  });

  it("reproduce the live cap test's metered cost from list prices", () => {
    // go-cli run 44946845429: 23,243 tokens written to the 5-minute cache at
    // $2.50/M, 2 uncached input at $2/M and 267 out at $10/M; gh-aw metered
    // 6.07815 credits and Claude Code reported $0.0607815.
    const p = PRICES["claude-sonnet-5-5"]!;
    const cost = (23_243 * 2.5 + 2 * p.input + 267 * p.output) / 1_000_000;
    expect(cost * 100).toBeCloseTo(6.07815, 4);
  });
});

describe("reserve", () => {
  it("holds the cap plus one request for the agent and for detection", () => {
    const r = reserve(null, step(), LIMITS, NOW);
    const agent = ceilingUsd(400, "claude-sonnet-5-5")!;
    const detection = ceilingUsd(50, "claude-haiku-5-5")!;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.holdUsd).toBeCloseTo(agent + detection, 4);
    expect(okDoc(r).inflight).toHaveLength(1);
  });

  it("refuses a step that could pass the monthly budget, even with money left", () => {
    const doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { product_work: 30 } };
    const r = reserve(doc, step(), LIMITS, NOW);
    // $30 spent + ~$6.3 for this step could pass the $35 budget, with $5 still left.
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/could cost up to/);
  });

  it("counts steps still running, so two runs cannot both take the last dollars", () => {
    const first = okDoc(reserve(null, step({ key: "a" }), LIMITS, NOW));
    const second = reserve(first, step({ key: "b" }), LIMITS, NOW);
    const third = reserve(okDoc(second), step({ key: "c" }), LIMITS, NOW);
    // Each Sonnet builder holds ~$6.31; five fit in $35, a sixth would not.
    expect(third.ok).toBe(true);
    let doc = okDoc(third);
    for (const k of ["d", "e"]) doc = okDoc(reserve(doc, step({ key: k }), LIMITS, NOW));
    expect(reserve(doc, step({ key: "f" }), LIMITS, NOW).ok).toBe(false);
  });

  it("refuses a model with no list price rather than guess its cost", () => {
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
    const doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { gardening: 5 } };
    // Gardening's share is 25% of $35 = $8.75: $5 + a ~$6.3 builder does not fit.
    expect(reserve(doc, step({ pipeline: "gardening" }), LIMITS, NOW).ok).toBe(false);
    expect(reserve(doc, step(), LIMITS, NOW).ok).toBe(true);
  });

  it("never lets the shares add up past the budget", () => {
    let doc: BudgetDoc | null = null;
    let spent = 0;
    for (let i = 0; i < 40; i++) {
      for (const pipeline of ["product_work", "gardening", "review"]) {
        const r = reserve(doc, step({ key: `${pipeline}${i}`, pipeline }), LIMITS, NOW);
        if (!r.ok) continue;
        doc = settle(r.doc, { key: `${pipeline}${i}`, agentUsd: 2, detectionUsd: 0.01 }, NOW).doc;
        spent += 2.01;
      }
    }
    expect(used(doc!, null).total).toBeLessThanOrEqual(35);
    expect(spent).toBeLessThanOrEqual(35);
  });

  it("remembers a refused key, so the setup finish can tell a refused writer from one that ran", () => {
    // Live: a refused writer's threat-detection job still spent $0.07 and was
    // settled, which put its key in `settled`. Only `refused` says it never ran.
    const full: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { setup: 34 } };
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
    let doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { setup: 34 } };
    for (let i = 0; i < 60; i++) doc = reserve(doc, step({ key: `k${i}`, pipeline: "setup", role: "setup" }), LIMITS, NOW).doc;
    expect(doc.refused).toHaveLength(50);
    expect(doc.refused?.at(-1)).toBe("k59");
    expect(doc.refused).not.toContain("k0");
  });

  it("charges setup against the total only", () => {
    const r = reserve(null, step({ pipeline: "setup", role: "setup", capCredits: 1000 }), LIMITS, NOW);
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

  it("charges the ceiling when a cost is missing: absence is not zero", () => {
    const held = okDoc(reserve(null, step(), LIMITS, NOW));
    const r = settle(held, { key: step().key, agentUsd: null, detectionUsd: 0.01 }, NOW);
    expect(r.chargedUsd).toBeCloseTo(ceilingUsd(400, "claude-sonnet-5-5")! + 0.01, 4);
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
      doc = settle(r.doc, { key: `run${i}`, agentUsd: 3, detectionUsd: 0.02 }, NOW).doc;
      runs++;
    }
    const spent = used(doc!, "product_work").share;
    expect(runs).toBeGreaterThan(0);
    // Never past the share, and the last step refused had real money left.
    expect(spent).toBeLessThanOrEqual(shareLimitUsd(LIMITS, "product_work"));
    expect(reserve(doc, step({ key: "next" }), LIMITS, NOW).ok).toBe(false);
  });

  it("charges holds left by a dead run at their ceiling once stale", () => {
    const held = okDoc(reserve(null, step(), LIMITS, "2026-11-21T10:00:00Z"));
    const r = sweepStale(held, NOW, 4 * 3600);
    expect(r.swept).toEqual([step().key]);
    expect(r.doc.inflight).toHaveLength(0);
    expect(r.doc.spent_usd["product_work"]).toBeCloseTo(ceilingUsd(400, "claude-sonnet-5-5")! + ceilingUsd(50, "claude-haiku-5-5")!, 4);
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
    const fs0 = new FactoryStore(ref.gh as never);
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
  const usage = (over: Partial<import("../src/lib/session.js").SessionUsage> = {}): import("../src/lib/session.js").SessionUsage => ({
    tokensIn: 900, tokensOut: 120, cacheRead: 0, cacheWrite: 0, costUsd: 0.5, from: "agent_session", ...over,
  });

  it("are the counts the session reported", async () => {
    const { measuredTokens } = await import("../src/commands/budget.js");
    expect(measuredTokens(usage())).toEqual({ in: 900, out: 120 });
    expect(measuredTokens(usage({ cacheRead: 40 }))).toEqual({ in: 900, out: 120, cached: 40 });
  });

  it("are absent, never a zero pair, when the session had none", async () => {
    const { measuredTokens } = await import("../src/commands/budget.js");
    expect(measuredTokens(null)).toBeUndefined();
    expect(measuredTokens(usage({ tokensIn: 0, tokensOut: 0 }))).toBeUndefined();
  });
});

describe("whether a run can start", () => {
  const MODELS = { triage: "claude-haiku-5-5", spec: "claude-opus-5-5", builder: "claude-sonnet-5-5", verifier: "claude-haiku-5-5", gardener: "claude-sonnet-5-5", hardener: "claude-sonnet-5-5", scorer: "claude-haiku-5-5" };
  it("waits when its largest step no longer fits, though a smaller one would", async () => {
    const { canStart, largestHoldUsd } = await import("../src/commands/budget.js");
    const spec = largestHoldUsd("product_work", MODELS)!;
    // The Opus spec (cap $3 + $2.64 + detection) is product work's largest step.
    expect(spec).toBeCloseTo(ceilingUsd(300, "claude-opus-5-5")! + ceilingUsd(50, "claude-haiku-5-5")!, 4);
    const doc: BudgetDoc = { ...emptyBudget(NOW), spent_usd: { product_work: 35 - spec + 0.01 } };
    expect(canStart(doc, LIMITS, "product_work", MODELS, NOW).ok).toBe(false);
    expect(canStart(null, LIMITS, "product_work", MODELS, NOW).ok).toBe(true);
    // A retry runs only builder and verifier, so it needs less.
    expect(canStart(doc, LIMITS, "product_work", MODELS, NOW, ["builder", "verifier"]).ok).toBe(true);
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

describe("every pipeline dispatch can start is one the budget knows", () => {
  it("covers every pipeline the run plan has, so none is dispatched again and again while it waits", async () => {
    const { largestHoldUsd } = await import("../src/commands/budget.js");
    const MODELS = { triage: "claude-haiku-5-5", spec: "claude-opus-5-5", builder: "claude-sonnet-5-5", verifier: "claude-haiku-5-5", gardener: "claude-sonnet-5-5", hardener: "claude-sonnet-5-5", scorer: "claude-haiku-5-5" };
    for (const p of ["product_work", "gardening", "hardening", "conflict", "definition"]) {
      expect(largestHoldUsd(p, MODELS), p).toBeGreaterThan(0);
    }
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
