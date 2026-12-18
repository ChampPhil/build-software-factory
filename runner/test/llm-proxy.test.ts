import { describe, expect, it } from "vitest";
import { createConnection } from "node:net";
import { gzipSync } from "node:zlib";
import * as zlib from "node:zlib";
import { startLlmProxy, type RunningProxy } from "../src/proxy/llm-proxy.js";
import { buildProviderRoute, modelPriceProblem } from "../src/proxy/routes.js";
import { encodeEventStreamFrame } from "../src/proxy/adapters/bedrock.js";
import { priceCatalogRequest } from "../src/lib/prices.js";

const REAL = "sk-real-secret-key-ABCDEF123456";

interface Seen { url: string; headers: Record<string, string>; body: string }

/** A stand-in for the real service: records what it was sent and answers with `reply`. */
function fakeUpstream(reply: (seen: Seen) => Response): { fetchImpl: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    const s: Seen = {
      url: typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? Buffer.from(init.body as Uint8Array).toString("utf8") : "",
    };
    seen.push(s);
    return reply(s);
  };
  return { fetchImpl, seen };
}

const sse = (events: Array<{ event?: string; data: unknown } | string>, sep = "\n\n"): Response =>
  new Response(events.map((e) => (typeof e === "string" ? e : `${e.event ? `event: ${e.event}\n` : ""}data: ${typeof e.data === "string" ? e.data : JSON.stringify(e.data)}${sep}`)).join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });

async function proxyFor(providerId: string, fetchImpl: typeof fetch, extra: { budgetUsd?: number; prefix?: string; baseUrl?: string; initialSpentUsd?: number } = {}): Promise<{ proxy: RunningProxy; base: string }> {
  const prefix = extra.prefix ?? "";
  const built = buildProviderRoute(providerId, REAL, { prefix, ...(extra.baseUrl ? { baseUrl: extra.baseUrl } : {}) });
  if ("error" in built) throw new Error(built.error);
  const proxy = await startLlmProxy({
    routes: [built.route], role: "builder", budgetUsd: extra.budgetUsd ?? 5, billingMode: "api", fetchImpl,
    ...(extra.initialSpentUsd !== undefined ? { initialSpentUsd: extra.initialSpentUsd } : {}),
  });
  return { proxy, base: `${proxy.urlFor(prefix)}${built.clientPath}` };
}

