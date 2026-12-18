import { anthropicAdapter } from "./adapters/anthropic.js";
import { bedrockConverseAdapter } from "./adapters/bedrock.js";
import { geminiAdapter } from "./adapters/gemini.js";
import { openaiChatAdapter } from "./adapters/openai-chat.js";
import { openaiResponsesAdapter } from "./adapters/openai-responses.js";
import { bearerAuth, headerAuth } from "./auth.js";
import type { ProtocolAdapter, ProxyRoute } from "./types.js";
import { isCatalogModelPriced } from "../lib/prices.js";

/**
 * What the factory knows about each provider it can run with an API key: which wire protocols it speaks, where the real
 * service is, how the real key is presented, and which models.dev catalog entries price its models.
 *
 * `defaultBaseUrl` is the address the provider's own SDKs use by default. The proxy forwards to its origin, and hands
 * the agent's tool the same path under its own address, so the tool builds exactly the URLs it always builds.
 */
interface ProviderWire {
  readonly adapters: readonly ProtocolAdapter[];
  readonly defaultBaseUrl: string | null;
  readonly key: "bearer" | { readonly header: string };
  readonly catalog: readonly string[];
}

const chat = [openaiChatAdapter, openaiResponsesAdapter] as const;

const PROVIDER_WIRES: Readonly<Record<string, ProviderWire>> = {
  anthropic: { adapters: [anthropicAdapter], defaultBaseUrl: "https://api.anthropic.com/v1", key: { header: "x-api-key" }, catalog: [] },
  openai: { adapters: [openaiResponsesAdapter, openaiChatAdapter], defaultBaseUrl: "https://api.openai.com/v1", key: "bearer", catalog: ["openai"] },
  gemini: { adapters: [geminiAdapter], defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta", key: { header: "x-goog-api-key" }, catalog: ["google"] },
  vertex: { adapters: [geminiAdapter], defaultBaseUrl: "https://aiplatform.googleapis.com/v1/publishers/google", key: { header: "x-goog-api-key" }, catalog: ["google-vertex", "google"] },
  bedrock: { adapters: [bedrockConverseAdapter], defaultBaseUrl: null, key: "bearer", catalog: ["amazon-bedrock"] },
  openrouter: { adapters: chat, defaultBaseUrl: "https://openrouter.ai/api/v1", key: "bearer", catalog: ["openrouter"] },
  xai: { adapters: chat, defaultBaseUrl: "https://api.x.ai/v1", key: "bearer", catalog: ["xai"] },
  deepseek: { adapters: chat, defaultBaseUrl: "https://api.deepseek.com/v1", key: "bearer", catalog: ["deepseek"] },
  mistral: { adapters: chat, defaultBaseUrl: "https://api.mistral.ai/v1", key: "bearer", catalog: ["mistral"] },
  groq: { adapters: chat, defaultBaseUrl: "https://api.groq.com/openai/v1", key: "bearer", catalog: ["groq"] },
  together: { adapters: chat, defaultBaseUrl: "https://api.together.xyz/v1", key: "bearer", catalog: ["togetherai"] },
  fireworks: { adapters: chat, defaultBaseUrl: "https://api.fireworks.ai/inference/v1", key: "bearer", catalog: ["fireworks-ai"] },
  cerebras: { adapters: chat, defaultBaseUrl: "https://api.cerebras.ai/v1", key: "bearer", catalog: ["cerebras"] },
  // The owner names the address (their resource or gateway), so there is no default.
  azure: { adapters: [openaiResponsesAdapter, openaiChatAdapter], defaultBaseUrl: null, key: { header: "api-key" }, catalog: ["azure", "openai"] },
  // A gateway's own model names rarely match a vendor list, so only names the OpenAI list knows are accepted.
  "custom-openai": { adapters: chat, defaultBaseUrl: null, key: "bearer", catalog: ["openai"] },
};

/** A provider whose wire the factory can count. */
export function isMeterableProvider(providerId: string): boolean {
  return Object.hasOwn(PROVIDER_WIRES, providerId);
}

export function meterableProviders(): readonly string[] {
  return Object.keys(PROVIDER_WIRES);
}

/** The plain sentence for a provider the factory cannot yet keep under a budget. */
export function unmeterableProviderMessage(providerId: string): string {
  return `The factory cannot yet count what "${providerId}" spends, so it will not start this run with an API key: a run it cannot cap is a run that could spend without limit. Pick one of these providers instead: ${meterableProviders().join(", ")}.`;
}

export function resolveWire(providerId: string, baseUrlOverride?: string): { readonly baseUrl: string; readonly wire: ProviderWire } | { readonly error: string } {
  const wire = PROVIDER_WIRES[providerId];
  if (!wire) return { error: unmeterableProviderMessage(providerId) };
  let baseUrl = baseUrlOverride?.trim() || wire.defaultBaseUrl || "";
  if (providerId === "bedrock" && !baseUrlOverride?.trim()) {
    const region = process.env["AWS_REGION"] || process.env["AWS_DEFAULT_REGION"] || "us-east-1";
    baseUrl = `https://bedrock-runtime.${region}.amazonaws.com`;
  }
  if (baseUrl === "") return { error: `"${providerId}" needs an address. Set base_url under harness in .factory/definition/factory.yaml.` };
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== "https:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)) {
      return { error: `The address for "${providerId}" must start with https:// so the key is never sent in the clear.` };
    }
    // An Azure resource address without its /openai part is the usual way to write it down; the SDKs add /openai.
    if (providerId === "azure" && /\.openai\.azure\.com$/.test(u.hostname) && !u.pathname.startsWith("/openai")) baseUrl = `${u.origin}/openai${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return { error: `The address for "${providerId}" is not a web address.` };
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ""), wire };
}

export interface ProviderRoute {
  readonly route: ProxyRoute;
  /** The base URL to give the agent's tool, under the proxy's address, matching the SDK's own default path. */
  readonly clientPath: string;
}

/** Builds the proxy route that carries a provider's calls with the real key. The key stays in the proxy. */
export function buildProviderRoute(providerId: string, realKey: string, opts: { readonly prefix: string; readonly baseUrl?: string }): ProviderRoute | { readonly error: string } {
  const resolved = resolveWire(providerId, opts.baseUrl);
  if ("error" in resolved) return resolved;
  const u = new URL(resolved.baseUrl);
  return {
    route: {
      prefix: opts.prefix,
      adapters: resolved.wire.adapters,
      upstreamBaseUrl: u.origin,
      auth: resolved.wire.key === "bearer" ? bearerAuth(realKey) : headerAuth(resolved.wire.key.header, realKey),
      pricing: providerId === "anthropic" ? "anthropic" : resolved.wire.catalog,
    },
    clientPath: u.pathname.replace(/\/+$/, ""),
  };
}

/** Names a model's catalog entry for this provider, or says why there is none. Null means the model is priced. */
export function modelPriceProblem(providerId: string, model: string): string | null {
  const wire = PROVIDER_WIRES[providerId];
  if (!wire) return unmeterableProviderMessage(providerId);
  if (providerId === "anthropic") return null;
  if (wire.catalog.some((c) => isCatalogModelPriced(c, model))) return null;
  return `The model "${model}" has no price in the factory's price list, so the factory cannot keep a run on it under its budget. Choose a model the list knows (see .factory/definition/factory.yaml, models:), or ask for it to be added.`;
}
