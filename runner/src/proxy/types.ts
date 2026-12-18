import type { LiveLine, TrajectoryEvent } from "@bsf/shared";
import type { RequestUsage } from "../lib/prices.js";

export interface SteerNote {
  readonly id: string;
  readonly note: string;
}

/** One answer the proxy gives itself, in the shape the agent's own tool expects for that kind of refusal. */
export interface ProxyError {
  readonly status: number;
  readonly body: unknown;
}

export type ProxyErrorKind =
  /** The agent did not present the proxy's token. */
  | "unauthorized"
  /** The run's allowance is spent. Each protocol's "out of money" answer is the one its tool knows to stop on. */
  | "budget"
  /** The model has no price, so the cap cannot be kept. */
  | "unpriced"
  /** The call is of a kind the proxy cannot meter (or a request it cannot read). */
  | "unsupported"
  /** The real service could not be reached. */
  | "upstream";

/** What the proxy saw come back: the usage it was told, and the model that answered (when it said). */
export interface ObservedResponse {
  readonly model?: string;
  readonly usage?: RequestUsage;
}

export interface StreamObserver {
  push(chunk: Buffer): void;
  end(): ObservedResponse;
}

/** What an adapter may do while it watches one call. The proxy owns the ledger, the trajectory and the live feed. */
export interface AdapterContext {
  readonly omitThinking: boolean;
  readonly turn: number;
  /** Adds one trajectory event (the proxy stamps the time, turn and role). */
  record(event: Omit<TrajectoryEvent, "at" | "turn" | "role">): void;
  live(kind: LiveLine["kind"], text: string, tool?: string): void;
  /** Hides every secret the proxy knows, and cuts the text to a size worth keeping. */
  redact(text: string): string;
  redactUnknown(value: unknown): unknown;
  /** Owner notes waiting to be put in front of the agent. Only the Anthropic adapter delivers them on the wire. */
  refreshSteers(): Promise<void>;
  takeSteers(): SteerNote[];
  steerDelivered(note: SteerNote): Promise<void>;
}

export interface PreparedRequest {
  /** The model the call asks for ("" when the body cannot be read). */
  readonly model: string;
  readonly streaming: boolean;
  /** What to send on; the same bytes unless the adapter had to change the request. */
  readonly body: Buffer;
  /** A query string to send on in place of the agent's. */
  readonly search?: string;
}

export type CallKind = "metered" | "free";

/** One wire protocol: how to tell its calls, read its requests and answers, and refuse in its own words. */
export interface ProtocolAdapter {
  readonly id: "anthropic" | "openai-responses" | "openai-chat" | "gemini" | "bedrock-converse";
  /** `metered` calls cost money and are priced; `free` ones pass through; null is a call the proxy will not carry. */
  classify(method: string, pathname: string): CallKind | null;
  /** The model a metered call names, when it is in the URL rather than the body. */
  modelFromPath?(pathname: string): string | null;
  prepare(body: Buffer, ctx: AdapterContext, info: { readonly pathname: string; readonly search: string }): Promise<PreparedRequest>;
  error(kind: ProxyErrorKind, message: string): ProxyError;
  /** An answer that arrived whole. */
  json(body: Buffer, requestModel: string, ctx: AdapterContext): ObservedResponse;
  /** An answer that arrives as a stream. */
  stream(requestModel: string, ctx: AdapterContext): StreamObserver;
  /** True when the answer is this adapter's stream (by its content type). */
  isStreamResponse(contentType: string): boolean;
}

/** How the real credential goes on the upstream request. The agent never has it. */
export interface UpstreamAuth {
  apply(headers: Record<string, string>, url: URL): Promise<void>;
  /** After a 401: get a fresh credential and return true to try once more. */
  refreshAfter401?(headers: Record<string, string>): Promise<boolean>;
  /** Every value that must never appear in a log, comment or file. */
  readonly secrets: readonly string[];
}

export interface ProxyRoute {
  /** "" for the route that answers un-prefixed paths. Otherwise a path prefix such as "/p/openai". */
  readonly prefix: string;
  readonly adapters: readonly ProtocolAdapter[];
  /** Where calls go on the real service; the path after the prefix is added to this. */
  readonly upstreamBaseUrl: string;
  readonly auth: UpstreamAuth;
  /**
   * How to price a model: "anthropic" uses the Claude price list (an unlisted Claude model is charged at the highest
   * Claude rate); anything else is a list of models.dev catalog providers, and a model they do not list is refused.
   */
  readonly pricing: "anthropic" | readonly string[];
}
