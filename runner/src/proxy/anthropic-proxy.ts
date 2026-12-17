import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { LiveLine, TrajectoryEvent } from "@bsf/shared";
import { priceRequest, type RequestUsage } from "../lib/prices.js";
import { redactValues } from "../lib/redact.js";
import { ClaudeOAuthTokenManager, isClaudeOAuthSecret } from "../harness/claude-oauth.js";

const MAX_TOOL_OUTPUT_BYTES = 32 * 1024;
const DEFAULT_UPSTREAM = "https://api.anthropic.com";

export interface SteerNote {
  readonly id: string;
  readonly note: string;
}

export interface ProxyOptions {
  readonly realApiKey: string;
  readonly authMode?: "api_key" | "oauth";
  readonly billingMode?: "api" | "subscription";
  readonly role: TrajectoryEvent["role"];
  readonly budgetUsd: number;
  readonly initialSpentUsd?: number;
  readonly secrets?: readonly string[];
  readonly upstreamBaseUrl?: string;
  readonly bindHost?: string;
  readonly budgetFile?: string;
  readonly omitThinking?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly pollSteer?: () => Promise<readonly SteerNote[]>;
  readonly onSteerDelivered?: (note: SteerNote) => void | Promise<void>;
  readonly onLiveEvent?: (event: LiveLine, spentUsd: number) => void;
}

export interface RunningProxy {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly spentUsd: () => number;
  readonly turns: () => number;
  readonly deliveredSteers: () => readonly string[];
  readonly trajectory: () => readonly TrajectoryEvent[];
  readonly exportTrajectoryGz: () => Buffer;
  readonly close: () => Promise<void>;
}

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  return `${buf.subarray(0, maxBytes).toString("utf8")}\n...[truncated ${buf.length - maxBytes} bytes]`;
}

function redactUnknown(val: unknown, secrets: readonly string[]): unknown {
  if (typeof val === "string") return redactValues(truncateUtf8(val, MAX_TOOL_OUTPUT_BYTES), secrets);
  if (Array.isArray(val)) return val.map((v) => redactUnknown(v, secrets));
  if (val !== null && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = redactUnknown(v, secrets);
    }
    return out;
  }
  return val;
}

interface MessageContentBlock {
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
  messages?: Array<{
    role?: string;
    content?: string | MessageContentBlock[];
  }>;
}

