import { describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import { startAnthropicProxy } from "../src/proxy/anthropic-proxy.js";

describe("anthropic-proxy", () => {
  it("hides real API key, meters SSE usage, captures redacted trajectory, and injects live steer notes", async () => {
    const receivedHeaders: Record<string, string>[] = [];
    const receivedBodies: unknown[] = [];

    const mockFetch: typeof fetch = async (_url, init) => {
      receivedHeaders.push((init?.headers ?? {}) as Record<string, string>);
      const bodyStr = init?.body ? Buffer.from(init.body as Uint8Array).toString("utf8") : "";
      receivedBodies.push(bodyStr ? JSON.parse(bodyStr) : null);

      const sse = [
        `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { model: "claude-opus-5-5", usage: { input_tokens: 1000, cache_read_input_tokens: 500, cache_creation_input_tokens: 0, output_tokens: 0 } } })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "thinking" } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Checking secret sk-live-secret-999999 now" } })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "tool_use", name: "Bash" } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"command\":\"npm test\"}" } })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 1 })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 500 } })}\n\n`,
        `data: [DONE]\n\n`,
      ].join("");

      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      }), { status: 200, headers: { "content-type": "text/event-stream" } });
    };

    const delivered: string[] = [];
    let steerSent = false;
    const proxy = await startAnthropicProxy({
      realApiKey: "sk-ant-real-secret-key-123456",
      role: "builder",
      budgetUsd: 5,
      secrets: ["sk-live-secret-999999"],
      fetchImpl: mockFetch,
      pollSteer: async () => (steerSent ? [] : [{ id: "st_1", note: "Use Postgres not SQLite" }]),
      onSteerDelivered: (n) => {
        steerSent = true;
        delivered.push(n.id);
      },
    });

    try {
      // Unauthorized request is rejected with 401
      const bad = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": "wrong-token" },
        body: "{}",
      });
      expect(bad.status).toBe(401);

      // Authorized SSE request with tool_result triggers steer injection
      const ok = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": proxy.token, "content-type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-5-5",
          stream: true,
          messages: [
            { role: "user", content: [{ type: "tool_result", content: "ok" }] },
          ],
        }),
      });
      expect(ok.status).toBe(200);
      await ok.text();

      expect(receivedHeaders[0]?.["x-api-key"]).toBe("sk-ant-real-secret-key-123456");
      expect(delivered).toEqual(["st_1"]);
      expect(proxy.deliveredSteers()).toEqual(["Use Postgres not SQLite"]);
      expect(proxy.spentUsd()).toBeGreaterThan(0);

      // Verify secret redaction in gzipped trajectory
      const jsonl = gunzipSync(proxy.exportTrajectoryGz()).toString("utf8");
      expect(jsonl).not.toContain("sk-live-secret-999999");
      expect(jsonl).not.toContain("sk-ant-real-secret-key-123456");
      expect(jsonl).toContain("[redacted]");
      expect(jsonl).toContain("Use Postgres not SQLite");
    } finally {
      await proxy.close();
    }
  });

  it("enforces hard HTTP 429 stop when budget cap is reached", async () => {
    const proxy = await startAnthropicProxy({
      realApiKey: "sk-ant-real-secret-key-123456",
      role: "builder",
      budgetUsd: 1.0,
      initialSpentUsd: 0.995,
      fetchImpl: async () => new Response("should not call upstream", { status: 200 }),
    });
    try {
      const res = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": proxy.token, "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-opus-5-5", messages: [] }),
      });
      expect(res.status).toBe(429);
      const body = (await res.json()) as { error?: { type?: string } };
      expect(body.error?.type).toBe("rate_limit_error");
    } finally {
      await proxy.close();
    }
  });
});
