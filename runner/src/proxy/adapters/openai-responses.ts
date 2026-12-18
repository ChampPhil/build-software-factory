import type { RequestUsage } from "../../lib/prices.js";
import { SseParser, num, parseArgs, parseJson, rec, summarizeTool } from "../sse.js";
import type { AdapterContext, ObservedResponse, PreparedRequest, ProtocolAdapter, StreamObserver } from "../types.js";

/**
 * OpenAI Responses API (`POST /v1/responses`), used by Codex and by OpenCode's `openai` provider.
 * Usage is in `response.usage` of the `response.completed` event: `input_tokens` counts cached tokens too
 * (`input_tokens_details.cached_tokens` is a subset of it) and `output_tokens` counts reasoning tokens too
 * (`output_tokens_details.reasoning_tokens` is a subset), so neither subset is added on top.
 * Reference: https://platform.openai.com/docs/api-reference/responses/object#responses/object-usage
 */
export function responsesUsage(u: Record<string, unknown>): RequestUsage {
  const cached = num(rec(u["input_tokens_details"])["cached_tokens"]);
  return { tokensIn: Math.max(0, num(u["input_tokens"]) - cached), tokensOut: num(u["output_tokens"]), cacheRead: cached, cacheWrite: 0 };
}

function itemText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) return output.map((p) => (typeof p === "string" ? p : typeof rec(p)["text"] === "string" ? String(rec(p)["text"]) : "")).join("");
  return JSON.stringify(output ?? "");
}

/** Records what a finished output item says: words, thinking, or a tool call. */
function noteItem(item: Record<string, unknown>, ctx: AdapterContext): void {
  const type = item["type"];
  if (type === "message") {
    const text = (Array.isArray(item["content"]) ? (item["content"] as unknown[]) : []).map((c) => (typeof rec(c)["text"] === "string" ? String(rec(c)["text"]) : "")).join("");
    if (text.trim() !== "") ctx.record({ kind: "text", text: ctx.redact(text) });
  } else if (type === "reasoning") {
    const text = (Array.isArray(item["summary"]) ? (item["summary"] as unknown[]) : []).map((c) => (typeof rec(c)["text"] === "string" ? String(rec(c)["text"]) : "")).join("\n");
    if (text.trim() !== "" && !ctx.omitThinking) {
      ctx.record({ kind: "thinking", text: ctx.redact(text) });
      ctx.live("thinking", text);
    }
  } else if (type === "function_call" && typeof item["name"] === "string") {
    const input = parseArgs(typeof item["arguments"] === "string" ? item["arguments"] : "");
    ctx.record({ kind: "tool_use", tool: item["name"], input: ctx.redactUnknown(input) });
    ctx.live("tool", summarizeTool(item["name"], input), item["name"]);
  } else if (type === "custom_tool_call" && typeof item["name"] === "string") {
    const input = typeof item["input"] === "string" ? item["input"] : item["input"];
    ctx.record({ kind: "tool_use", tool: item["name"], input: ctx.redactUnknown(input) });
    ctx.live("tool", summarizeTool(item["name"], { command: typeof input === "string" ? input : undefined }), item["name"]);
  } else if (type === "local_shell_call") {
    const command = rec(item["action"])["command"];
    const text = Array.isArray(command) ? command.join(" ") : typeof command === "string" ? command : "";
    ctx.record({ kind: "tool_use", tool: "shell", input: ctx.redactUnknown({ command: text }) });
    ctx.live("tool", summarizeTool("shell", { command: text }), "shell");
  }
}

function noteResponse(response: Record<string, unknown>, ctx: AdapterContext): void {
  for (const item of Array.isArray(response["output"]) ? (response["output"] as unknown[]) : []) noteItem(rec(item), ctx);
}

export const openaiResponsesAdapter: ProtocolAdapter = {
  id: "openai-responses",

  classify(method, pathname) {
    // `/responses/compact` is how Codex shortens a long conversation; it spends tokens and reports usage like any call.
    if (method === "POST" && /^(\/v1)?\/responses(\/compact)?$/.test(pathname)) return "metered";
    if (method === "GET" && /^(\/v1)?\/models(\/.*)?$/.test(pathname)) return "free";
    return null;
  },

  async prepare(body, ctx): Promise<PreparedRequest> {
    const parsed = parseJson(body.toString("utf8"));
    if (!parsed) return { model: "", streaming: false, body };
    const input = Array.isArray(parsed["input"]) ? (parsed["input"] as unknown[]) : [];
    // The results of the tool calls the agent just ran are the tail of the input, after the last thing the model said.
    let start = input.length;
    while (start > 0 && /_output$/.test(String(rec(input[start - 1])["type"]))) start--;
    for (const item of input.slice(start)) ctx.record({ kind: "tool_result", text: ctx.redact(itemText(rec(item)["output"])) });
    return { model: typeof parsed["model"] === "string" ? parsed["model"] : "", streaming: parsed["stream"] === true, body };
  },

  error(kind, message) {
    // `insufficient_quota` is the answer Codex stops on without retrying: one request, no storm.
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
    noteResponse(json, ctx);
    return { model: typeof json["model"] === "string" ? json["model"] : requestModel, ...(json["usage"] ? { usage: responsesUsage(rec(json["usage"])) } : {}) };
  },

  stream(requestModel, ctx): StreamObserver {
    let model = requestModel;
    let usage: RequestUsage | undefined;
    const text = new Map<string, string>();
    const parser = new SseParser((payload) => {
      const ev = parseJson(payload);
      if (!ev) return;
      const type = ev["type"];
      if (type === "response.output_text.delta" && typeof ev["delta"] === "string") {
        const key = typeof ev["item_id"] === "string" ? ev["item_id"] : "";
        const acc = (text.get(key) ?? "") + ev["delta"];
        text.set(key, acc);
        ctx.live("text", acc);
      } else if (type === "response.reasoning_summary_text.delta" && typeof ev["delta"] === "string" && !ctx.omitThinking) {
        const key = `r:${typeof ev["item_id"] === "string" ? ev["item_id"] : ""}`;
        const acc = (text.get(key) ?? "") + ev["delta"];
        text.set(key, acc);
        if (acc.trim() !== "") ctx.live("thinking", acc);
      } else if (type === "response.output_item.done") {
        noteItem(rec(ev["item"]), ctx);
      } else if (type === "response.completed" || type === "response.incomplete" || type === "response.failed") {
        const response = rec(ev["response"]);
        if (typeof response["model"] === "string") model = response["model"];
        if (response["usage"]) usage = responsesUsage(rec(response["usage"]));
      }
    });
    return {
      push: (chunk) => parser.push(chunk),
      end: () => {
        parser.end();
        return { model, ...(usage ? { usage } : {}) };
      },
    };
  },
};