export async function startAnthropicProxy(opts: ProxyOptions): Promise<RunningProxy> {
  const token = `bsf-tok-${randomBytes(16).toString("hex")}`;
  const upstream = (opts.upstreamBaseUrl ?? DEFAULT_UPSTREAM).replace(/\/+$/, "");
  const bindHost = opts.bindHost ?? "127.0.0.1";
  const fetchImpl = opts.fetchImpl ?? fetch;
  const secrets = [...(opts.secrets ?? []), opts.realApiKey, token].filter((s) => s.length >= 6);
  const useOAuth = opts.authMode === "oauth" || isClaudeOAuthSecret(opts.realApiKey);
  const oauthManager = useOAuth
    ? new ClaudeOAuthTokenManager(opts.realApiKey, {
        fetchImpl,
        onNewSecret: (s) => {
          if (s.length >= 6 && !secrets.includes(s)) secrets.push(s);
        },
      })
    : null;

  let spent = opts.initialSpentUsd ?? 0;
  let turnCount = 0;
  const events: TrajectoryEvent[] = [];
  const pendingSteers: SteerNote[] = [];
  const seenSteerIds = new Set<string>();
  const deliveredNotes: string[] = [];

  const emitLive = (kind: LiveLine["kind"], rawText: string, tool?: string): void => {
    const text = redactValues(rawText, secrets).slice(0, 600);
    opts.onLiveEvent?.({ at: new Date().toISOString(), kind, text, ...(tool ? { tool } : {}) }, spent);
  };

  const writeBudgetFile = (): void => {
    if (!opts.budgetFile) return;
    const pct = opts.budgetUsd > 0 ? Math.min(100, Math.round((spent / opts.budgetUsd) * 100)) : 100;
    try {
      writeFileSync(opts.budgetFile, `Spent $${spent.toFixed(2)} of $${opts.budgetUsd.toFixed(2)} limit (${pct}%)\n`, "utf8");
    } catch {
      // Non-fatal
    }
  };
  writeBudgetFile();

  let pollTimer: NodeJS.Timeout | undefined;
  const refreshSteers = async (): Promise<void> => {
    if (!opts.pollSteer) return;
    try {
      const notes = await opts.pollSteer();
      for (const n of notes) {
        if (!seenSteerIds.has(n.id)) {
          seenSteerIds.add(n.id);
          pendingSteers.push(n);
        }
      }
    } catch {
      // ignore transient poll errors
    }
  };
  if (opts.pollSteer) {
    pollTimer = setInterval(() => void refreshSteers(), 4_000);
    pollTimer.unref();
  }

  const recordUsage = (model: string, u: Partial<RequestUsage>): void => {
    const usage: RequestUsage = {
      tokensIn: u.tokensIn ?? 0,
      tokensOut: u.tokensOut ?? 0,
      cacheRead: u.cacheRead ?? 0,
      cacheWrite: u.cacheWrite ?? 0,
      ...(u.cacheWrite1h !== undefined ? { cacheWrite1h: u.cacheWrite1h } : {}),
    };
    const cost = priceRequest(model, usage) ?? 0;
    if (cost > 0 || usage.tokensIn > 0 || usage.tokensOut > 0) {
      spent = Math.round((spent + cost) * 1_000_000) / 1_000_000;
      events.push({
        at: new Date().toISOString(),
        turn: turnCount,
        role: opts.role,
        kind: "usage",
        tokens_in: usage.tokensIn,
        tokens_out: usage.tokensOut,
        cache_read: usage.cacheRead,
        cache_write: usage.cacheWrite,
        cost_usd: cost,
      });
      writeBudgetFile();
    }
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const suppliedKey =
      (typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : "") ||
      (typeof req.headers["authorization"] === "string" ? req.headers["authorization"].replace(/^Bearer\s+/i, "") : "");
    if (suppliedKey !== token) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "Invalid proxy token." } }));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    const rawBody = Buffer.concat(chunks);
    const reqPath = req.url ?? "/";
    const isMessages = req.method === "POST" && reqPath.split("?")[0] === "/v1/messages";

    if (isMessages && opts.billingMode !== "subscription" && opts.budgetUsd - spent <= 0.01) {
      emitLive("error", `Factory budget cap reached ($${spent.toFixed(2)} / $${opts.budgetUsd.toFixed(2)}).`);
      res.writeHead(429, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          type: "error",
          error: {
            type: "rate_limit_error",
            message: `Factory budget cap reached ($${spent.toFixed(2)} of $${opts.budgetUsd.toFixed(2)}).`,
          },
        }),
      );
      return;
    }

    let forwardBody = rawBody;
    let modelName = "";
    let isStreaming = false;

    if (isMessages && rawBody.length > 0) {
      turnCount++;
      await refreshSteers();
      try {
        const parsed = JSON.parse(rawBody.toString("utf8")) as MessagesPayload;
        modelName = typeof parsed.model === "string" ? parsed.model : "";
        isStreaming = parsed.stream === true;
        // Newer Claude models return their thinking blocks with the text left out unless the request asks for a
        // summary (platform.claude.com/docs/en/build-with-claude/thinking: "display" defaults to "omitted"). The
        // agent's tool never asks, so the factory asks for it here, once, for every harness that goes through this
        // proxy. The tool often sends "omitted" itself (a headless tool has no screen to show it on), so that value is
        // replaced too; the factory shows thinking in its own views. A run kept private from a public repo keeps
        // thinking off the record, so it does not ask there.
        if (!opts.omitThinking && parsed.thinking !== undefined && parsed.thinking !== null && typeof parsed.thinking === "object"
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
              events.push({
                at: new Date().toISOString(),
                turn: turnCount,
                role: opts.role,
                kind: "tool_result",
                text: redactValues(truncateUtf8(rawContent, MAX_TOOL_OUTPUT_BYTES), secrets),
                is_error: block.is_error === true,
              });
            }
          }
          if (hasToolResult && pendingSteers.length > 0) {
            const batch = pendingSteers.splice(0, pendingSteers.length);
            for (const s of batch) {
              last.content.push({ type: "text", text: `[Live note from repo owner while you are working]: ${s.note}` });
              deliveredNotes.push(s.note);
              events.push({ at: new Date().toISOString(), turn: turnCount, role: opts.role, kind: "steer", text: redactValues(s.note, secrets) });
              emitLive("steer", `Owner note delivered: ${s.note}`);
              await opts.onSteerDelivered?.(s);
            }
            forwardBody = Buffer.from(JSON.stringify(parsed), "utf8");
          }
        }
      } catch {
        // non-JSON body
      }
    }

    const outHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (lower === "host" || lower === "content-length" || lower === "x-api-key" || lower === "authorization" || lower === "connection") continue;
      outHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
    }
    if (useOAuth && oauthManager) {
      const accessToken = await oauthManager.getAccessToken();
      outHeaders["authorization"] = `Bearer ${accessToken}`;
      const existingBeta = outHeaders["anthropic-beta"] ?? "";
      if (!existingBeta.includes("oauth-2025-04-20")) {
        outHeaders["anthropic-beta"] = existingBeta ? `${existingBeta},oauth-2025-04-20` : "oauth-2025-04-20";
      }
    } else {
      outHeaders["x-api-key"] = opts.realApiKey;
    }

    let upRes = await fetchImpl(`${upstream}${reqPath}`, {
      method: req.method ?? "POST",
      headers: outHeaders,
      ...(req.method !== "GET" && req.method !== "HEAD" ? { body: new Uint8Array(forwardBody) } : {}),
    });

    // If an OAuth access token expired mid-run, refresh once and retry transparently.
    if (upRes.status === 401 && useOAuth && oauthManager) {
      const refreshed = await oauthManager.getAccessToken(true);
      outHeaders["authorization"] = `Bearer ${refreshed}`;
      upRes = await fetchImpl(`${upstream}${reqPath}`, {
        method: req.method ?? "POST",
        headers: outHeaders,
        ...(req.method !== "GET" && req.method !== "HEAD" ? { body: new Uint8Array(forwardBody) } : {}),
      });
    }

    const respHeaders: Record<string, string> = {};
    upRes.headers.forEach((v, k) => {
      const lower = k.toLowerCase();
      if (lower === "transfer-encoding" || lower === "content-encoding" || lower === "content-length") return;
      respHeaders[k] = v;
    });
    res.writeHead(upRes.status, respHeaders);

    if (!upRes.body) {
      res.end();
      return;
    }
    if (!isMessages || !upRes.ok) {
      res.end(Buffer.from(await upRes.arrayBuffer()));
      return;
    }

    if (!isStreaming) {
      const buf = Buffer.from(await upRes.arrayBuffer());
      res.end(buf);
      try {
        const json = JSON.parse(buf.toString("utf8")) as {
          model?: string;
          content?: MessageContentBlock[];
          usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
        };
        if (json.usage) {
          recordUsage(json.model ?? modelName, {
            tokensIn: json.usage.input_tokens ?? 0,
            tokensOut: json.usage.output_tokens ?? 0,
            cacheRead: json.usage.cache_read_input_tokens ?? 0,
            cacheWrite: json.usage.cache_creation_input_tokens ?? 0,
          });
        }
        for (const block of json.content ?? []) {
          if (block.type === "thinking" && typeof block.thinking === "string") {
            // A thinking block whose text was left out says nothing, so it is neither recorded nor shown.
            if (block.thinking.trim() !== "") {
              if (!opts.omitThinking) events.push({ at: new Date().toISOString(), turn: turnCount, role: opts.role, kind: "thinking", text: redactValues(block.thinking, secrets) });
              if (!opts.omitThinking) emitLive("thinking", block.thinking);
            }
          } else if (block.type === "text" && typeof block.text === "string") {
            events.push({ at: new Date().toISOString(), turn: turnCount, role: opts.role, kind: "text", text: redactValues(block.text, secrets) });
            emitLive("text", block.text);
          } else if (block.type === "tool_use" && typeof block.name === "string") {
            events.push({ at: new Date().toISOString(), turn: turnCount, role: opts.role, kind: "tool_use", tool: block.name, input: redactUnknown(block.input, secrets) });
            emitLive("tool", summarizeTool(block.name, block.input), block.name);
          }
        }
      } catch {
        // ignore
      }
      return;
    }

    const reader = upRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    let sseModel = modelName;
    let accUsage: RequestUsage = { tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheWrite: 0 };
    const blocks = new Map<number, { type: string; name?: string; text: string; inputJson: string }>();

    const processSseEvent = (rawEvent: string): void => {
      const dataLines = rawEvent.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
      if (dataLines.length === 0) return;
      const payload = dataLines.join("\n");
      if (payload === "[DONE]") return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(payload) as Record<string, unknown>;
      } catch {
        return;
      }
      const evType = ev["type"];
      if (evType === "message_start") {
        const msg = ev["message"] as { model?: string; usage?: Record<string, number> } | undefined;
        if (typeof msg?.model === "string") sseModel = msg.model;
        if (msg?.usage) {
          accUsage = {
            tokensIn: msg.usage["input_tokens"] ?? 0,
            tokensOut: msg.usage["output_tokens"] ?? 0,
            cacheRead: msg.usage["cache_read_input_tokens"] ?? 0,
            cacheWrite: msg.usage["cache_creation_input_tokens"] ?? 0,
          };
        }
      } else if (evType === "content_block_start") {
        const idx = Number(ev["index"] ?? 0);
        const cb = ev["content_block"] as { type?: string; name?: string } | undefined;
        if (cb?.type) blocks.set(idx, { type: cb.type, ...(cb.name ? { name: cb.name } : {}), text: "", inputJson: "" });
      } else if (evType === "content_block_delta") {
        const idx = Number(ev["index"] ?? 0);
        const delta = ev["delta"] as { type?: string; text?: string; thinking?: string; partial_json?: string } | undefined;
        const b = blocks.get(idx);
        if (!b || !delta) return;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          b.text += delta.text;
          emitLive("text", b.text);
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          b.text += delta.thinking;
          // Shown as it is written, one line that grows, like the words the agent says.
          if (b.text.trim() !== "" && !opts.omitThinking) emitLive("thinking", b.text);
        } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          b.inputJson += delta.partial_json;
        }
      } else if (evType === "content_block_stop") {
        const idx = Number(ev["index"] ?? 0);
        const b = blocks.get(idx);
        if (!b) return;
        if (b.type === "thinking") {
          if (b.text.trim() !== "") {
            if (!opts.omitThinking) events.push({ at: new Date().toISOString(), turn: turnCount, role: opts.role, kind: "thinking", text: redactValues(b.text, secrets) });
            if (!opts.omitThinking) emitLive("thinking", b.text);
          }
        } else if (b.type === "text") {
          events.push({ at: new Date().toISOString(), turn: turnCount, role: opts.role, kind: "text", text: redactValues(b.text, secrets) });
        } else if (b.type === "tool_use" && b.name) {
          let parsedInput: unknown = b.inputJson;
          try {
            parsedInput = b.inputJson ? JSON.parse(b.inputJson) : {};
          } catch {
            // keep raw string
          }
          events.push({ at: new Date().toISOString(), turn: turnCount, role: opts.role, kind: "tool_use", tool: b.name, input: redactUnknown(parsedInput, secrets) });
          emitLive("tool", summarizeTool(b.name, parsedInput), b.name);
        }
      } else if (evType === "message_delta") {
        const u = ev["usage"] as Record<string, number> | undefined;
        if (u && typeof u["output_tokens"] === "number") accUsage = { ...accUsage, tokensOut: u["output_tokens"] };
      }
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          res.write(value);
          sseBuf += decoder.decode(value, { stream: true });
          const parts = sseBuf.split(/\r?\n\r?\n/);
          sseBuf = parts.pop() ?? "";
          for (const p of parts) processSseEvent(p);
        }
      }
      if (sseBuf.trim() !== "") processSseEvent(sseBuf);
      recordUsage(sseModel, accUsage);
    } finally {
      res.end();
    }
  };

  const server: Server = createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: String(err) } }));
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, bindHost, () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;

  return {
    url: `http://${bindHost}:${port}`,
    port,
    token,
    spentUsd: () => spent,
    turns: () => turnCount,
    deliveredSteers: () => [...deliveredNotes],
    trajectory: () => [...events],
    exportTrajectoryGz: () => {
      const jsonl = events.map((e) => JSON.stringify(e)).join("\n") + (events.length > 0 ? "\n" : "");
      return gzipSync(Buffer.from(jsonl, "utf8"), { level: 9 });
    },
    close: async () => {
      if (pollTimer) clearInterval(pollTimer);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function summarizeTool(name: string, input: unknown): string {
  if (input !== null && typeof input === "object") {
    const rec = input as Record<string, unknown>;
    const detail =
      (typeof rec["command"] === "string" && rec["command"]) ||
      (typeof rec["file_path"] === "string" && rec["file_path"]) ||
      (typeof rec["path"] === "string" && rec["path"]) ||
      (typeof rec["pattern"] === "string" && rec["pattern"]) ||
      (typeof rec["query"] === "string" && rec["query"]) ||
      (typeof rec["title"] === "string" && rec["title"]) ||
      "";
    if (detail) return `${name}: ${detail.slice(0, 120)}`;
  }
  return name;
}
