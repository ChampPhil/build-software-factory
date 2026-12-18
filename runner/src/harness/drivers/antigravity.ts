import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundPromptForArgv, buildCleanSubprocessEnv, spawnJsonlHarness } from "../common.js";
import { assertNoSecretIn, assertProxyOnlyEnv, meteredProviderRoute, startMeteredProxy, withProxyAccounting, withoutLiveFeed } from "../metered.js";
import { genericLimit, parseAntigravityLimit } from "../limits.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

/**
 * Antigravity with a Gemini API key. The tool is told, with its own documented setting (GOOGLE_GEMINI_BASE_URL), to
 * send its Gemini calls to the factory's proxy, which holds the key. `--no-server` keeps it from joining a shared
 * background server that was started elsewhere with other settings, which could send calls around the proxy.
 */
async function runAntigravityWithProxy(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
  // The tool asks for a model by its own display name (and the proxy prices the real model id in each call), so only an id is checked here.
  const model = /^gemini-/i.test(opts.model) ? opts.model : undefined;
  const provided = meteredProviderRoute("gemini", resolved.authSecret, { prefix: "", ...(model ? { model } : {}), ...(resolved.config.base_url ? { baseUrl: resolved.config.base_url } : {}) });
  const proxy = await startMeteredProxy(opts, [provided.route], [resolved.authSecret]);
  try {
    const settings = `${JSON.stringify({ modelProvider: "gemini" }, null, 2)}\n`;
    const cfgDir = join(opts.homeDir, ".gemini", "antigravity-cli");
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, "settings.json"), settings, "utf8");
    assertNoSecretIn("the Antigravity settings", settings, [resolved.authSecret]);

    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      allowEnv: { ...(opts.extraEnv ?? {}), GEMINI_API_KEY: proxy.token, GOOGLE_GEMINI_BASE_URL: proxy.url },
    });
    assertProxyOnlyEnv(env, proxy.token, [resolved.authSecret, ...(opts.forbiddenSecrets ?? [])]);

    const combinedPrompt = opts.systemPrompt ? `${opts.systemPrompt}\n\n---\n\n${opts.prompt}` : opts.prompt;
    const argPrompt = boundPromptForArgv(combinedPrompt, opts.outDir);
    const timeoutSec = Math.max(30, Math.round((opts.timeoutMs ?? 60 * 60 * 1000) / 1000));
    const out = await spawnJsonlHarness({
      bin: "agy",
      args: [
        "-p", argPrompt,
        ...(argPrompt === combinedPrompt ? [] : ["--add-dir", opts.outDir]),
        "--output-format", "stream-json",
        "--no-server",
        ...(opts.readOnly ? ["--mode", "plan"] : ["--mode", "accept-edits", "--dangerously-skip-permissions"]),
        "--print-timeout", `${timeoutSec}s`,
        ...(opts.model ? ["--model", opts.model] : []),
      ],
      cwd: opts.workspaceDir,
      env,
      runOpts: withoutLiveFeed(opts),
      detectLimit: (text) => parseAntigravityLimit(text) ?? genericLimit(text),
      secrets: [resolved.authSecret, proxy.token, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
    });
    return withProxyAccounting(out, proxy);
  } finally {
    await proxy.close();
  }
}

export const antigravityDriver: HarnessDriver = {
  id: "antigravity",
  binaryName: "agy",
  installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",

  async runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
    if (resolved.auth === "api_key") return runAntigravityWithProxy(resolved, opts);
    const isSelfHostedSub = resolved.auth === "self_hosted" || resolved.auth === "subscription";
    const allowEnv: Record<string, string> = { ...(opts.extraEnv ?? {}) };

    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      preserveHome: isSelfHostedSub,
      allowEnv,
    });

    const combinedPrompt = opts.systemPrompt
      ? `${opts.systemPrompt}\n\n---\n\n${opts.prompt}`
      : opts.prompt;
    const argPrompt = boundPromptForArgv(combinedPrompt, opts.outDir);

    const timeoutSec = Math.max(30, Math.round((opts.timeoutMs ?? 60 * 60 * 1000) / 1000));
    const args = [
      "-p", argPrompt,
      ...(argPrompt === combinedPrompt ? [] : ["--add-dir", opts.outDir]),
      "--output-format", "stream-json",
      ...(opts.readOnly ? ["--mode", "plan"] : ["--mode", "accept-edits", "--dangerously-skip-permissions"]),
      "--print-timeout", `${timeoutSec}s`,
      ...(opts.model ? ["--model", opts.model] : []),
    ];

    const out = await spawnJsonlHarness({
      bin: "agy",
      args,
      cwd: opts.workspaceDir,
      env,
      runOpts: opts,
      detectLimit: (text) => parseAntigravityLimit(text) ?? genericLimit(text),
      secrets: [resolved.authSecret, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
    });

    return {
      ...out,
      spentUsd: isSelfHostedSub ? 0 : out.spentUsd,
    };
  },

  async runOneShot(resolved: ResolvedHarness, opts: OneShotTextOptions): Promise<string> {
    const scratch = mkdtempSync(join(tmpdir(), "bsf-agy-oneshot-"));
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
        throw new Error(`Antigravity one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
};
