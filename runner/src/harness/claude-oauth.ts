import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CLAUDE_OAUTH_BUNDLE_PREFIX = "bsf-claude-oauth:";
const CLAUDE_OAUTH_TOKEN_URL = "https://console.anthropic.com/v1/oauth/token";
const CLAUDE_OAUTH_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const REFRESH_SKEW_MS = 5 * 60_000;

export interface ClaudeOAuthBundle {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

/**
 * Read the local Claude Code OAuth credentials from `~/.claude/.credentials.json`
 * (or `$CLAUDE_CONFIG_DIR/.credentials.json`) and encode them as a compact,
 * host-only `bsf-claude-oauth:<base64>` secret for `FACTORY_HARNESS_AUTH`.
 *
 * Works identically on Windows, macOS, Linux, and headless/mobile remote sessions
 * with zero browser popups and zero TTY hangs.
 */
export function readLocalClaudeCredentialsB64(home = homedir()): string | null {
  const configDir = process.env["CLAUDE_CONFIG_DIR"] ?? join(home, ".claude");
  const credPath = join(configDir, ".credentials.json");
  if (!existsSync(credPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(credPath, "utf8")) as {
      claudeAiOauth?: {
        accessToken?: unknown;
        refreshToken?: unknown;
        expiresAt?: unknown;
      };
    };
    const oauth = raw.claudeAiOauth;
    if (!oauth || typeof oauth.accessToken !== "string" || !oauth.accessToken.startsWith("sk-ant-oat")) {
      return null;
    }
    const bundle: ClaudeOAuthBundle = {
      accessToken: oauth.accessToken,
      ...(typeof oauth.refreshToken === "string" && oauth.refreshToken ? { refreshToken: oauth.refreshToken } : {}),
      ...(typeof oauth.expiresAt === "number" && Number.isFinite(oauth.expiresAt) ? { expiresAt: oauth.expiresAt } : {}),
    };
    return `${CLAUDE_OAUTH_BUNDLE_PREFIX}${Buffer.from(JSON.stringify(bundle), "utf8").toString("base64")}`;
  } catch {
    return null;
  }
}

export function isClaudeOAuthSecret(secret: string): boolean {
  return secret.startsWith("sk-ant-oat") || secret.startsWith(CLAUDE_OAUTH_BUNDLE_PREFIX);
}

export function parseClaudeOAuthSecret(secret: string): ClaudeOAuthBundle | null {
  if (secret.startsWith("sk-ant-oat")) {
    return { accessToken: secret };
  }
  if (secret.startsWith(CLAUDE_OAUTH_BUNDLE_PREFIX)) {
    try {
      const json = Buffer.from(secret.slice(CLAUDE_OAUTH_BUNDLE_PREFIX.length), "base64").toString("utf8");
      const parsed = JSON.parse(json) as Partial<ClaudeOAuthBundle>;
      if (typeof parsed.accessToken === "string" && parsed.accessToken.length > 0) {
        return {
          accessToken: parsed.accessToken,
          ...(typeof parsed.refreshToken === "string" && parsed.refreshToken ? { refreshToken: parsed.refreshToken } : {}),
          ...(typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt) ? { expiresAt: parsed.expiresAt } : {}),
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

export class ClaudeOAuthTokenManager {
  private bundle: ClaudeOAuthBundle;
  private inflight: Promise<string> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly onNewSecret?: (token: string) => void;

  constructor(secret: string, opts?: { readonly fetchImpl?: typeof fetch; readonly onNewSecret?: (token: string) => void }) {
    const parsed = parseClaudeOAuthSecret(secret);
    this.bundle = parsed ?? { accessToken: secret };
    this.fetchImpl = opts?.fetchImpl ?? fetch;
    if (opts?.onNewSecret) this.onNewSecret = opts.onNewSecret;
    this.onNewSecret?.(this.bundle.accessToken);
    if (this.bundle.refreshToken) this.onNewSecret?.(this.bundle.refreshToken);
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    const needsRefresh =
      forceRefresh ||
      (this.bundle.expiresAt !== undefined && Date.now() >= this.bundle.expiresAt - REFRESH_SKEW_MS);

    if (!needsRefresh || !this.bundle.refreshToken) {
      return this.bundle.accessToken;
    }

    if (this.inflight) return this.inflight;
    this.inflight = this.refreshNow().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async refreshNow(): Promise<string> {
    if (!this.bundle.refreshToken) return this.bundle.accessToken;
    const res = await this.fetchImpl(CLAUDE_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: this.bundle.refreshToken,
        client_id: CLAUDE_OAUTH_CLIENT_ID,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      // Fall back to existing token if refresh endpoint rejects; caller will see HTTP 401 if truly expired.
      return this.bundle.accessToken;
    }
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (typeof data.access_token === "string" && data.access_token.length > 0) {
      this.bundle.accessToken = data.access_token;
      this.onNewSecret?.(data.access_token);
    }
    if (typeof data.refresh_token === "string" && data.refresh_token.length > 0) {
      this.bundle.refreshToken = data.refresh_token;
      this.onNewSecret?.(data.refresh_token);
    }
    if (typeof data.expires_in === "number" && Number.isFinite(data.expires_in)) {
      this.bundle.expiresAt = Date.now() + data.expires_in * 1000;
    }
    return this.bundle.accessToken;
  }
}
