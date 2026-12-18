import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundPromptForArgv, buildCleanSubprocessEnv, spawnJsonlHarness } from "../common.js";
import { findProviderPreset } from "../providers.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

function formatOpenCodeModel(providerId: string, model: string): string {
  if (model.includes("/")) return model;
  const preset = findProviderPreset(providerId);
  const prefix = preset?.opencodePrefix ?? providerId;
  return `${prefix}/${model}`;
}

/** The first part of a web address's host name, such as `my-models` from `https://my-models.openai.azure.com`. */
export function resourceNameFromBaseUrl(baseUrl: string): string | null {
  try {
    const host = new URL(baseUrl).hostname;
    return host.split(".")[0] || null;
  } catch {
    return null;
  }
}

/** Environment for the providers that sign in differently from a single API key. Pure, so it can be tested. */
export function providerSignInEnv(
  preset: ReturnType<typeof findProviderPreset>,
  secret: string,
  baseUrl: string | undefined,
  homeDir: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!preset || !secret) return out;
  if (preset.secretIsFile) {
    mkdirSync(homeDir, { recursive: true });
    const file = join(homeDir, ".bsf-google-credentials.json");
    writeFileSync(file, secret, "utf8");
    if (process.platform !== "win32") chmodSync(file, 0o600);
    out[preset.envVar] = file;
    try {
      const project = (JSON.parse(secret) as Record<string, unknown>)["project_id"];
      if (typeof project === "string" && project) out["GOOGLE_CLOUD_PROJECT"] = project;
    } catch { /* the file is read by the tool; a bad one fails there with its own message */ }
  } else {
    out[preset.envVar] = secret;
  }
  if (preset.baseUrlNameEnvVar && baseUrl) {
    const name = resourceNameFromBaseUrl(baseUrl);
    if (name) out[preset.baseUrlNameEnvVar] = name;
  }
  return out;
}

export const opencodeDriver: HarnessDriver = {
  id: "opencode",
  binaryName: "opencode",
  installCommand: "npm install -g opencode-ai",

  async runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
    const preset = findProviderPreset(resolved.provider);
    const envVar = preset?.envVar ?? "OPENAI_API_KEY";
    const allowEnv: Record<string, string> = { ...(opts.extraEnv ?? {}) };
    if (preset) Object.assign(allowEnv, providerSignInEnv(preset, resolved.authSecret, resolved.config.base_url, opts.homeDir));
    else if (resolved.authSecret) allowEnv[envVar] = resolved.authSecret;

    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      allowEnv,
    });

    const combinedPrompt = opts.systemPrompt
      ? `${opts.systemPrompt}\n\n---\n\n${opts.prompt}`
      : opts.prompt;
    const argPrompt = boundPromptForArgv(combinedPrompt, opts.outDir);

    const providerKey = preset?.opencodePrefix ?? resolved.provider;
    const fileConfig = {
      ...(resolved.config.base_url && !preset?.baseUrlNameEnvVar
        ? {
            provider: {
              [providerKey]: {
                npm: "@ai-sdk/openai-compatible",
                options: { baseURL: resolved.config.base_url, apiKey: `{env:${envVar}}` },
              },
            },
          }
        : {}),
      // The long-prompt file lives outside the workspace, so allow exactly that folder.
      ...(argPrompt === combinedPrompt ? {} : { permission: { external_directory: { [`${opts.outDir}/**`]: "allow" } } }),
    };
    if (Object.keys(fileConfig).length > 0) {
      const cfgDir = join(opts.homeDir, ".config", "opencode");
      mkdirSync(cfgDir, { recursive: true });
      writeFileSync(join(cfgDir, "opencode.json"), `${JSON.stringify({ $schema: "https://opencode.ai/config.json", ...fileConfig }, null, 2)}\n`, "utf8");
    }

    const modelArg = formatOpenCodeModel(resolved.provider, opts.model);
    const args = [
      "run",
      "--format", "json",
      "--model", modelArg,
      argPrompt,
    ];

    return spawnJsonlHarness({
      bin: "opencode",
      args,
      cwd: opts.workspaceDir,
      env,
      runOpts: opts,
      // OpenCode reports the cost of every step, so the factory can stop it at the run's allowance.
      ...(resolved.billingMode === "api" ? { budgetUsd: opts.budgetUsd } : {}),
      secrets: [resolved.authSecret, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
    });
  },

  async runOneShot(resolved: ResolvedHarness, opts: OneShotTextOptions): Promise<string> {
    const scratch = mkdtempSync(join(tmpdir(), "bsf-opencode-oneshot-"));
    try {
      const res = await this.runSession(resolved, {
        role: "chief_of_staff",
        model: opts.model,
        prompt: opts.userPrompt,
        systemPrompt: opts.systemPrompt,
        workspaceDir: opts.cwd ?? scratch,
        homeDir: join(scratch, "home"),
        outDir: join(scratch, "out"),
        budgetUsd: 1,
        readOnly: true,
        timeoutMs: opts.timeoutMs ?? 90_000,
      });
      if (res.exitCode !== 0 && !res.finalText) {
        throw new Error(`OpenCode one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
};