const post = (url: string, token: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("prices from the models.dev catalog", () => {
  it("prices cached input at the cache rate and bills reasoning inside output", () => {
    // gpt-5.2: $1.75 in, $0.175 cached, $14 out per million (models.dev).
    const cost = priceCatalogRequest("openai", "gpt-5.2", { tokensIn: 600_000, cacheRead: 400_000, tokensOut: 100_000, cacheWrite: 0 });
    expect(cost).toBeCloseTo(0.6 * 1.75 + 0.4 * 0.175 + 0.1 * 14, 6);
  });
  it("knows nothing about an unlisted model, and the check says so in plain words", () => {
    expect(priceCatalogRequest("openai", "gpt-nonexistent", { tokensIn: 1, cacheRead: 0, tokensOut: 1, cacheWrite: 0 })).toBeNull();
    expect(modelPriceProblem("openai", "gpt-nonexistent")).toMatch(/no price/);
    expect(modelPriceProblem("openai", "gpt-5.2")).toBeNull();
    expect(modelPriceProblem("not-a-provider", "x")).toMatch(/cannot yet count/);
  });
  it("accepts a dated name of a listed model", () => {
    expect(modelPriceProblem("openai", "gpt-5.2-2026-01-15")).toBeNull();
  });
});

describe("OpenAI Responses adapter", () => {
  const completed = (usage: unknown) => ({ event: "response.completed", data: { type: "response.completed", response: { model: "gpt-5.2", usage } } });

  it("swaps the key, counts cached and reasoning tokens once, and streams through untouched", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => sse([
      { event: "response.output_text.delta", data: { type: "response.output_text.delta", item_id: "m1", delta: "hello" } },
      { event: "response.output_item.done", data: { type: "response.output_item.done", item: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: "npm test" }) } } },
      completed({ input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 10 } }),
    ]));
    const { proxy, base } = await proxyFor("openai", fetchImpl);
    try {
      const res = await post(`${base}/responses`, proxy.token, { model: "gpt-5.2", stream: true, input: [{ type: "function_call_output", call_id: "c1", output: "all green" }] });
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(text).toContain("response.completed");
      expect(seen[0]?.url).toBe("https://api.openai.com/v1/responses");
      expect(seen[0]?.headers["authorization"]).toBe(`Bearer ${REAL}`);
      expect(JSON.stringify(seen[0]?.headers)).not.toContain(proxy.token);
      // 600 fresh in, 400 cached, 50 out (reasoning is inside it).
      expect(proxy.spentUsd()).toBeCloseTo((600 * 1.75 + 400 * 0.175 + 50 * 14) / 1e6, 8);
      const kinds = proxy.trajectory().map((e) => e.kind);
      expect(kinds).toEqual(expect.arrayContaining(["tool_result", "tool_use", "usage"]));
    } finally { await proxy.close(); }
  });

  it("answers an over-budget call with the 429 insufficient_quota Codex stops on, and never calls the service", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => sse([completed({ input_tokens: 1000, output_tokens: 1000 })]));
    const { proxy, base } = await proxyFor("openai", fetchImpl, { budgetUsd: 1, initialSpentUsd: 0.995 });
    try {
      const res = await post(`${base}/responses`, proxy.token, { model: "gpt-5.2", stream: true, input: [] });
      expect(res.status).toBe(429);
      const body = await res.json() as { error: { type: string; code: string; message: string } };
      expect(body.error.type).toBe("insufficient_quota");
      expect(body.error.code).toBe("insufficient_quota");
      expect(body.error.message).toMatch(/budget cap reached/i);
      expect(seen).toHaveLength(0);
    } finally { await proxy.close(); }
  });

  it("refuses a model with no price before anything reaches the service", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => sse([]));
    const { proxy, base } = await proxyFor("openai", fetchImpl);
    try {
      const res = await post(`${base}/responses`, proxy.token, { model: "gpt-secret-unpriced", input: [] });
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toMatch(/no price in the factory's price list/);
      expect(seen).toHaveLength(0);
    } finally { await proxy.close(); }
  });

  it("reads a gzip-compressed request body, forwards it plain, and charges a non-streamed reply", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => new Response(JSON.stringify({ model: "gpt-5.2", output: [], usage: { input_tokens: 10, output_tokens: 20 } }), { headers: { "content-type": "application/json" } }));
    const { proxy, base } = await proxyFor("openai", fetchImpl);
    try {
      const res = await fetch(`${base}/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${proxy.token}`, "content-type": "application/json", "content-encoding": "gzip" },
        body: new Uint8Array(gzipSync(Buffer.from(JSON.stringify({ model: "gpt-5.2", input: [] })))),
      });
      expect(res.status).toBe(200);
      expect(JSON.parse(seen[0]!.body)).toEqual({ model: "gpt-5.2", input: [] });
      expect(proxy.spentUsd()).toBeCloseTo((10 * 1.75 + 20 * 14) / 1e6, 5);
    } finally { await proxy.close(); }
  });

  it.skipIf(typeof (zlib as unknown as { zstdCompressSync?: unknown }).zstdCompressSync !== "function")("reads a zstd-compressed request body", async () => {
    const zstd = (zlib as unknown as { zstdCompressSync: (b: Buffer) => Buffer }).zstdCompressSync;
    const { fetchImpl, seen } = fakeUpstream(() => new Response(JSON.stringify({ usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } }));
    const { proxy, base } = await proxyFor("openai", fetchImpl);
    try {
      const res = await fetch(`${base}/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${proxy.token}`, "content-encoding": "zstd" },
        body: new Uint8Array(zstd(Buffer.from(JSON.stringify({ model: "gpt-5.2", input: [] })))),
      });
      expect(res.status).toBe(200);
      expect(JSON.parse(seen[0]!.body).model).toBe("gpt-5.2");
    } finally { await proxy.close(); }
  });

  it("rejects a wrong token, refuses a call it cannot count, and turns a websocket away in plain HTTP", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => sse([]));
    const { proxy, base } = await proxyFor("openai", fetchImpl);
    try {
      expect((await post(`${base}/responses`, "bsf-tok-wrong", { model: "gpt-5.2" })).status).toBe(401);
      const img = await post(`${base}/images/generations`, proxy.token, { prompt: "a cat" });
      expect(img.status).toBe(403);
      expect(seen).toHaveLength(0);

      const reply = await new Promise<string>((resolve, reject) => {
        const sock = createConnection(proxy.port, "127.0.0.1", () => {
          sock.write(`GET /v1/responses HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer ${proxy.token}\r\n\r\n`);
        });
        let data = "";
        sock.on("data", (d) => { data += d.toString(); });
        sock.on("end", () => resolve(data));
        sock.on("error", reject);
      });
      expect(reply).toMatch(/^HTTP\/1\.1 400/);
    } finally { await proxy.close(); }
  });
});

