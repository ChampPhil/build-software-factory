import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { writeFileSync } from "node:fs";
import { brotliDecompressSync, gunzipSync, gzipSync, inflateSync } from "node:zlib";
import * as zlib from "node:zlib";
import type { LiveLine, TrajectoryEvent } from "@bsf/shared";
import { isCatalogModelPriced, priceCatalogRequest, priceRequest, type RequestUsage } from "../lib/prices.js";
import { redactValues } from "../lib/redact.js";
import type { AdapterContext, ObservedResponse, ProtocolAdapter, ProxyErrorKind, ProxyRoute, SteerNote } from "./types.js";

export type { SteerNote } from "./types.js";

const MAX_TOOL_OUTPUT_BYTES = 32 * 1024;
/** Claude's highest list rate, used for a Claude model the price list does not know (so the cap never sees $0). */
const CONSERVATIVE_CLAUDE_MODEL = "claude-opus-5";

export interface LlmProxyOptions {
  /** Where each kind of call goes and with what real credential. The route with prefix "" answers un-prefixed paths. */
  readonly routes: readonly ProxyRoute[];
  readonly role: TrajectoryEvent["role"];
  readonly budgetUsd: number;
  readonly initialSpentUsd?: number;
  /** A subscription run is not metered in dollars: the cap and the price check do not apply. */
  readonly billingMode?: "api" | "subscription";
  readonly secrets?: readonly string[];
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
  /** The address of a route's prefix, e.g. `http://127.0.0.1:4000/p/openai`. */
  readonly urlFor: (prefix: string) => string;
  readonly spentUsd: () => number;
  readonly turns: () => number;
  /** How many calls the proxy turned away (over the cap, unpriced, or not countable). */
  readonly refused: () => number;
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
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) out[k] = redactUnknown(v, secrets);
    return out;
  }
  return val;
}

/** Undoes a request's content-encoding. Returns null for an encoding this runtime cannot read. */
export function decodeRequestBody(body: Buffer, encodingHeader: string | undefined): Buffer | null {
  const encodings = (encodingHeader ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => e !== "" && e !== "identity");
  let out = body;
  // Encodings are listed in the order they were applied, so they come off in reverse.
  for (const enc of encodings.reverse()) {
    try {
      if (enc === "gzip" || enc === "x-gzip") out = gunzipSync(out);
      else if (enc === "deflate") out = inflateSync(out);
      else if (enc === "br") out = brotliDecompressSync(out);
      else if (enc === "zstd") {
        // Node added zstd in 22.15 and 23.8; an older runtime says so rather than guessing.
        const z = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
        if (z === undefined) return null;
        out = z(out);
      } else return null;
    } catch {
      return null;
    }
  }
  return out;
}

export function startLlmProxy(opts: LlmProxyOptions): Promise<RunningProxy> {
  return startProxy(opts);
}

