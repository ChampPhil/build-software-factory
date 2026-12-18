import { describe, expect, it } from "vitest";
import { codexDriver, codexProxyConfig } from "../src/harness/drivers/codex.js";
import { copilotDriver } from "../src/harness/drivers/copilot.js";
import { opencodeDriver, opencodeProxyConfig } from "../src/harness/drivers/opencode.js";
import { antigravityDriver } from "../src/harness/drivers/antigravity.js";
import { billingModeForHarness, resolveHarness } from "../src/harness/index.js";
import { assertProxyOnlyEnv, meteredProviderRoute } from "../src/harness/metered.js";
import { startAnthropicProxy } from "../src/proxy/anthropic-proxy.js";
import { meterableProviders } from "../src/proxy/routes.js";
import { PROVIDER_PRESETS } from "../src/harness/providers.js";
import type { HarnessConfig } from "@bsf/shared";
import type { HarnessRunOptions, ResolvedHarness } from "../src/harness/types.js";

const REAL = "sk-real-secret-key-ABCDEF123456";
const TOKEN = "bsf-tok-0123456789abcdef";

function resolved(driver: HarnessConfig["driver"], provider: string, extra: Partial<HarnessConfig> = {}): ResolvedHarness {
  const config: HarnessConfig = { driver, auth: "api_key", provider, ...extra };
  return { config, driver, auth: "api_key", provider, billingMode: "api", authSecret: REAL, label: "test" };
}
const opts = (model: string): HarnessRunOptions => ({ role: "builder", model, prompt: "x", workspaceDir: ".", homeDir: "./h", outDir: "./o", budgetUsd: 1 });

describe("what the agent is given in an API-key run", () => {
  it("Codex gets only the factory's proxy as its provider, with searches off and no key in the file", () => {
    const toml = codexProxyConfig("http://127.0.0.1:4000/v1");
    expect(toml).toContain('model_provider = "bsf"');
    expect(toml).toContain('web_search = "disabled"');
    expect(toml).toContain('base_url = "http://127.0.0.1:4000/v1"');
    expect(toml).toContain('wire_api = "responses"');
    expect(toml).toContain('env_key = "BSF_PROXY_TOKEN"');
    expect(toml).not.toContain(REAL);
  });

  it("OpenCode's provider address is the proxy, its key is read from the environment, and the small model is the same priced model", () => {
    const cfg = opencodeProxyConfig({ providerKey: "openai", baseUrl: "http://127.0.0.1:4000/p/openai/v1", model: "gpt-4.1", custom: false, extra: {} }) as {
      provider: Record<string, { options: { baseURL: string; apiKey: string } }>; small_model: string;
    };
    expect(cfg.provider["openai"]?.options).toEqual({ baseURL: "http://127.0.0.1:4000/p/openai/v1", apiKey: "{env:BSF_PROXY_TOKEN}" });
    expect(cfg.small_model).toBe("openai/gpt-4.1");
    expect(JSON.stringify(cfg)).not.toContain(REAL);
  });

  it("a real key in the agent's environment, by name or by value, stops the run", () => {
    expect(() => assertProxyOnlyEnv({ BSF_PROXY_TOKEN: TOKEN, PATH: "/bin" }, TOKEN, [REAL])).not.toThrow();
    expect(() => assertProxyOnlyEnv({ COPILOT_PROVIDER_API_KEY: TOKEN }, TOKEN, [REAL])).not.toThrow();
    expect(() => assertProxyOnlyEnv({ OPENAI_API_KEY: REAL }, TOKEN, [REAL])).toThrow(/OPENAI_API_KEY/);
    expect(() => assertProxyOnlyEnv({ GEMINI_API_KEY: "something-else" }, TOKEN, [REAL])).toThrow(/GEMINI_API_KEY/);
    expect(() => assertProxyOnlyEnv({ HARMLESS: `x ${REAL} y` }, TOKEN, [REAL])).toThrow(/secret value/);
    expect(() => assertProxyOnlyEnv({ GITHUB_TOKEN: "ghp_abcdefghijk" }, TOKEN, [])).toThrow(/GITHUB_TOKEN/);
  });
});

