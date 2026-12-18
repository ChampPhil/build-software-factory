import type { RequestUsage } from "../../lib/prices.js";
import { SseParser, num, parseJson, rec, summarizeTool } from "../sse.js";
import type { AdapterContext, ObservedResponse, PreparedRequest, ProtocolAdapter, StreamObserver } from "../types.js";

/**
 * Gemini native API: `POST /v1beta/models/<model>:generateContent` and `:streamGenerateContent?alt=sse`
 * (Vertex's express mode uses the same bodies under `/v1/publishers/google/models/<model>:...`).
 * Field names are from Google's REST reference, https://ai.google.dev/api/generate-content (UsageMetadata), read
 * 2026-12-17: `promptTokenCount` is the whole effective prompt and so includes `cachedContentTokenCount`;
 * `candidatesTokenCount` is the answer; `thoughtsTokenCount` is thinking and is billed at the output rate;
 * `toolUsePromptTokenCount` is prompt text added by a built-in tool and is billed as input; and
 * `totalTokenCount` = prompt + tool-use prompt + thoughts + candidates.
 */
export function geminiUsage(u: Record<string, unknown>): RequestUsage {
  const cached = num(u["cachedContentTokenCount"]);
  return {
    tokensIn: Math.max(0, num(u["promptTokenCount"]) - cached) + num(u["toolUsePromptTokenCount"]),
    tokensOut: num(u["candidatesTokenCount"]) + num(u["thoughtsTokenCount"]),
    cacheRead: cached,
    cacheWrite: 0,
  };
}

const MODEL_CALL = /\/models\/([^/:]+):(stream)?[gG]enerateContent$/;

function noteParts(parts: unknown, ctx: AdapterContext, thinkingAcc?: { text: string }): void {
  for (const part of Array.isArray(parts) ? (parts as unknown[]) : []) {
    const p = rec(part);
    if (typeof p["text"] === "string" && p["text"] !== "") {
      if (p["thought"] === true) {
        if (ctx.omitThinking) continue;
        if (thinkingAcc) thinkingAcc.text += p["text"];
        ctx.record({ kind: "thinking", text: ctx.redact(p["text"]) });
        ctx.live("thinking", thinkingAcc ? thinkingAcc.text : p["text"]);
      } else {
        ctx.record({ kind: "text", text: ctx.redact(p["text"]) });
        ctx.live("text", p["text"]);
      }
    } else if (p["functionCall"] && typeof p["functionCall"] === "object") {
      const call = rec(p["functionCall"]);
      if (typeof call["name"] === "string") {
        ctx.record({ kind: "tool_use", tool: call["name"], input: ctx.redactUnknown(call["args"]) });
        ctx.live("tool", summarizeTool(call["name"], call["args"]), call["name"]);
      }
    }
  }
}

function noteCandidates(chunk: Record<string, unknown>, ctx: AdapterContext, thinkingAcc?: { text: string }): void {
  for (const cand of Array.isArray(chunk["candidates"]) ? (chunk["candidates"] as unknown[]) : []) noteParts(rec(rec(cand)["content"])["parts"], ctx, thinkingAcc);
}

export const geminiAdapter: ProtocolAdapter = {
  id: "gemini",

  classify(method, pathname) {
    if (method === "POST" && MODEL_CALL.test(pathname)) return "metered";
    // Counting tokens or listing models costs nothing.
    if (method === "POST" && /\/models\/[^/:]+:countTokens$/.test(pathname)) return "free";
    if (method === "GET" && /\/models(\/[^/]*)?$/.test(pathname)) return "free";
    return null;
  },

  modelFromPath(pathname) {
    const m = MODEL_CALL.exec(pathname);
    return m?.[1] ? decodeURIComponent(m[1]) : null;
  },

  async prepare(body, ctx, info): Promise<PreparedRequest> {
    const m = MODEL_CALL.exec(info.pathname);
    const model = m?.[1] ? decodeURIComponent(m[1]) : "";
    const streaming = m?.[2] === "stream";
    const parsed = parseJson(body.toString("utf8"));
    const contents = parsed && Array.isArray(parsed["contents"]) ? (parsed["contents"] as unknown[]) : [];
    // The results of the tools the agent just ran are the function responses in the last turn it sent.
    const last = rec(contents[contents.length - 1]);
    for (const part of Array.isArray(last["parts"]) ? (last["parts"] as unknown[]) : []) {
      const fr = rec(rec(part)["functionResponse"]);
      if (Object.keys(fr).length > 0) ctx.record({ kind: "tool_result", text: ctx.redact(JSON.stringify(fr["response"] ?? "")) });
    }
    return { model, streaming, body };
  },

  error(kind, message) {
    const spec = {
      unauthorized: [401, "UNAUTHENTICATED"],
      budget: [429, "RESOURCE_EXHAUSTED"],
      unpriced: [400, "INVALID_ARGUMENT"],
      unsupported: [403, "PERMISSION_DENIED"],
      upstream: [502, "UNAVAILABLE"],
    } as const;
    const [status, name] = spec[kind];
    return { status, body: { error: { code: status, message, status: name } } };
  },

  isStreamResponse: (contentType) => contentType.includes("text/event-stream"),

  json(body, requestModel, ctx): ObservedResponse {
    // A stream asked for without `alt=sse` arrives as one JSON array of chunks; a plain call as one object.
    let chunks: unknown[] = [];
    try {
      const v = JSON.parse(body.toString("utf8")) as unknown;
      chunks = Array.isArray(v) ? v : [v];
    } catch {
      return {};
    }
    let usage: RequestUsage | undefined;
    let model = requestModel;
    for (const c of chunks) {
      const chunk = rec(c);
      noteCandidates(chunk, ctx);
      if (chunk["usageMetadata"]) usage = geminiUsage(rec(chunk["usageMetadata"]));
      if (typeof chunk["modelVersion"] === "string") model = chunk["modelVersion"];
    }
    return { model, ...(usage ? { usage } : {}) };
  },

  stream(requestModel, ctx): StreamObserver {
    let model = requestModel;
    let usage: RequestUsage | undefined;
    const thinking = { text: "" };
    const parser = new SseParser((payload) => {
      const chunk = parseJson(payload);
      if (!chunk) return;
      noteCandidates(chunk, ctx, thinking);
      // Every chunk may repeat the running total; the last one is the call's.
      if (chunk["usageMetadata"] && typeof chunk["usageMetadata"] === "object") usage = geminiUsage(rec(chunk["usageMetadata"]));
      if (typeof chunk["modelVersion"] === "string") model = chunk["modelVersion"];
    });
    return {
      push: (c) => parser.push(c),
      end: () => {
        parser.end();
        return { model, ...(usage ? { usage } : {}) };
      },
    };
  },
};
