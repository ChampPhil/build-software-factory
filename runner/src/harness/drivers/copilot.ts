import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundPromptForArgv, buildCleanSubprocessEnv, spawnJsonlHarness } from "../common.js";
import { genericLimit, parseCopilotLimit } from "../limits.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

export const copilotDriver: HarnessDriver = {
  id: "copilot",
  binaryName: "copilot",
  installCommand: "npm install -g @github/copilot",

  async runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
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

    const maxCredits = resolved.config.max_ai_credits ?? 50;
    const args = [
      "-p", argPrompt,
      ...(argPrompt === combinedPrompt ? [] : ["--add-dir", opts.outDir]),
      "--model", opts.model,
      "--output-format", "json",
      "--silent",
      "--max-ai-credits", String(maxCredits),
      ...(opts.readOnly ? [] : ["--allow-all-tools"]),
    ];

    const out = await spawnJsonlHarness({
      bin: "copilot",
      args,
      cwd: opts.workspaceDir,
      env,
      runOpts: opts,
      detectLimit: (text) => parseCopilotLimit(text) ?? genericLimit(text),
      secrets: [patToken, ghToken, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
    });

    return {
      ...out,
      spentUsd: 0,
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
