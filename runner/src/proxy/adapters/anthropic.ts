import type { RequestUsage } from "../../lib/prices.js";
import { SseParser, num, parseJson, rec, summarizeTool } from "../sse.js";
import type { ObservedResponse, PreparedRequest, ProtocolAdapter, StreamObserver } from "../types.js";

interface ContentBlock {
  readonly type?: string;
  readonly text?: string;
  readonly thinking?: string;
  readonly name?: string;
  readonly input?: unknown;
  readonly content?: unknown;
  readonly is_error?: boolean;
}

interface MessagesPayload {
  model?: string;
  stream?: boolean;
  thinking?: { type?: string; display?: string; [k: string]: unknown };
  messages?: Array<{ role?: string; content?: string | ContentBlock[] }>;
}

function usageFrom(u: Record<string, unknown>): RequestUsage {
  return { tokensIn: num(u["input_tokens"]), tokensOut: num(u["output_tokens"]), cacheRead: num(u["cache_read_input_tokens"]), cacheWrite: num(u["cache_creation_input_tokens"]) };
}

/** Anthropic Messages API (`POST /v1/messages`). Also carries the live owner notes into the next request. */
export const anthropicAdapter: ProtocolAdapter = {
  id: "anthropic",

  classify(method, pathname) {
    // Everything else the tool asks for (model lists, token counts) is free and passes through.
    return method === "POST" && /^(\/v1)?\/messages$/.test(pathname) ? "metered" : "free";
  },

  async prepare(rawBody, ctx): Promise<PreparedRequest> {
    let forwardBody = rawBody;
    let model = "";
    let streaming = false;
    if (rawBody.length === 0) return { model, streaming, body: forwardBody };
    await ctx.refreshSteers();
    try {
      const parsed = JSON.parse(rawBody.toString("utf8")) as MessagesPayload;
      model = typeof parsed.model === "string" ? parsed.model : "";
      streaming = parsed.stream === true;
      // Newer Claude models return their thinking blocks with the text left out unless the request asks for a
      // summary (platform.claude.com/docs/en/build-with-claude/thinking: "display" defaults to "omitted"). The
      // agent's tool never asks, so the factory asks for it here, once, for every harness that goes through this
      // proxy. The tool often sends "omitted" itself (a headless tool has no screen to show it on), so that value is
      // replaced too; the factory shows thinking in its own views. A run kept private from a public repo keeps
      // thinking off the record, so it does not ask there.
      if (!ctx.omitThinking && parsed.thinking !== undefined && parsed.thinking !== null && typeof parsed.thinking === "object"
        && (parsed.thinking.type === "adaptive" || parsed.thinking.type === "enabled") && (parsed.thinking.display === undefined || parsed.thinking.display === "omitted")) {
        parsed.thinking.display = "summarized";
        forwardBody = Buffer.from(JSON.stringify(parsed), "utf8");
      }
      const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
      const last = msgs[msgs.length - 1];
      if (last && last.role === "user" && Array.isArray(last.content)) {
        const hasToolResult = last.content.some((b) => b.type === "tool_result");
        for (const block of last.content) {
          if (block.type === "tool_result") {
            const rawContent = typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? "");
            ctx.record({ kind: "tool_result", text: ctx.redact(rawContent), is_error: block.is_error === true });
          }
        }
        if (hasToolResult) {
          const batch = ctx.takeSteers();
          for (const s of batch) {
            last.content.push({ type: "text", text: `[Live note from repo owner while you are working]: ${s.note}` });
            ctx.record({ kind: "steer", text: ctx.redact(s.note) });
            ctx.live("steer", `Owner note delivered: ${s.note}`);
            await ctx.steerDelivered(s);
          }
          if (batch.length > 0) forwardBody = Buffer.from(JSON.stringify(parsed), "utf8");
        }
      }
    } catch {
      // non-JSON body
    }
    return { model, streaming, body: forwardBody };
  },

  error(kind, message) {
    const status = { unauthorized: 401, budget: 429, unpriced: 400, unsupported: 403, upstream: 502 }[kind];
    const type = { unauthorized: "authentication_error", budget: "rate_limit_error", unpriced: "invalid_request_error", unsupported: "permission_error", upstream: "api_error" }[kind];
    return { status, body: { type: "error", error: { type, message } } };
  },

  isStreamResponse: (contentType) => contentType.includes("text/event-stream"),

  json(body, requestModel, ctx): ObservedResponse {
    const json = parseJson(body.toString("utf8"));
    if (!json) return {};
    const usage = json["usage"] ? usageFrom(rec(json["usage"])) : undefined;
    const content = Array.isArray(json["content"]) ? (json["content"] as ContentBlock[]) : [];
    for (const block of content) {
      if (block.type === "thinking" && typeof block.thinking === "string") {
        // A thinking block whose text was left out says nothing, so it is neither recorded nor shown.
        if (block.thinking.trim() !== "" && !ctx.omitThinking) {
          ctx.record({ kind: "thinking", text: ctx.redact(block.thinking) });
          ctx.live("thinking", block.thinking);
        }
      } else if (block.type === "text" && typeof block.text === "string") {
        ctx.record({ kind: "text", text: ctx.redact(block.text) });
        ctx.live("text", block.text);
      } else if (block.type === "tool_use" && typeof block.name === "string") {
        ctx.record({ kind: "tool_use", tool: block.name, input: ctx.redactUnknown(block.input) });
        ctx.live("tool", summarizeTool(block.name, block.input), block.name);
      }
    }
    return { model: typeof json["model"] === "string" ? json["model"] : requestModel, ...(usage ? { usage } : {}) };
  },

  stream(requestModel, ctx): StreamObserver {
    let model = requestModel;
    let usage: RequestUsage | undefined;
    const blocks = new Map<number, { type: string; name?: string; text: string; inputJson: string }>();
    const parser = new SseParser((payload) => {
      if (payload === "[DONE]") return;
      const ev = parseJson(payload);
      if (!ev) return;
      const evType = ev["type"];
      if (evType === "message_start") {
        const msg = rec(ev["message"]);
        if (typeof msg["model"] === "string") model = msg["model"];
        if (msg["usage"]) usage = usageFrom(rec(msg["usage"]));
      } else if (evType === "content_block_start") {
        const idx = num(ev["index"]);
        const cb = rec(ev["content_block"]);
        if (typeof cb["type"] === "string") blocks.set(idx, { type: cb["type"], ...(typeof cb["name"] === "string" ? { name: cb["name"] } : {}), text: "", inputJson: "" });
      } else if (evType === "content_block_delta") {
        const b = blocks.get(num(ev["index"]));
        const delta = rec(ev["delta"]);
        if (!b) return;
        if (delta["type"] === "text_delta" && typeof delta["text"] === "string") {
          b.text += delta["text"];
          ctx.live("text", b.text);
        } else if (delta["type"] === "thinking_delta" && typeof delta["thinking"] === "string") {
          b.text += delta["thinking"];
          // Shown as it is written, one line that grows, like the words the agent says.
          if (b.text.trim() !== "" && !ctx.omitThinking) ctx.live("thinking", b.text);
        } else if (delta["type"] === "input_json_delta" && typeof delta["partial_json"] === "string") {
          b.inputJson += delta["partial_json"];
        }
      } else if (evType === "content_block_stop") {
        const b = blocks.get(num(ev["index"]));
        if (!b) return;
        if (b.type === "thinking") {
          if (b.text.trim() !== "" && !ctx.omitThinking) {
            ctx.record({ kind: "thinking", text: ctx.redact(b.text) });
            ctx.live("thinking", b.text);
          }
        } else if (b.type === "text") {
          ctx.record({ kind: "text", text: ctx.redact(b.text) });
        } else if (b.type === "tool_use" && b.name) {
          let parsedInput: unknown = b.inputJson;
          try {
            parsedInput = b.inputJson ? JSON.parse(b.inputJson) : {};
          } catch {
            // keep raw string
          }
          ctx.record({ kind: "tool_use", tool: b.name, input: ctx.redactUnknown(parsedInput) });
          ctx.live("tool", summarizeTool(b.name, parsedInput), b.name);
        }
      } else if (evType === "message_delta") {
        const u = rec(ev["usage"]);
        if (typeof u["output_tokens"] === "number") usage = { tokensIn: 0, cacheRead: 0, cacheWrite: 0, ...usage, tokensOut: u["output_tokens"] };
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