describe("OpenAI Chat Completions adapter", () => {
  it("forces include_usage on a streamed call, counts cached tokens, and swaps the key", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => sse([
      { data: { model: "gpt-4.1", choices: [{ delta: { content: "hi" } }] } },
      { data: { model: "gpt-4.1", choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "bash", arguments: "{\"command\":" } }] } }] } },
      { data: { model: "gpt-4.1", choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "\"ls\"}" } }] } }] } },
      { data: { model: "gpt-4.1", choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 250 } } } },
      "data: [DONE]\n\n",
    ]));
    const { proxy, base } = await proxyFor("openai", fetchImpl);
    try {
      const res = await post(`${base}/chat/completions`, proxy.token, { model: "gpt-4.1", stream: true, messages: [{ role: "tool", content: "listing" }] });
      expect(await res.text()).toContain("[DONE]");
      expect(JSON.parse(seen[0]!.body).stream_options).toEqual({ include_usage: true });
      expect(seen[0]?.headers["authorization"]).toBe(`Bearer ${REAL}`);
      // gpt-4.1: $2 in, $0.5 cached, $8 out per million.
      expect(proxy.spentUsd()).toBeCloseTo((750 * 2 + 250 * 0.5 + 100 * 8) / 1e6, 8);
      const tool = proxy.trajectory().find((e) => e.kind === "tool_use");
      expect(tool?.tool).toBe("bash");
      expect(tool?.input).toEqual({ command: "ls" });
    } finally { await proxy.close(); }
  });

  it("carries a prefixed provider route and prices it from that provider's own list", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => new Response(JSON.stringify({ model: "x", choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } }), { headers: { "content-type": "application/json" } }));
    const { proxy, base } = await proxyFor("openrouter", fetchImpl, { prefix: "/p/openrouter" });
    try {
      expect(base).toMatch(/\/p\/openrouter\/api\/v1$/);
      const res = await post(`${base}/chat/completions`, proxy.token, { model: "anthropic/claude-sonnet-4.5", messages: [] });
      expect(res.status).toBe(200);
      expect(seen[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
      expect(proxy.spentUsd()).toBeGreaterThan(0);
      const unlisted = await post(`${base}/chat/completions`, proxy.token, { model: "nobody/nothing", messages: [] });
      expect(unlisted.status).toBe(400);
    } finally { await proxy.close(); }
  });
});