describe("nothing runs uncapped, silently", () => {
  it("every provider the factory can run with a key is either counted or refused with a plain sentence", () => {
    for (const p of PROVIDER_PRESETS) {
      if (p.id === "github-copilot") continue; // a GitHub token, not an API key
      const ok = meterableProviders().includes(p.id);
      if (!ok) expect(() => meteredProviderRoute(p.id, REAL, { prefix: "" })).toThrow(/cannot yet count/);
      else expect(() => meteredProviderRoute(p.id, REAL, { prefix: "/p/x", baseUrl: "https://example.com/v1" })).not.toThrow();
    }
    expect(() => meteredProviderRoute("github-copilot", REAL, { prefix: "" })).toThrow(/cannot yet count/);
  });

  it("a model with no price stops the run before any process starts", async () => {
    await expect(codexDriver.runSession(resolved("codex", "openai"), opts("gpt-not-in-the-list"))).rejects.toThrow(/no price in the factory's price list/);
    await expect(opencodeDriver.runSession(resolved("opencode", "openrouter"), opts("nobody/nothing"))).rejects.toThrow(/no price/);
    await expect(copilotDriver.runSession(resolved("copilot", "openai"), opts("gpt-not-in-the-list"))).rejects.toThrow(/no price/);
    await expect(antigravityDriver.runSession(resolved("antigravity", "gemini"), opts("gemini-not-in-the-list"))).rejects.toThrow(/no price/);
  });

  it("a provider that needs an address and has none stops with a plain sentence; so does one that is not https", async () => {
    await expect(opencodeDriver.runSession(resolved("opencode", "azure"), opts("gpt-5"))).rejects.toThrow(/needs an address/);
    await expect(opencodeDriver.runSession(resolved("opencode", "custom-openai", { base_url: "http://gateway.example.com/v1" }), opts("gpt-4o"))).rejects.toThrow(/https/);
  });

  it("Copilot with its own key refuses a provider that does not speak the OpenAI chat protocol", async () => {
    await expect(copilotDriver.runSession(resolved("copilot", "gemini"), opts("gemini-2.5-pro"))).rejects.toThrow(/OpenAI-style/);
  });

  it("an unlisted Claude model is charged at the highest Claude rate, not at nothing", async () => {
    const proxy = await startAnthropicProxy({
      realApiKey: REAL, role: "builder", budgetUsd: 5,
      fetchImpl: async () => new Response(JSON.stringify({ model: "claude-made-up-9", content: [], usage: { input_tokens: 1_000_000, output_tokens: 0 } }), { headers: { "content-type": "application/json" } }),
    });
    try {
      await (await fetch(`${proxy.url}/v1/messages`, { method: "POST", headers: { "x-api-key": proxy.token }, body: JSON.stringify({ model: "claude-made-up-9" }) })).text();
      expect(proxy.spentUsd()).toBeGreaterThanOrEqual(5);
    } finally { await proxy.close(); }
  });
});

describe("Copilot with the owner's own key", () => {
  it("is billed in dollars by its provider, and takes the key from that provider's variable", () => {
    const config: HarnessConfig = { driver: "copilot", auth: "api_key", provider: "openrouter" };
    expect(billingModeForHarness(config)).toBe("api");
    expect(billingModeForHarness({ driver: "copilot", auth: "github_token" })).toBe("credits");
    const r = resolveHarness({ harness: config }, { OPENROUTER_API_KEY: "or-key-123456", GITHUB_TOKEN: "ghp_xxxxxxxxxxxx" });
    expect(r.authSecret).toBe("or-key-123456");
    expect(r.billingMode).toBe("api");
  });
});
