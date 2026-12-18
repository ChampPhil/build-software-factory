import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { compareVersions, type BillingMode, type FactoryConfig, HarnessConfig, HarnessDriverId } from "@bsf/shared";
import { DEFAULT_HARNESS_TIMEOUT_MS } from "./common.js";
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
  // Copilot with the owner's own provider key is billed by that provider, in dollars, like any other API-key run.
  if ((config.driver === "copilot" && config.auth !== "api_key") || config.auth === "github_token") return "credits";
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
    } else if (driver === "copilot" && configured.auth === "api_key") {
      authSecret = preset ? (env[preset.envVar] ?? "").trim() : "";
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

function candidateBinDirs(): string[] {
  const home = homedir();
  const dirs = [join(home, ".local", "bin"), join(home, ".opencode", "bin")];
  if (process.platform === "win32") {
    const localAppData = process.env["LOCALAPPDATA"];
    if (localAppData) dirs.push(join(localAppData, "agy", "bin"));
  }
  return dirs.filter((d) => existsSync(d));
}

function addDirsToPath(dirs: readonly string[]): void {
  const current = (process.env["PATH"] ?? "").split(delimiter).filter(Boolean);
  const added: string[] = [];
  for (const d of dirs) {
    if (!current.includes(d)) {
      current.unshift(d);
      added.push(d);
    }
  }
  if (added.length > 0) {
    process.env["PATH"] = current.join(delimiter);
    const ghPath = process.env["GITHUB_PATH"];
    if (ghPath) {
      try {
        appendFileSync(ghPath, `${added.join("\n")}\n`, "utf8");
      } catch {
        // non-fatal outside Actions
      }
    }
  }
}

export function isHarnessBinaryInstalled(binaryName: string): boolean {
  addDirsToPath(candidateBinDirs());
  const whichCmd = process.platform === "win32" ? "where" : "which";
  try {
    execFileSync(whichCmd, [binaryName], { stdio: "ignore", timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

/** True when the tool is on the machine but older than the oldest version its driver works with. */
function isOlderThanMinimum(drv: HarnessDriver): boolean {
  if (!drv.minVersion || !isHarnessBinaryInstalled(drv.binaryName)) return false;
  const ver = spawnSync(drv.binaryName, ["--version"], { shell: process.platform === "win32", encoding: "utf8", timeout: 15_000 });
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(`${ver.stdout ?? ""}`);
  return found ? compareVersions(found[0], drv.minVersion) < 0 : false;
}

export function ensureHarnessCli(factoryConfig?: Pick<FactoryConfig, "harness"> | null): { readonly driver: HarnessDriverId; readonly installed: boolean; readonly message: string } {
  const resolved = resolveHarness(factoryConfig);
  const drv = getHarnessDriver(resolved.driver);
  if (isHarnessBinaryInstalled(drv.binaryName) && !isOlderThanMinimum(drv)) {
    return { driver: drv.id, installed: true, message: `${drv.binaryName} CLI is already installed.` };
  }
  const res = spawnSync(drv.installCommand, { shell: true, stdio: "inherit", timeout: 180_000 });
  if (res.status !== 0) {
    throw new Error(`Failed to install ${drv.binaryName} CLI via \`${drv.installCommand}\` (exit ${res.status ?? 1}).`);
  }
  // Pick up newly created user-local bin dirs (e.g. ~/.local/bin for agy) and export to GITHUB_PATH.
  addDirsToPath(candidateBinDirs());
  if (!isHarnessBinaryInstalled(drv.binaryName)) {
    throw new Error(`Installed ${drv.binaryName} via \`${drv.installCommand}\`, but \`${drv.binaryName}\` is still not on PATH.`);
  }
  const ver = spawnSync(drv.binaryName, ["--version"], {
    shell: process.platform === "win32",
    encoding: "utf8",
    timeout: 15_000,
  });
  if (ver.status !== 0) {
    throw new Error(`Installed ${drv.binaryName}, but \`${drv.binaryName} --version\` failed (exit ${ver.status ?? 1}): ${(ver.stderr || ver.stdout || "").trim().slice(0, 200)}`);
  }
  return { driver: drv.id, installed: true, message: `Installed and verified ${drv.binaryName} CLI (${(ver.stdout || "").trim().split(/\r?\n/)[0] || "ok"}).` };
}

export async function runHarnessSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
  const drv = getHarnessDriver(resolved.driver);
  // Every tool gets a wall-clock limit, even when the caller names none.
  return drv.runSession(resolved, { ...opts, timeoutMs: opts.timeoutMs ?? DEFAULT_HARNESS_TIMEOUT_MS });
}

export async function runOneShotText(resolved: ResolvedHarness, opts: OneShotTextOptions): Promise<string> {
  const drv = getHarnessDriver(resolved.driver);
  return drv.runOneShot(resolved, opts);
}