describe("Gemini adapter", () => {
  const chunk = (text: string, usage?: unknown, extra: Record<string, unknown> = {}) => ({ data: { candidates: [{ content: { role: "model", parts: [{ text }] } }], ...(usage ? { usageMetadata: usage } : {}), ...extra } });

  it("takes the model from the URL, bills thinking at the output rate, subtracts cached input, and swaps the key header", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => sse([
      chunk("Hello "),
      { data: { candidates: [{ content: { parts: [{ functionCall: { name: "run_command", args: { command: "ls" } } }] } }] } },
      chunk("world", { promptTokenCount: 1000, cachedContentTokenCount: 200, candidatesTokenCount: 50, thoughtsTokenCount: 30, totalTokenCount: 1080 }),
    ], "\r\n\r\n"));
    const { proxy, base } = await proxyFor("gemini", fetchImpl);
    try {
      const res = await fetch(`${base}/models/gemini-2.5-pro:streamGenerateContent?alt=sse`, {
        method: "POST", headers: { "x-goog-api-key": proxy.token, "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ functionResponse: { name: "run_command", response: { output: "done" } } }] }] }),
      });
      expect(await res.text()).toContain("Hello ");
      expect(seen[0]?.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse");
      expect(seen[0]?.headers["x-goog-api-key"]).toBe(REAL);
      expect(JSON.stringify(seen[0]?.headers)).not.toContain(proxy.token);
      // gemini-2.5-pro (models.dev): $0.75 in, $0.075 cached, $3.75 out. Thinking (30) is billed as output: 80 out.
      expect(proxy.spentUsd()).toBeCloseTo((800 * 0.75 + 200 * 0.075 + 80 * 3.75) / 1e6, 8);
      expect(proxy.trajectory().map((e) => e.kind)).toEqual(expect.arrayContaining(["tool_result", "text", "tool_use", "usage"]));
    } finally { await proxy.close(); }
  });

  it("also accepts the key in the query string and strips it before going on", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => new Response(JSON.stringify({ candidates: [], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { headers: { "content-type": "application/json" } }));
    const { proxy, base } = await proxyFor("gemini", fetchImpl);
    try {
      const res = await fetch(`${base}/models/gemini-2.5-flash:generateContent?key=${proxy.token}`, { method: "POST", body: "{}" });
      expect(res.status).toBe(200);
      expect(seen[0]?.url).not.toContain("key=");
      expect(proxy.spentUsd()).toBeGreaterThan(0);
    } finally { await proxy.close(); }
  });

  it("refuses over budget in Gemini's own words, and refuses an unpriced model", async () => {
    const { fetchImpl, seen } = fakeUpstream(() => sse([]));
    const { proxy, base } = await proxyFor("gemini", fetchImpl, { budgetUsd: 1, initialSpentUsd: 1 });
    try {
      const over = await fetch(`${base}/models/gemini-2.5-pro:generateContent`, { method: "POST", headers: { "x-goog-api-key": proxy.token }, body: "{}" });
      expect(over.status).toBe(429);
      expect((await over.json() as { error: { status: string } }).error.status).toBe("RESOURCE_EXHAUSTED");
      expect(seen).toHaveLength(0);
    } finally { await proxy.close(); }
    const second = await proxyFor("gemini", fetchImpl);
    try {
      const unpriced = await fetch(`${second.base}/models/gemini-nonexistent:generateContent`, { method: "POST", headers: { "x-goog-api-key": second.proxy.token }, body: "{}" });
      expect(unpriced.status).toBe(400);
    } finally { await second.proxy.close(); }
  });

  it("reads usage from a stream that came back as one JSON array", async () => {
    const { fetchImpl } = fakeUpstream(() => new Response(JSON.stringify([{ candidates: [] }, { candidates: [], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } }]), { headers: { "content-type": "application/json" } }));
    const { proxy, base } = await proxyFor("gemini", fetchImpl);
    try {
      await (await fetch(`${base}/models/gemini-2.5-pro:streamGenerateContent`, { method: "POST", headers: { "x-goog-api-key": proxy.token }, body: "{}" })).text();
      expect(proxy.spentUsd()).toBeCloseTo((100 * 0.75 + 10 * 3.75) / 1e6, 5);
    } finally { await proxy.close(); }
  });
});

