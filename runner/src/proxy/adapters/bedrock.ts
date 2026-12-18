import type { RequestUsage } from "../../lib/prices.js";
import { num, parseArgs, parseJson, rec, summarizeTool } from "../sse.js";
import type { AdapterContext, ObservedResponse, PreparedRequest, ProtocolAdapter, StreamObserver } from "../types.js";

/**
 * AWS Bedrock Converse (`POST /model/<id>/converse` and `/converse-stream`), reached with a Bedrock API key sent as a
 * bearer token. In Converse, `usage.inputTokens` does NOT include `cacheReadInputTokens` / `cacheWriteInputTokens`;
 * they are separate counts. A streamed answer is the AWS binary event stream: each frame is
 * [total length][headers length][prelude CRC][headers][payload][message CRC], all big-endian, and the call's usage is in
 * the frame whose `:event-type` header is `metadata`.
 * Reference: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ConverseStream.html
 */
export function converseUsage(u: Record<string, unknown>): RequestUsage {
  return { tokensIn: num(u["inputTokens"]), tokensOut: num(u["outputTokens"]), cacheRead: num(u["cacheReadInputTokens"]), cacheWrite: num(u["cacheWriteInputTokens"]) };
}

export interface EventStreamFrame {
  readonly headers: Readonly<Record<string, string>>;
  readonly payload: Buffer;
}

/** Reads AWS event-stream frames as bytes arrive. A frame split across chunks waits for the rest. */
export class EventStreamDecoder {
  private buf: Buffer = Buffer.alloc(0);

  constructor(private readonly onFrame: (frame: EventStreamFrame) => void) {}

  push(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 12) return;
      const total = this.buf.readUInt32BE(0);
      const headersLen = this.buf.readUInt32BE(4);
      if (total < 16 || headersLen + 16 > total) {
        this.buf = Buffer.alloc(0);
        return;
      }
      if (this.buf.length < total) return;
      const headers: Record<string, string> = {};
      let off = 12;
      const end = 12 + headersLen;
      while (off < end) {
        const nameLen = this.buf.readUInt8(off);
        const name = this.buf.toString("utf8", off + 1, off + 1 + nameLen);
        off += 1 + nameLen;
        const type = this.buf.readUInt8(off);
        off += 1;
        if (type === 7 || type === 6) {
          const len = this.buf.readUInt16BE(off);
          const value = this.buf.toString(type === 7 ? "utf8" : "hex", off + 2, off + 2 + len);
          off += 2 + len;
          headers[name] = value;
        } else {
          const sizes: Record<number, number> = { 0: 0, 1: 0, 2: 1, 3: 2, 4: 4, 5: 8, 8: 8, 9: 16 };
          off += sizes[type] ?? 0;
        }
      }
      this.onFrame({ headers, payload: this.buf.subarray(end, total - 4) });
      this.buf = this.buf.subarray(total);
    }
  }
}

/** Builds one event-stream frame. Used by tests to stand in for the real service. */
export function encodeEventStreamFrame(headers: Readonly<Record<string, string>>, payload: Buffer): Buffer {
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(headers)) {
    const name = Buffer.from(k, "utf8");
    const value = Buffer.from(v, "utf8");
    const len = Buffer.alloc(2);
    len.writeUInt16BE(value.length);
    parts.push(Buffer.from([name.length]), name, Buffer.from([7]), len, value);
  }
  const h = Buffer.concat(parts);
  const total = 16 + h.length + payload.length;
  const prelude = Buffer.alloc(12);
  prelude.writeUInt32BE(total, 0);
  prelude.writeUInt32BE(h.length, 4);
  // The checksums are not read on this side, so the stand-in leaves them zero.
  return Buffer.concat([prelude, h, payload, Buffer.alloc(4)]);
}

const CALL = /^\/model\/([^/]+)\/(converse|converse-stream)$/;

function noteMessage(message: Record<string, unknown>, ctx: AdapterContext): void {
  for (const block of Array.isArray(message["content"]) ? (message["content"] as unknown[]) : []) {
    const b = rec(block);
    if (typeof b["text"] === "string" && b["text"].trim() !== "") {
      ctx.record({ kind: "text", text: ctx.redact(b["text"]) });
      ctx.live("text", b["text"]);
    } else if (b["toolUse"] && typeof b["toolUse"] === "object") {
      const t = rec(b["toolUse"]);
      if (typeof t["name"] === "string") {
        ctx.record({ kind: "tool_use", tool: t["name"], input: ctx.redactUnknown(t["input"]) });
        ctx.live("tool", summarizeTool(t["name"], t["input"]), t["name"]);
      }
    }
  }
}

