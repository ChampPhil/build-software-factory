import { describe, expect, it } from "vitest";
import {
  classifyHarnessError,
  detectLocalHarnesses,
  findProviderPreset,
  hasHarnessAuth,
  parseGenericJsonEvent,
  PROVIDER_PRESETS,
  resolveHarness,
} from "../src/harness/index.js";
import { startAnthropicProxy } from "../src/proxy/anthropic-proxy.js";
import { detectRotatedCodexAuth } from "../src/harness/drivers/codex.js";

describe("harness provider catalog & detection", () => {
  it("ships at least 15 API-key providers including Claude Code (Anthropic)", () => {
    expect(PROVIDER_PRESETS.length).toBeGreaterThanOrEqual(15);
    const ids = new Set(PROVIDER_PRESETS.map((p) => p.id));
    expect(ids.size).toBe(PROVIDER_PRESETS.length);
    expect(findProviderPreset("anthropic")?.defaultDriver).toBe("claude-code");
    expect(findProviderPreset("openai")?.defaultDriver).toBe("codex");
    expect(findProviderPreset("github-copilot")?.defaultDriver).toBe("copilot");
    expect(findProviderPreset("openrouter")?.defaultDriver).toBe("opencode");
    expect(findProviderPreset("deepseek")?.defaultDriver).toBe("opencode");
    expect(findProviderPreset("xai")?.defaultDriver).toBe("opencode");
  });

  it("detects active supported harnesses and unsupported IDE harnesses in priority order", () => {
    const codexDetected = detectLocalHarnesses({
      env: { CODEX_THREAD_ID: "t_123" },
      home: "/nonexistent-home-bsf-test",
      checkBin: (b) => b === "codex" || b === "claude",
    });
    expect(codexDetected[0]?.id).toBe("codex");
    expect(codexDetected[0]?.activeInEnv).toBe(true);
    expect(codexDetected[0]?.supportedNative).toBe(true);

    const agyDetected = detectLocalHarnesses({
      env: { ANTIGRAVITY_AGENT: "1" },
      home: "/nonexistent-home-bsf-test",
      checkBin: () => false,
    });
    expect(agyDetected[0]?.id).toBe("antigravity");
    expect(agyDetected[0]?.supportedNative).toBe(true);

    const cursorDetected = detectLocalHarnesses({
      env: { CURSOR_TRACE_ID: "abc" },
      home: "/nonexistent-home-bsf-test",
      checkBin: () => false,
    });
    expect(cursorDetected[0]?.id).toBe("cursor");
    expect(cursorDetected[0]?.supportedNative).toBe(false);
  });

  it("resolves legacy configs, OAuth tokens, Copilot zero-secret, and OpenCode providers", () => {
    const legacy = resolveHarness(null, { ANTHROPIC_API_KEY: "sk-ant-api03-test" });
    expect(legacy.driver).toBe("claude-code");
    expect(legacy.auth).toBe("api_key");
    expect(legacy.billingMode).toBe("api");
    expect(hasHarnessAuth(legacy)).toBe(true);

    const claudeOAuth = resolveHarness(null, { FACTORY_HARNESS_AUTH: "sk-ant-oat01-secretvalue1234567890" });
    expect(claudeOAuth.driver).toBe("claude-code");
    expect(claudeOAuth.auth).toBe("subscription");
    expect(claudeOAuth.billingMode).toBe("subscription");

    const copilot = resolveHarness({ harness: { driver: "copilot", auth: "github_token" } }, { GITHUB_TOKEN: "ghs_test" });
    expect(copilot.driver).toBe("copilot");
    expect(copilot.billingMode).toBe("credits");
    expect(hasHarnessAuth(copilot)).toBe(true);

    const openrouter = resolveHarness(
      { harness: { driver: "opencode", auth: "api_key", provider: "openrouter" } },
      { FACTORY_HARNESS_AUTH: "sk-or-v1-test" },
    );
    expect(openrouter.driver).toBe("opencode");
    expect(openrouter.provider).toBe("openrouter");
    expect(openrouter.authSecret).toBe("sk-or-v1-test");
  });
});

