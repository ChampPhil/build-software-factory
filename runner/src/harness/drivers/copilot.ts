import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundPromptForArgv, buildCleanSubprocessEnv, spawnJsonlHarness } from "../common.js";
import { assertProxyOnlyEnv, meteredProviderRoute, startMeteredProxy, withProxyAccounting, withoutLiveFeed } from "../metered.js";
import { findProviderPreset } from "../providers.js";
import { genericLimit, parseCopilotLimit } from "../limits.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

/**
 * Copilot with the owner's own provider key (bring your own key). The CLI is pointed at the factory's proxy as an
 * OpenAI-style provider, told to stay offline, and given no GitHub token at all: it never talks to GitHub, and the
 * real key stays in the proxy.
 */
async function runCopilotWithOwnKey(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
  const providerKey = findProviderPreset(resolved.provider)?.opencodePrefix ?? resolved.provider;
  const provided = meteredProviderRoute(resolved.provider, resolved.authSecret, {
    prefix: `/p/${providerKey}`,
    model: opts.model,
    ...(resolved.config.base_url ? { baseUrl: resolved.config.base_url } : {}),
  });
  // Copilot's bring-your-own-key mode speaks the OpenAI chat protocol; providers that do not are refused up front.
  if (!provided.route.adapters.some((a) => a.id === "openai-chat")) {
    throw new Error(`GitHub Copilot can only use an OpenAI-style provider key, and "${resolved.provider}" is not one. Choose openai, openrouter, xai, deepseek, mistral, groq, together, fireworks, cerebras, azure or custom-openai.`);
  }
  const proxy = await startMeteredProxy(opts, [provided.route], [resolved.authSecret]);
  try {
    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      allowEnv: {
        ...(opts.extraEnv ?? {}),
        COPILOT_PROVIDER_BASE_URL: `${proxy.urlFor(provided.route.prefix)}${provided.clientPath}`,
        COPILOT_PROVIDER_API_KEY: proxy.token,
        COPILOT_PROVIDER_TYPE: "openai",
        COPILOT_MODEL: opts.model,
        COPILOT_OFFLINE: "true",
      },
    });
    assertProxyOnlyEnv(env, proxy.token, [resolved.authSecret, ...(opts.forbiddenSecrets ?? [])]);
    const combinedPrompt = opts.systemPrompt ? `${opts.systemPrompt}\n\n---\n\n${opts.prompt}` : opts.prompt;
    const argPrompt = boundPromptForArgv(combinedPrompt, opts.outDir);
    const out = await spawnJsonlHarness({
      bin: "copilot",
      args: [
        "-p", argPrompt,
        ...(argPrompt === combinedPrompt ? [] : ["--add-dir", opts.outDir]),
        "--model", opts.model,
        "--output-format", "json",
        "--silent",
        ...(opts.readOnly ? [] : ["--allow-all-tools"]),
      ],
      cwd: opts.workspaceDir,
      env,
      runOpts: withoutLiveFeed(opts),
      detectLimit: (text) => parseCopilotLimit(text) ?? genericLimit(text),
      secrets: [resolved.authSecret, proxy.token, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
    });
    return withProxyAccounting(out, proxy);
  } finally {
    await proxy.close();
  }
}

/** One AI credit is one cent (GitHub's usage-based billing), and the usage file counts in billionths of a credit. */
const USD_PER_NANO_AIU = 0.01 / 1e9;

/**
 * Reads the total spent from the file `copilot --usage-output-file` writes at the end of a run.
 * The total is the first `totalNanoAiu` number found, looking from the top down, so one run is never counted twice.
 * Returns 0 when the file is missing or cannot be read, because a missing figure must never fail the run.
 */
export function readCopilotUsageUsd(file: string): number {
  if (!existsSync(file)) return 0;
  try {
    const find = (node: unknown, depth: number): number | null => {
      if (!node || typeof node !== "object" || depth > 4) return null;
      const rec = node as Record<string, unknown>;
      const own = rec["totalNanoAiu"];
      if (typeof own === "number" && Number.isFinite(own) && own >= 0) return own;
      for (const v of Object.values(rec)) {
        const found = find(v, depth + 1);
        if (found !== null) return found;
      }
      return null;
    };
    const nano = find(JSON.parse(readFileSync(file, "utf8")), 0);
    return nano === null ? 0 : nano * USD_PER_NANO_AIU;
  } catch {
    return 0;
  }
}

export const copilotDriver: HarnessDriver = {
  id: "copilot",
  binaryName: "copilot",
  installCommand: "npm install -g @github/copilot@latest",
  // The oldest version checked against the usage file and `copilot-requests` sign-in this driver relies on.
  minVersion: "1.0.128",

  async runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
    if (resolved.auth === "api_key") return runCopilotWithOwnKey(resolved, opts);
    // Personal repos use a fine-grained PAT in FACTORY_HARNESS_AUTH (mapped to COPILOT_GITHUB_TOKEN);
    // org repos with org-billed Copilot CLI enabled use the built-in GITHUB_TOKEN.
    const patToken = resolved.authSecret.trim();
    const ghToken = process.env["GITHUB_TOKEN"] || process.env["GH_TOKEN"] || "";
    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      allowEnv: {
        ...(patToken ? { COPILOT_GITHUB_TOKEN: patToken } : {}),
        ...(ghToken ? { GITHUB_TOKEN: ghToken } : {}),
        ...(opts.extraEnv ?? {}),
      },
    });

    const combinedPrompt = opts.systemPrompt
      ? `${opts.systemPrompt}\n\n---\n\n${opts.prompt}`
      : opts.prompt;
    const argPrompt = boundPromptForArgv(combinedPrompt, opts.outDir);

    mkdirSync(opts.outDir, { recursive: true });
    const usageFile = join(opts.outDir, "copilot-usage.json");
    const maxCredits = resolved.config.max_ai_credits ?? 50;
    const args = [
      "-p", argPrompt,
      ...(argPrompt === combinedPrompt ? [] : ["--add-dir", opts.outDir]),
      "--model", opts.model,
      "--output-format", "json",
      "--silent",
      "--max-ai-credits", String(maxCredits),
      "--usage-output-file", usageFile,
      ...(opts.readOnly ? [] : ["--allow-all-tools"]),
    ];

    const out = await spawnJsonlHarness({
      bin: "copilot",
      args,
      cwd: opts.workspaceDir,
      env,
      runOpts: opts,
      // Stops the run if the tool ever reports a running cost; `--max-ai-credits` is the tool's own cap.
      budgetUsd: opts.budgetUsd,
      detectLimit: (text) => parseCopilotLimit(text) ?? genericLimit(text),
      secrets: [patToken, ghToken, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
    });

    return {
      ...out,
      spentUsd: (opts.initialSpentUsd ?? 0) + readCopilotUsageUsd(usageFile),
    };
  },

  async runOneShot(resolved: ResolvedHarness, opts: OneShotTextOptions): Promise<string> {
    const scratch = mkdtempSync(join(tmpdir(), "bsf-copilot-oneshot-"));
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
        throw new Error(`Copilot CLI one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
};
