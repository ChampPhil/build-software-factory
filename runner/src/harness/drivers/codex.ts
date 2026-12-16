import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCleanSubprocessEnv, spawnJsonlHarness } from "../common.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

function prepareCodexAuth(resolved: ResolvedHarness, codexHome: string): Record<string, string> {
  mkdirSync(codexHome, { recursive: true });
  const env: Record<string, string> = { CODEX_HOME: codexHome };
  if (resolved.auth === "subscription") {
    const raw = resolved.authSecret.trim();
    const jsonText = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const authPath = join(codexHome, "auth.json");
    writeFileSync(authPath, jsonText, "utf8");
    if (process.platform !== "win32") chmodSync(authPath, 0o600);
  } else if (resolved.authSecret) {
    env["OPENAI_API_KEY"] = resolved.authSecret;
  }
  return env;
}

export const codexDriver: HarnessDriver = {
  id: "codex",
  binaryName: "codex",
  installCommand: "npm install -g @openai/codex",

  async runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
    const codexHome = mkdtempSync(join(tmpdir(), "bsf-codex-auth-"));
    try {
      const authEnv = prepareCodexAuth(resolved, codexHome);
      const env = buildCleanSubprocessEnv({
        homeDir: opts.homeDir,
        outDir: opts.outDir,
        allowEnv: { ...authEnv, ...(opts.extraEnv ?? {}) },
      });
      const combinedPrompt = opts.systemPrompt
        ? `${opts.systemPrompt}\n\n---\n\n${opts.prompt}\n\n(If \`${join(opts.outDir, "steer.md")}\` appears while you work, read it for live notes from the repository owner.)`
        : opts.prompt;

      const args = [
        "exec",
        "--json",
        "--model", opts.model,
        "--ask-for-approval", "never",
        "--sandbox", opts.readOnly ? "read-only" : "workspace-write",
        "-",
      ];

      const out = await spawnJsonlHarness({
        bin: "codex",
        args,
        cwd: opts.workspaceDir,
        env,
        runOpts: opts,
        secrets: [resolved.authSecret, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
        stdinText: combinedPrompt,
      });

      return {
        ...out,
        spentUsd: resolved.billingMode === "subscription" ? 0 : out.spentUsd,
      };
    } finally {
      rmSync(codexHome, { recursive: true, force: true });
    }
  },

  async runOneShot(resolved: ResolvedHarness, opts: OneShotTextOptions): Promise<string> {
    const scratch = mkdtempSync(join(tmpdir(), "bsf-codex-oneshot-"));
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
        throw new Error(`Codex one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
};