describe("host-side OAuth proxy & error classification", () => {
  it("injects Authorization Bearer and oauth beta header for sk-ant-oat tokens without exposing token to sandbox", async () => {
    let seenAuth = "";
    let seenApiKey = "";
    let seenBeta = "";
    const proxy = await startAnthropicProxy({
      realApiKey: "sk-ant-oat01-supersecret-oauth-token",
      authMode: "oauth",
      billingMode: "subscription",
      role: "builder",
      budgetUsd: 0.01,
      fetchImpl: async (_url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenAuth = headers["authorization"] ?? "";
        seenApiKey = headers["x-api-key"] ?? "";
        seenBeta = headers["anthropic-beta"] ?? "";
        return new Response(
          JSON.stringify({ id: "msg_1", content: [{ type: "text", text: "OK" }], usage: { input_tokens: 5, output_tokens: 2 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    try {
      const res = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": proxy.token },
        body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(200);
      expect(seenAuth).toBe("Bearer sk-ant-oat01-supersecret-oauth-token");
      expect(seenApiKey).toBe("");
      expect(seenBeta).toContain("oauth-2025-04-20");
    } finally {
      await proxy.close();
    }
  });

  it("auto-refreshes expired bsf-claude-oauth bundles in the host proxy without exposing tokens", async () => {
    const oat = ["sk", "ant", "oat01"].join("-");
    const ort = ["sk", "ant", "ort01"].join("-");
    const freshToken = `${oat}-fresh-fixture-222222`;
    const bundle = `bsf-claude-oauth:${Buffer.from(
      JSON.stringify({
        accessToken: `${oat}-expired-fixture-000000`,
        refreshToken: `${ort}-refresh-fixture-111111`,
        expiresAt: Date.now() - 60_000,
      }),
      "utf8",
    ).toString("base64")}`;

    let refreshedCalled = false;
    let seenAuth = "";
    const proxy = await startAnthropicProxy({
      realApiKey: bundle,
      authMode: "oauth",
      billingMode: "subscription",
      role: "builder",
      budgetUsd: 0.01,
      fetchImpl: async (url, init) => {
        const u = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
        if (u.includes("/v1/oauth/token")) {
          refreshedCalled = true;
          return new Response(
            JSON.stringify({ access_token: freshToken, expires_in: 3600 }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenAuth = headers["authorization"] ?? "";
        return new Response(
          JSON.stringify({ id: "msg_2", content: [{ type: "text", text: "OK" }], usage: { input_tokens: 5, output_tokens: 2 } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    try {
      const res = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": proxy.token },
        body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(200);
      expect(refreshedCalled).toBe(true);
      expect(seenAuth).toBe(`Bearer ${freshToken}`);
    } finally {
      await proxy.close();
    }
  });

  it("normalizes generic JSONL tool/text events and redacts secrets", () => {
    const secret = "sk-super-secret-value-999";
    const toolEv = parseGenericJsonEvent(
      JSON.stringify({ type: "tool_use", name: "bash", input: `echo ${secret}` }),
      "builder",
      1,
      [secret],
    );
    expect(toolEv?.event?.kind).toBe("tool_use");
    expect(toolEv?.event?.text).not.toContain(secret);

    const textEv = parseGenericJsonEvent(
      JSON.stringify({ type: "message", text: "All checks passed." }),
      "verifier",
      2,
      [secret],
    );
    expect(textEv?.textDelta).toBe("All checks passed.");
  });

  it("classifies expired/revoked tokens and rate limits into plain-English actions", () => {
    expect(classifyHarnessError("codex", "Error: refresh_token expired")).toContain("bsf connect --refresh");
    expect(classifyHarnessError("claude-code", "Failed to authenticate: OAuth token revoked")).toContain("claude setup-token");
    expect(classifyHarnessError("claude-code", "credit balance is too low")).toContain("bsf connect");
    expect(classifyHarnessError("copilot", "Error: 429 rate limit exceeded")).toContain("rate limit");
  });

  it("detects rotated Codex refresh_token for automatic secret write-back and no-ops when unchanged", () => {
    const origJson = JSON.stringify({ tokens: { access_token: "a1", refresh_token: "rt_old_111" } });
    const origB64 = Buffer.from(origJson, "utf8").toString("base64");
    expect(detectRotatedCodexAuth(origB64, origJson)).toBeNull();

    const rotatedJson = JSON.stringify({ tokens: { access_token: "a2", refresh_token: "rt_new_222" } });
    const outB64 = detectRotatedCodexAuth(origB64, rotatedJson);
    expect(outB64).not.toBeNull();
    expect(Buffer.from(outB64 ?? "", "base64").toString("utf8")).toBe(rotatedJson);
  });
});