async function startProxy(opts: LlmProxyOptions): Promise<RunningProxy> {
  const token = `bsf-tok-${randomBytes(16).toString("hex")}`;
  const bindHost = opts.bindHost ?? "127.0.0.1";
  const fetchImpl = opts.fetchImpl ?? fetch;
  const metered = opts.billingMode !== "subscription";
  const secrets = [...(opts.secrets ?? []), ...opts.routes.flatMap((r) => r.auth.secrets), token].filter((s) => s.length >= 6);
  // Longest prefix first, so "/p/openai" is never mistaken for a shorter route.
  const routes = [...opts.routes].sort((a, b) => b.prefix.length - a.prefix.length);

  let spent = opts.initialSpentUsd ?? 0;
  let turnCount = 0;
  let refusedCount = 0;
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
      for (const n of await opts.pollSteer()) {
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

  const context = (): AdapterContext => {
    const turn = turnCount;
    return {
      omitThinking: opts.omitThinking === true,
      turn,
      record: (ev) => { events.push({ at: new Date().toISOString(), turn, role: opts.role, ...ev }); },
      live: emitLive,
      redact: (text) => redactValues(truncateUtf8(text, MAX_TOOL_OUTPUT_BYTES), secrets),
      redactUnknown: (v) => redactUnknown(v, secrets),
      refreshSteers,
      takeSteers: () => pendingSteers.splice(0, pendingSteers.length),
      steerDelivered: async (note) => {
        deliveredNotes.push(note.note);
        await opts.onSteerDelivered?.(note);
      },
    };
  };

  /** What a call costs. Null only for a catalog model with no price (which the check before the call has already refused). */
  const priceOf = (route: ProxyRoute, models: readonly string[], u: RequestUsage): number | null => {
    for (const m of models) {
      if (m === "") continue;
      const cost = route.pricing === "anthropic" ? priceRequest(m, u) : priceCatalogProviders(route.pricing, m, u);
      if (cost !== null) return cost;
    }
    // A Claude model the list does not know is charged at the highest Claude rate rather than at nothing.
    return route.pricing === "anthropic" ? priceRequest(CONSERVATIVE_CLAUDE_MODEL, u) : null;
  };
  const isPriced = (route: ProxyRoute, model: string): boolean =>
    route.pricing === "anthropic" || route.pricing.some((p) => isCatalogModelPriced(p, model));

  const recordUsage = (route: ProxyRoute, models: readonly string[], u: RequestUsage): void => {
    const cost = priceOf(route, models, u) ?? 0;
    if (cost > 0 || u.tokensIn > 0 || u.tokensOut > 0) {
      spent = Math.round((spent + cost) * 1_000_000) / 1_000_000;
      events.push({
        at: new Date().toISOString(),
        turn: turnCount,
        role: opts.role,
        kind: "usage",
        tokens_in: u.tokensIn,
        tokens_out: u.tokensOut,
        cache_read: u.cacheRead,
        cache_write: u.cacheWrite,
        cost_usd: cost,
      });
      writeBudgetFile();
    }
  };

  const send = (res: ServerResponse, adapter: ProtocolAdapter, kind: ProxyErrorKind, message: string): void => {
    if (kind !== "unauthorized") refusedCount++;
    const e = adapter.error(kind, message);
    res.writeHead(e.status, { "content-type": "application/json" });
    res.end(JSON.stringify(e.body));
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://proxy.local");
    const route = routes.find((r) => r.prefix === "" || url.pathname === r.prefix || url.pathname.startsWith(`${r.prefix}/`));
    if (!route) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unknown path." } }));
      return;
    }
    const pathname = route.prefix === "" ? url.pathname : url.pathname.slice(route.prefix.length) || "/";
    const method = req.method ?? "GET";
    const fallbackAdapter = route.adapters[0]!;

    const supplied = [
      req.headers["x-api-key"],
      req.headers["x-goog-api-key"],
      req.headers["api-key"],
      typeof req.headers["authorization"] === "string" ? req.headers["authorization"].replace(/^Bearer\s+/i, "") : undefined,
      url.searchParams.get("key") ?? undefined,
    ].filter((v): v is string => typeof v === "string" && v !== "");
    const wanted = Buffer.from(token);
    if (!supplied.some((s) => { const b = Buffer.from(s); return b.length === wanted.length && timingSafeEqual(b, wanted); })) {
      send(res, fallbackAdapter, "unauthorized", "Invalid proxy token.");
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    const decoded = decodeRequestBody(Buffer.concat(chunks), typeof req.headers["content-encoding"] === "string" ? req.headers["content-encoding"] : undefined);

    let adapter: ProtocolAdapter | undefined;
    let callKind: "metered" | "free" | null = null;
    for (const a of route.adapters) {
      callKind = a.classify(method, pathname);
      if (callKind !== null) {
        adapter = a;
        break;
      }
    }
    if (!adapter || callKind === null) {
      // A call the proxy cannot meter is not carried: nothing may spend money without being counted.
      send(res, fallbackAdapter, "unsupported", `The factory only allows this agent to make the model calls it can count, and ${method} ${pathname} is not one of them.`);
      return;
    }
    if (decoded === null) {
      send(res, adapter, "unsupported", "The factory could not read how this request was compressed.");
      return;
    }
    const rawBody = decoded;
    const isMetered = callKind === "metered";

    if (isMetered && metered && opts.budgetUsd - spent <= 0.01) {
      emitLive("error", `Factory budget cap reached ($${spent.toFixed(2)} / $${opts.budgetUsd.toFixed(2)}).`);
      send(res, adapter, "budget", `Factory budget cap reached ($${spent.toFixed(2)} of $${opts.budgetUsd.toFixed(2)}).`);
      return;
    }

    let forwardBody = rawBody;
    let forwardSearch = url.search;
    let modelName = "";
    let isStreaming = false;
    if (isMetered && (rawBody.length > 0 || adapter.modelFromPath)) {
      turnCount++;
      const ctx = context();
      const prepared = await adapter.prepare(rawBody, ctx, { pathname, search: url.search });
      modelName = adapter.modelFromPath?.(pathname) ?? prepared.model;
      isStreaming = prepared.streaming;
      forwardBody = prepared.body;
      if (prepared.search !== undefined) forwardSearch = prepared.search;
      // No price, no call: a model the factory cannot price would spend money the cap cannot see.
      if (metered && route.pricing !== "anthropic" && (modelName === "" || !isPriced(route, modelName))) {
        const what = modelName === "" ? "the model for this call could not be read" : `the model "${modelName}" has no price in the factory's price list`;
        emitLive("error", `Refused a call: ${what}.`);
        send(res, adapter, "unpriced", `The factory refused this call because ${what}, so it cannot keep the run under its budget. Pick a model from the price list in .factory/definition/factory.yaml.`);
        return;
      }
    }

    const outHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (["host", "content-length", "content-encoding", "accept-encoding", "x-api-key", "x-goog-api-key", "api-key", "authorization", "connection", "upgrade"].includes(lower)) continue;
      outHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
    }
    // The agent's token must not travel on, even in a query string.
    const search = new URLSearchParams(forwardSearch);
    search.delete("key");
    const query = search.toString();
    const target = new URL(`${route.upstreamBaseUrl.replace(/\/+$/, "")}${pathname}${query ? `?${query}` : ""}`);
    await route.auth.apply(outHeaders, target);

    const hasBody = method !== "GET" && method !== "HEAD";
    const call = (): Promise<Response> => fetchImpl(target.toString(), { method, headers: outHeaders, ...(hasBody ? { body: new Uint8Array(forwardBody) } : {}) });
    let upRes: Response;
    try {
      upRes = await call();
      // If an OAuth access token expired mid-run, refresh once and retry transparently.
      if (upRes.status === 401 && route.auth.refreshAfter401 && (await route.auth.refreshAfter401(outHeaders))) upRes = await call();
    } catch (err) {
      send(res, adapter, "upstream", `The factory could not reach the model service: ${redactValues(String(err), secrets)}`);
      return;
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
    if (!isMetered || !upRes.ok) {
      res.end(Buffer.from(await upRes.arrayBuffer()));
      return;
    }

    const ctx = context();
    const contentType = upRes.headers.get("content-type") ?? "";
    let observed: ObservedResponse = {};
    const reqBytes = forwardBody.length;
    let respBytes = 0;

    if (isStreaming && adapter.isStreamResponse(contentType)) {
      const observer = adapter.stream(modelName, ctx);
      const reader = upRes.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            respBytes += value.length;
            res.write(value);
            observer.push(Buffer.from(value));
          }
        }
      } catch {
        // The stream broke part way; what was seen is still counted below.
      } finally {
        observed = observer.end();
        res.end();
      }
    } else {
      const buf = Buffer.from(await upRes.arrayBuffer());
      respBytes = buf.length;
      res.end(buf);
      try {
        observed = adapter.json(buf, modelName, ctx);
      } catch {
        // ignore
      }
    }

    // A call that never reported its usage is still charged, from the size of what went over the wire, so the cap
    // can never be dodged by a reply the proxy could not read.
    const usage: RequestUsage = observed.usage ?? { tokensIn: Math.ceil(reqBytes / 3), tokensOut: Math.ceil(respBytes / 3), cacheRead: 0, cacheWrite: 0 };
    recordUsage(route, [modelName, observed.model ?? ""], usage);
  };

  const server: Server = createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: redactValues(String(err), secrets) } }));
      } else {
        res.end();
      }
    });
  });
  // A tool that tries a websocket first is told no in plain HTTP, and falls back to ordinary requests the proxy can count.
  server.on("upgrade", (_req, socket) => {
    const body = "Websockets are not available here; use plain HTTPS.\n";
    socket.end(`HTTP/1.1 400 Bad Request\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, bindHost, () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  const base = `http://${bindHost}:${port}`;

  return {
    url: base,
    port,
    token,
    urlFor: (prefix) => `${base}${prefix}`,
    spentUsd: () => spent,
    turns: () => turnCount,
    refused: () => refusedCount,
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

function priceCatalogProviders(providers: readonly string[], model: string, u: RequestUsage): number | null {
  for (const p of providers) {
    const cost = priceCatalogRequest(p, model, u);
    if (cost !== null) return cost;
  }
  return null;
}
