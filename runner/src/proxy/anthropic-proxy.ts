import { ClaudeOAuthTokenManager, isClaudeOAuthSecret } from "../harness/claude-oauth.js";
import { anthropicAdapter } from "./adapters/anthropic.js";
import { claudeOAuthAuth, headerAuth } from "./auth.js";
import { startLlmProxy, type LlmProxyOptions, type RunningProxy } from "./llm-proxy.js";

export type { RunningProxy, SteerNote } from "./llm-proxy.js";

const DEFAULT_UPSTREAM = "https://api.anthropic.com";

export interface ProxyOptions extends Omit<LlmProxyOptions, "routes" | "secrets"> {
  readonly realApiKey: string;
  readonly authMode?: "api_key" | "oauth";
  readonly secrets?: readonly string[];
  readonly upstreamBaseUrl?: string;
}

/**
 * The proxy for Claude Code: one route, the Anthropic Messages protocol. The real key, or the subscription token, lives
 * here; the agent holds only the proxy's own token. Everything else (counting, the cap, the trajectory) is the shared
 * proxy in llm-proxy.ts.
 */
export async function startAnthropicProxy(opts: ProxyOptions): Promise<RunningProxy> {
  const extraSecrets: string[] = [...(opts.secrets ?? [])];
  const useOAuth = opts.authMode === "oauth" || isClaudeOAuthSecret(opts.realApiKey);
  const { realApiKey, authMode: _authMode, secrets: _secrets, upstreamBaseUrl, ...rest } = opts;
  const manager = useOAuth
    ? new ClaudeOAuthTokenManager(realApiKey, {
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
        // A refreshed token is a secret too, and must be hidden from the first moment it exists.
        onNewSecret: (s) => { if (s.length >= 6 && !extraSecrets.includes(s)) extraSecrets.push(s); },
      })
    : null;
  return startLlmProxy({
    ...rest,
    // The list is shared with the manager's callback, so a refreshed token is hidden as soon as it appears.
    secrets: extraSecrets,
    routes: [{
      prefix: "",
      adapters: [anthropicAdapter],
      upstreamBaseUrl: (upstreamBaseUrl ?? DEFAULT_UPSTREAM).replace(/\/+$/, ""),
      auth: manager ? claudeOAuthAuth(manager, realApiKey) : headerAuth("x-api-key", realApiKey),
      pricing: "anthropic",
    }],
  });
}
