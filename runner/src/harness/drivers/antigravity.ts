import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundPromptForArgv, buildCleanSubprocessEnv, spawnJsonlHarness } from "../common.js";
import { genericLimit, parseAntigravityLimit } from "../limits.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

export const antigravityDriver: HarnessDriver = {
  id: "antigravity",
  binaryName: "agy",
  installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",

  async runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
    const isSelfHostedSub = resolved.auth === "self_hosted" || resolved.auth === "subscription";
    const allowEnv: Record<string, string> = { ...(opts.extraEnv ?? {}) };

    if (!isSelfHostedSub && resolved.authSecret) {
      allowEnv["GEMINI_API_KEY"] = resolved.authSecret;
      const cfgDir = join(opts.homeDir, ".gemini", "antigravity-cli");
      mkdirSync(cfgDir, { recursive: true });
      writeFileSync(join(cfgDir, "settings.json"), `${JSON.stringify({ modelProvider: "gemini" }, null, 2)}\n`, "utf8");
    }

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
