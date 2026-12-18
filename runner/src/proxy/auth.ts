import type { UpstreamAuth } from "./types.js";
import type { ClaudeOAuthTokenManager } from "../harness/claude-oauth.js";

/** The real key goes on as `Authorization: Bearer <key>`. */
export function bearerAuth(key: string): UpstreamAuth {
  return { secrets: [key], apply: async (h) => { h["authorization"] = `Bearer ${key}`; } };
}

/** The real key goes on in a named header (`x-api-key`, `x-goog-api-key`, `api-key`). */
export function headerAuth(name: string, key: string): UpstreamAuth {
  return { secrets: [key], apply: async (h) => { h[name.toLowerCase()] = key; } };
}

/** A Claude subscription token: bearer, with the beta flag it needs, refreshed once if it expires mid-run. */
export function claudeOAuthAuth(manager: ClaudeOAuthTokenManager, secret: string): UpstreamAuth {
  const set = (h: Record<string, string>, token: string): void => {
    h["authorization"] = `Bearer ${token}`;
    const existing = h["anthropic-beta"] ?? "";
    if (!existing.includes("oauth-2025-04-20")) h["anthropic-beta"] = existing ? `${existing},oauth-2025-04-20` : "oauth-2025-04-20";
  };
  return {
    secrets: [secret],
    apply: async (h) => set(h, await manager.getAccessToken()),
    refreshAfter401: async (h) => {
      set(h, await manager.getAccessToken(true));
      return true;
    },
  };
}
