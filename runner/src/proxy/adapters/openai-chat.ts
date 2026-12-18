import type { RequestUsage } from "../../lib/prices.js";
import { SseParser, num, parseArgs, parseJson, rec, summarizeTool } from "../sse.js";
import type { AdapterContext, ObservedResponse, PreparedRequest, ProtocolAdapter, StreamObserver } from "../types.js";

/**
 * OpenAI Chat Completions (`POST /v1/chat/completions`, or `/chat/completions` under another base), used by Copilot's
 * bring-your-own-key mode and by every OpenCode provider that speaks the OpenAI chat shape.
 * `usage.prompt_tokens` includes cached tokens (`prompt_tokens_details.cached_tokens`); `completion_tokens` includes
 * reasoning. DeepSeek reports the same split as `prompt_cache_hit_tokens`/`prompt_cache_miss_tokens`, and OpenRouter
 * adds `prompt_tokens_details.cache_write_tokens`.
 * Reference: https://platform.openai.com/docs/api-reference/chat/object#chat/object-usage
 */
export function chatUsage(u: Record<string, unknown>): RequestUsage {
  const details = rec(u["prompt_tokens_details"]);
  const prompt = num(u["prompt_tokens"]);
  const hit = typeof u["prompt_cache_hit_tokens"] === "number" ? num(u["prompt_cache_hit_tokens"]) : num(details["cached_tokens"]);
  const write = num(details["cache_write_tokens"]);
  return { tokensIn: Math.max(0, prompt - hit - write), tokensOut: num(u["completion_tokens"]), cacheRead: hit, cacheWrite: write };
}

function noteToolCall(name: string, args: string, ctx: AdapterContext): void {
  const input = parseArgs(args);
  ctx.record({ kind: "tool_use", tool: name, input: ctx.redactUnknown(input) });
  ctx.live("tool", summarizeTool(name, input), name);
}

export const openaiChatAdapter: ProtocolAdapter = {
  id: "openai-chat",

  classify(method, pathname) {
    if (method === "POST" && /\/chat\/completions$/.test(pathname)) return "metered";
    if (method === "GET" && /\/models(\/.*)?$/.test(pathname)) return "free";
    return null;
  },

  async prepare(body, ctx): Promise<PreparedRequest> {
    const parsed = parseJson(body.toString("utf8"));
    if (!parsed) return { model: "", streaming: false, body };
    const streaming = parsed["stream"] === true;
    const messages = Array.isArray(parsed["messages"]) ? (parsed["messages"] as unknown[]) : [];
    let start = messages.length;
    while (start > 0 && rec(messages[start - 1])["role"] === "tool") start--;
    for (const m of messages.slice(start)) {
      const content = rec(m)["content"];
      ctx.record({ kind: "tool_result", text: ctx.redact(typeof content === "string" ? content : JSON.stringify(content ?? "")) });
    }
    let out = body;
    if (streaming) {
      // The final chunk only carries usage when the request asks for it. The cap depends on it, so the proxy always asks.
      const so = rec(parsed["stream_options"]);
      if (so["include_usage"] !== true) {
        parsed["stream_options"] = { ...so, include_usage: true };
        out = Buffer.from(JSON.stringify(parsed), "utf8");
      }
    }
    return { model: typeof parsed["model"] === "string" ? parsed["model"] : "", streaming, body: out };
  },

  error(kind, message) {
    switch (kind) {
      case "unauthorized": return { status: 401, body: { error: { type: "invalid_request_error", code: "invalid_api_key", message } } };
      case "budget": return { status: 429, body: { error: { type: "insufficient_quota", code: "insufficient_quota", message } } };
      case "unpriced": return { status: 400, body: { error: { type: "invalid_request_error", code: "model_not_found", message } } };
      case "unsupported": return { status: 403, body: { error: { type: "invalid_request_error", code: "unsupported_call", message } } };
      case "upstream": return { status: 502, body: { error: { type: "api_error", code: "upstream_unreachable", message } } };
    }
  },

  isStreamResponse: (contentType) => contentType.includes("text/event-stream"),

  json(body, requestModel, ctx): ObservedResponse {
    const json = parseJson(body.toString("utf8"));
    if (!json) return {};
    for (const choice of Array.isArray(json["choices"]) ? (json["choices"] as unknown[]) : []) {
      const message = rec(rec(choice)["message"]);
      const reasoning = message["reasoning_content"] ?? message["reasoning"];
      if (typeof reasoning === "string" && reasoning.trim() !== "" && !ctx.omitThinking) {
        ctx.record({ kind: "thinking", text: ctx.redact(reasoning) });
        ctx.live("thinking", reasoning);
      }
      if (typeof message["content"] === "string" && message["content"].trim() !== "") {
        ctx.record({ kind: "text", text: ctx.redact(message["content"]) });
        ctx.live("text", message["content"]);
      }
      for (const call of Array.isArray(message["tool_calls"]) ? (message["tool_calls"] as unknown[]) : []) {
        const fn = rec(rec(call)["function"]);
        if (typeof fn["name"] === "string") noteToolCall(fn["name"], typeof fn["arguments"] === "string" ? fn["arguments"] : "", ctx);
      }
    }
    return { model: typeof json["model"] === "string" ? json["model"] : requestModel, ...(json["usage"] ? { usage: chatUsage(rec(json["usage"])) } : {}) };
  },

  stream(requestModel, ctx): StreamObserver {
    let model = requestModel;
    let usage: RequestUsage | undefined;
    let text = "";
    let thinking = "";
    const calls = new Map<number, { name: string; args: string }>();
    const finish = (): void => {
      if (thinking.trim() !== "" && !ctx.omitThinking) ctx.record({ kind: "thinking", text: ctx.redact(thinking) });
      if (text.trim() !== "") ctx.record({ kind: "text", text: ctx.redact(text) });
      for (const c of calls.values()) if (c.name) noteToolCall(c.name, c.args, ctx);
      text = "";
      thinking = "";
      calls.clear();
    };
    const parser = new SseParser((payload) => {
      if (payload.trim() === "[DONE]") return;
      const ev = parseJson(payload);
      if (!ev) return;
      if (typeof ev["model"] === "string") model = ev["model"];
      if (ev["usage"] && typeof ev["usage"] === "object") usage = chatUsage(rec(ev["usage"]));
      for (const choice of Array.isArray(ev["choices"]) ? (ev["choices"] as unknown[]) : []) {
        const delta = rec(rec(choice)["delta"]);
        const reasoning = delta["reasoning_content"] ?? delta["reasoning"];
        if (typeof reasoning === "string" && reasoning !== "") {
          thinking += reasoning;
          if (!ctx.omitThinking && thinking.trim() !== "") ctx.live("thinking", thinking);
        }
        if (typeof delta["content"] === "string" && delta["content"] !== "") {
          text += delta["content"];
          ctx.live("text", text);
        }
        for (const call of Array.isArray(delta["tool_calls"]) ? (delta["tool_calls"] as unknown[]) : []) {
          const c = rec(call);
          const idx = num(c["index"]);
          const fn = rec(c["function"]);
          const cur = calls.get(idx) ?? { name: "", args: "" };
          if (typeof fn["name"] === "string") cur.name += fn["name"];
          if (typeof fn["arguments"] === "string") cur.args += fn["arguments"];
          calls.set(idx, cur);
        }
      }
    });
    return {
      push: (chunk) => parser.push(chunk),
      end: () => {
        parser.end();
        finish();
        return { model, ...(usage ? { usage } : {}) };
      },
    };
  },
};