export const bedrockConverseAdapter: ProtocolAdapter = {
  id: "bedrock-converse",

  classify(method, pathname) {
    return method === "POST" && CALL.test(pathname) ? "metered" : null;
  },

  modelFromPath(pathname) {
    const m = CALL.exec(pathname);
    return m?.[1] ? decodeURIComponent(m[1]) : null;
  },

  async prepare(body, ctx, info): Promise<PreparedRequest> {
    const m = CALL.exec(info.pathname);
    const model = m?.[1] ? decodeURIComponent(m[1]) : "";
    const parsed = parseJson(body.toString("utf8"));
    const messages = parsed && Array.isArray(parsed["messages"]) ? (parsed["messages"] as unknown[]) : [];
    const last = rec(messages[messages.length - 1]);
    for (const block of Array.isArray(last["content"]) ? (last["content"] as unknown[]) : []) {
      const r = rec(rec(block)["toolResult"]);
      if (Object.keys(r).length > 0) ctx.record({ kind: "tool_result", text: ctx.redact(JSON.stringify(r["content"] ?? "")), is_error: r["status"] === "error" });
    }
    return { model, streaming: m?.[2] === "converse-stream", body };
  },

  error(kind, message) {
    // Bedrock names its refusals in the `x-amzn-errortype` header; the body carries the words.
    const status = { unauthorized: 403, budget: 429, unpriced: 400, unsupported: 403, upstream: 502 }[kind];
    return { status, body: { message } };
  },

  isStreamResponse: (contentType) => contentType.includes("eventstream"),

  json(body, requestModel, ctx): ObservedResponse {
    const json = parseJson(body.toString("utf8"));
    if (!json) return {};
    noteMessage(rec(rec(json["output"])["message"]), ctx);
    return { model: requestModel, ...(json["usage"] ? { usage: converseUsage(rec(json["usage"])) } : {}) };
  },

  stream(requestModel, ctx): StreamObserver {
    let usage: RequestUsage | undefined;
    const blocks = new Map<number, { kind: "text" | "thinking" | "tool"; name: string; text: string }>();
    const flush = (idx: number): void => {
      const b = blocks.get(idx);
      if (!b) return;
      blocks.delete(idx);
      if (b.kind === "text" && b.text.trim() !== "") ctx.record({ kind: "text", text: ctx.redact(b.text) });
      else if (b.kind === "thinking" && b.text.trim() !== "" && !ctx.omitThinking) ctx.record({ kind: "thinking", text: ctx.redact(b.text) });
      else if (b.kind === "tool" && b.name) {
        const input = parseArgs(b.text);
        ctx.record({ kind: "tool_use", tool: b.name, input: ctx.redactUnknown(input) });
        ctx.live("tool", summarizeTool(b.name, input), b.name);
      }
    };
    const decoder = new EventStreamDecoder((frame) => {
      const type = frame.headers[":event-type"];
      const data = parseJson(frame.payload.toString("utf8")) ?? {};
      if (type === "metadata") {
        if (data["usage"]) usage = converseUsage(rec(data["usage"]));
      } else if (type === "contentBlockStart") {
        const tool = rec(rec(data["start"])["toolUse"]);
        blocks.set(num(data["contentBlockIndex"]), { kind: typeof tool["name"] === "string" ? "tool" : "text", name: typeof tool["name"] === "string" ? tool["name"] : "", text: "" });
      } else if (type === "contentBlockDelta") {
        const idx = num(data["contentBlockIndex"]);
        const delta = rec(data["delta"]);
        const b = blocks.get(idx) ?? { kind: "text" as const, name: "", text: "" };
        blocks.set(idx, b);
        if (typeof delta["text"] === "string") {
          b.text += delta["text"];
          ctx.live("text", b.text);
        } else if (rec(delta["toolUse"])["input"] !== undefined) {
          b.text += String(rec(delta["toolUse"])["input"]);
        } else if (typeof rec(delta["reasoningContent"])["text"] === "string") {
          b.kind = "thinking";
          b.text += String(rec(delta["reasoningContent"])["text"]);
          if (!ctx.omitThinking && b.text.trim() !== "") ctx.live("thinking", b.text);
        }
      } else if (type === "contentBlockStop") {
        flush(num(data["contentBlockIndex"]));
      }
    });
    return {
      push: (c) => decoder.push(c),
      end: () => {
        for (const idx of [...blocks.keys()]) flush(idx);
        return { model: requestModel, ...(usage ? { usage } : {}) };
      },
    };
  },
};
