import { execFileSync, spawnSync } from "node:child_process";
import type { BillingMode, FactoryConfig, HarnessConfig, HarnessDriverId } from "@bsf/shared";
import { antigravityDriver } from "./drivers/antigravity.js";
import { claudeCodeDriver } from "./drivers/claude-code.js";
import { codexDriver } from "./drivers/codex.js";
import { copilotDriver } from "./drivers/copilot.js";
import { opencodeDriver } from "./drivers/opencode.js";
import { defaultProviderForDriver, findProviderPreset } from "./providers.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "./types.js";

export * from "./types.js";
export * from "./providers.js";
export * from "./detect.js";
export { classifyHarnessError, parseGenericJsonEvent } from "./common.js";

const DRIVERS: Readonly<Record<HarnessDriverId, HarnessDriver>> = {
  "claude-code": claudeCodeDriver,
  codex: codexDriver,
  copilot: copilotDriver,
  antigravity: antigravityDriver,
  opencode: opencodeDriver,
};

export function getHarnessDriver(id: HarnessDriverId): HarnessDriver {
  return DRIVERS[id];
}

export function billingModeForHarness(config: HarnessConfig): BillingMode {
  if (config.driver === "copilot" || config.auth === "github_token") return "credits";
  if (config.auth === "subscription" || config.auth === "self_hosted") return "subscription";
  return "api";
}

function driverLabel(driver: HarnessDriverId, provider: string, auth: HarnessConfig["auth"]): string {
  const preset = findProviderPreset(provider);
  const name = preset?.label.split(" (")[0] ?? driver;
  if (auth === "subscription") return `${name} (subscription)`;
  if (auth === "github_token") return "GitHub Copilot (GITHUB_TOKEN)";
  if (auth === "self_hosted") return `${name} (self-hosted subscription)`;
  return driver === "opencode" ? `${name} via OpenCode` : `${name} (API key)`;
}

/**
 * Resolve the active harness configuration and host-side auth credential.
 * Backwards-compatible: if factory.yaml has no `harness:` block, defaults to
 * claude-code with FACTORY_HARNESS_AUTH || CLAUDE_CODE_OAUTH_TOKEN || ANTHROPIC_API_KEY.
 */
export function resolveHarness(
  factoryConfig?: Pick<FactoryConfig, "harness"> | null,
  env: NodeJS.ProcessEnv = process.env,
  overrideSecret?: string,
): ResolvedHarness {
  const configured: HarnessConfig = factoryConfig?.harness ?? {
    driver: "claude-code",
    auth: (env["CLAUDE_CODE_OAUTH_TOKEN"] || (env["FACTORY_HARNESS_AUTH"]?.startsWith("sk-ant-oat"))) ? "subscription" : "api_key",
    provider: "anthropic",
  };

  const driver = configured.driver;
  const provider = configured.provider ?? defaultProviderForDriver(driver);
  const preset = findProviderPreset(provider);

  let authSecret = (overrideSecret ?? "").trim();
  if (!authSecret) {
    authSecret = (env["FACTORY_HARNESS_AUTH"] ?? "").trim();
  }
  if (!authSecret) {
    if (driver === "claude-code") {
      authSecret = (env["CLAUDE_CODE_OAUTH_TOKEN"] ?? env["ANTHROPIC_API_KEY"] ?? "").trim();
    } else if (driver === "codex") {
      authSecret = (env["CODEX_AUTH_B64"] ?? env["OPENAI_API_KEY"] ?? "").trim();
    } else if (driver === "copilot") {
      authSecret = (env["GITHUB_TOKEN"] ?? env["GH_TOKEN"] ?? "").trim();
    } else if (driver === "antigravity") {
      authSecret = (env["GEMINI_API_KEY"] ?? "").trim();
    } else if (preset) {
      authSecret = (env[preset.envVar] ?? "").trim();
    }
  }

  const effectiveAuth =
    driver === "claude-code" && authSecret.startsWith("sk-ant-oat")
      ? "subscription"
      : configured.auth;

  const finalConfig: HarnessConfig = {
    ...configured,
    auth: effectiveAuth,
    provider,
  };

  return {
    config: finalConfig,
    driver,
    auth: effectiveAuth,
    provider,
    billingMode: billingModeForHarness(finalConfig),
    authSecret,
    label: driverLabel(driver, provider, effectiveAuth),
  };
}

export function hasHarnessAuth(resolved: ResolvedHarness): boolean {
  if (resolved.auth === "self_hosted") return true;
  if (resolved.auth === "github_token") return Boolean(resolved.authSecret || process.env["GITHUB_TOKEN"]);
  return resolved.authSecret.length > 0;
}

export function ensureHarnessCli(factoryConfig?: Pick<FactoryConfig, "harness"> | null): { readonly driver: HarnessDriverId; readonly installed: boolean; readonly message: string } {
  const resolved = resolveHarness(factoryConfig);
  const drv = getHarnessDriver(resolved.driver);
  const whichCmd = process.platform === "win32" ? "where" : "which";
  try {
    execFileSync(whichCmd, [drv.binaryName], { stdio: "ignore", timeout: 5_000 });
    return { driver: drv.id, installed: true, message: `${drv.binaryName} CLI is already installed.` };
  } catch {
    // Install via npm / shell
  }
  const res = spawnSync(drv.installCommand, { shell: true, stdio: "inherit", timeout: 180_000 });
  if (res.status !== 0) {
    throw new Error(`Failed to install ${drv.binaryName} CLI via \`${drv.installCommand}\` (exit ${res.status ?? 1}).`);
  }
  return { driver: drv.id, installed: true, message: `Installed ${drv.binaryName} CLI via \`${drv.installCommand}\`.` };
}

export async function runHarnessSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
  const drv = getHarnessDriver(resolved.driver);
  return drv.runSession(resolved, opts);
}

export async function runOneShotText(resolved: ResolvedHarness, opts: OneShotTextOptions): Promise<string> {
  const drv = getHarnessDriver(resolved.driver);
  return drv.runOneShot(resolved, opts);
}