describe("Bedrock Converse adapter", () => {
  it("swaps the bearer key, reads usage from the metadata frame, and counts cache reads apart from input", async () => {
    const frames = Buffer.concat([
      encodeEventStreamFrame({ ":event-type": "contentBlockDelta", ":message-type": "event" }, Buffer.from(JSON.stringify({ contentBlockIndex: 0, delta: { text: "hi" } }))),
      encodeEventStreamFrame({ ":event-type": "contentBlockStop" }, Buffer.from(JSON.stringify({ contentBlockIndex: 0 }))),
      encodeEventStreamFrame({ ":event-type": "metadata" }, Buffer.from(JSON.stringify({ usage: { inputTokens: 500, outputTokens: 40, cacheReadInputTokens: 1000, cacheWriteInputTokens: 0 } }))),
    ]);
    // Cut the stream mid-frame to prove a frame split across chunks is waited for.
    const split = 20;
    const { fetchImpl, seen } = fakeUpstream(() => new Response(new ReadableStream({ start(c) { c.enqueue(frames.subarray(0, split)); c.enqueue(frames.subarray(split)); c.close(); } }), { headers: { "content-type": "application/vnd.amazon.eventstream" } }));
    const { proxy, base } = await proxyFor("bedrock", fetchImpl, { baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com" });
    try {
      const id = "anthropic.claude-sonnet-4-5-20250929-v1:0";
      const res = await post(`${base}/model/${encodeURIComponent(id)}/converse-stream`, proxy.token, { messages: [] });
      expect((await res.arrayBuffer()).byteLength).toBe(frames.length);
      expect(seen[0]?.headers["authorization"]).toBe(`Bearer ${REAL}`);
      // anthropic.claude-sonnet-4-5 on Bedrock (models.dev): $3.3 in, $0.33 cached, $16.5 out.
      expect(proxy.spentUsd()).toBeCloseTo((500 * 3.3 + 1000 * 0.33 + 40 * 16.5) / 1e6, 6);
    } finally { await proxy.close(); }
  });
});

describe("shared behaviour", () => {
  it("charges a call whose reply never said its usage, so the cap cannot be dodged by silence", async () => {
    const { fetchImpl } = fakeUpstream(() => new Response("x".repeat(3000), { headers: { "content-type": "application/json" } }));
    const { proxy, base } = await proxyFor("openai", fetchImpl);
    try {
      await (await post(`${base}/responses`, proxy.token, { model: "gpt-5.2", input: [] })).text();
      expect(proxy.spentUsd()).toBeGreaterThan(0);
    } finally { await proxy.close(); }
  });

  it("never lets the real key or the proxy token into the trajectory or live feed", async () => {
    const live: string[] = [];
    const { fetchImpl } = fakeUpstream(() => sse([
      { event: "response.output_text.delta", data: { type: "response.output_text.delta", item_id: "m", delta: `the key is ${REAL}` } },
      { event: "response.output_item.done", data: { type: "response.output_item.done", item: { type: "message", content: [{ text: `again ${REAL}` }] } } },
      { event: "response.completed", data: { type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 5 } } } },
    ]));
    const built = buildProviderRoute("openai", REAL, { prefix: "" });
    if ("error" in built) throw new Error(built.error);
    const proxy = await startLlmProxy({ routes: [built.route], role: "builder", budgetUsd: 5, fetchImpl, onLiveEvent: (e) => live.push(e.text) });
    try {
      await (await post(`${proxy.url}/v1/responses`, proxy.token, { model: "gpt-5.2", stream: true, input: [] })).text();
      expect(JSON.stringify(proxy.trajectory())).not.toContain(REAL);
      expect(live.join("\n")).not.toContain(REAL);
    } finally { await proxy.close(); }
  });

  it("reaches a prefixed route only through its prefix, and 404s outside every route", async () => {
    const { fetchImpl } = fakeUpstream(() => sse([]));
    const { proxy } = await proxyFor("openrouter", fetchImpl, { prefix: "/p/openrouter" });
    try {
      expect((await post(`${proxy.url}/v1/chat/completions`, proxy.token, { model: "x" })).status).toBe(404);
    } finally { await proxy.close(); }
  });
});
