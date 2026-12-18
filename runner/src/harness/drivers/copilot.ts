import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundPromptForArgv, buildCleanSubprocessEnv, spawnJsonlHarness } from "../common.js";
import { genericLimit, parseCopilotLimit } from "../limits.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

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
