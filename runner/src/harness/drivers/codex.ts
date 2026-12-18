import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCleanSubprocessEnv, spawnJsonlHarness } from "../common.js";
import { assertNoSecretIn, assertProxyOnlyEnv, meteredProviderRoute, startMeteredProxy, withProxyAccounting, withoutLiveFeed } from "../metered.js";
import { genericLimit, parseCodexLimit } from "../limits.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

function extractCodexRefreshToken(jsonText: string): string | null {
  try {
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (typeof parsed["refresh_token"] === "string" && parsed["refresh_token"]) return parsed["refresh_token"];
    const tokens = parsed["tokens"] as Record<string, unknown> | undefined;
    if (tokens && typeof tokens["refresh_token"] === "string" && tokens["refresh_token"]) return tokens["refresh_token"];
    return null;
  } catch {
    return null;
  }
}

/**
 * Pure helper (borrowed from alexhawat/mergeCraft scripts/codex_auth_writeback.py):
 * returns the updated base64 auth.json ONLY when Codex rotated refresh_token in place.
 */
export function detectRotatedCodexAuth(originalSecret: string, updatedJsonText: string): string | null {
  const raw = originalSecret.trim();
  const originalJson = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const prev = extractCodexRefreshToken(originalJson);
  const next = extractCodexRefreshToken(updatedJsonText);
  if (!next || next === prev) return null;
  return Buffer.from(updatedJsonText, "utf8").toString("base64");
}

function maybeWriteBackRotatedCodexAuth(originalSecret: string, codexHome: string): void {
  const repo = process.env["GITHUB_REPOSITORY"];
  if (!repo) return;
  const authPath = join(codexHome, "auth.json");
  if (!existsSync(authPath)) return;
  try {
    const updatedJson = readFileSync(authPath, "utf8");
    const rotatedB64 = detectRotatedCodexAuth(originalSecret, updatedJson);
    if (!rotatedB64) return;
    // Never echo gh output or file content; secrets stay strictly on stdin.
    const res = spawnSync("gh", ["secret", "set", "FACTORY_HARNESS_AUTH", "--repo", repo], {
      input: rotatedB64,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 20_000,
    });
    if (res.status === 0) {
      process.stdout.write("Persisted rotated Codex refresh token back to FACTORY_HARNESS_AUTH.\n");
    } else {
      process.stderr.write("Note: Codex rotated its refresh token, but FACTORY_HARNESS_AUTH could not be updated automatically (ensure the Factory App has secrets: write permission).\n");
    }
  } catch {
    // Non-fatal; never leak token details.
  }
}

function prepareCodexAuth(resolved: ResolvedHarness, codexHome: string): Record<string, string> {
  mkdirSync(codexHome, { recursive: true });
  const env: Record<string, string> = { CODEX_HOME: codexHome };
  if (resolved.auth === "subscription") {
    const raw = resolved.authSecret.trim();
    const jsonText = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const authPath = join(codexHome, "auth.json");
    writeFileSync(authPath, jsonText, "utf8");
    if (process.platform !== "win32") chmodSync(authPath, 0o600);
  }
  // An API key never reaches the agent: API-key runs go through the factory's proxy (runCodexWithProxy), which holds it.
  return env;
}

/** The only provider the agent knows about in an API-key run: the factory's own proxy, spoken to in the Responses protocol. */
export function codexProxyConfig(baseUrl: string): string {
  return [
    "# Written by the software factory. The key is not here: the proxy holds it.",
    'model_provider = "bsf"',
    // A headless run has nobody to ask, so it never asks (set here, in the file, so no command-line flag can drift).
    'approval_policy = "never"',
    // A search billed per call cannot be counted from tokens, so the agent does not get it.
    'web_search = "disabled"',
    "",
    "[model_providers.bsf]",
    'name = "bsf"',
    `base_url = ${JSON.stringify(baseUrl)}`,
    'wire_api = "responses"',
    'env_key = "BSF_PROXY_TOKEN"',
    "supports_websockets = false",
    "",
  ].join("\n");
}

function codexPrompt(opts: HarnessRunOptions): string {
  return opts.systemPrompt
    ? `${opts.systemPrompt}\n\n---\n\n${opts.prompt}\n\n(If \`${join(opts.outDir, "steer.md")}\` appears while you work, read it for live notes from the repository owner.)`
    : opts.prompt;
}

function codexArgs(opts: HarnessRunOptions): string[] {
  return [
    "exec",
    "--json",
    "--model", opts.model,
    "--sandbox", opts.readOnly ? "read-only" : "workspace-write",
    "-",
  ];
}

async function runCodexWithProxy(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
  const provided = meteredProviderRoute("openai", resolved.authSecret, { prefix: "", model: opts.model, ...(resolved.config.base_url ? { baseUrl: resolved.config.base_url } : {}) });
  const proxy = await startMeteredProxy(opts, [provided.route], [resolved.authSecret]);
  const codexHome = mkdtempSync(join(tmpdir(), "bsf-codex-auth-"));
  try {
    const config = codexProxyConfig(`${proxy.url}${provided.clientPath}`);
    assertNoSecretIn("the Codex config", config, [resolved.authSecret]);
    writeFileSync(join(codexHome, "config.toml"), config, "utf8");
    const env = buildCleanSubprocessEnv({
      homeDir: opts.homeDir,
      outDir: opts.outDir,
      allowEnv: { ...(opts.extraEnv ?? {}), CODEX_HOME: codexHome, BSF_PROXY_TOKEN: proxy.token },
    });
    assertProxyOnlyEnv(env, proxy.token, [resolved.authSecret, ...(opts.forbiddenSecrets ?? [])]);
    const out = await spawnJsonlHarness({
      bin: "codex",
      args: codexArgs(opts),
      cwd: opts.workspaceDir,
      env,
      runOpts: withoutLiveFeed(opts),
      detectLimit: (text) => parseCodexLimit(text) ?? genericLimit(text),
      secrets: [resolved.authSecret, proxy.token, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
      stdinText: codexPrompt(opts),
    });
    return withProxyAccounting(out, proxy);
  } finally {
    await proxy.close();
    rmSync(codexHome, { recursive: true, force: true });
  }
}

export const codexDriver: HarnessDriver = {
  id: "codex",
  binaryName: "codex",
  installCommand: "npm install -g @openai/codex",

  async runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
    if (resolved.auth === "api_key") return runCodexWithProxy(resolved, opts);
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
        // `codex exec` cannot answer a question, so approvals are turned off by config (the old `--ask-for-approval` flag is gone).
        "-c", 'approval_policy="never"',
        "--sandbox", opts.readOnly ? "read-only" : "workspace-write",
        "-",
      ];

      const out = await spawnJsonlHarness({
        bin: "codex",
        args,
        cwd: opts.workspaceDir,
        env,
        runOpts: opts,
      detectLimit: (text) => parseCodexLimit(text) ?? genericLimit(text),
        secrets: [resolved.authSecret, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
        stdinText: combinedPrompt,
      });

      return {
        ...out,
        spentUsd: resolved.billingMode === "subscription" ? 0 : out.spentUsd,
      };
    } finally {
      if (resolved.auth === "subscription" && resolved.authSecret) {
        maybeWriteBackRotatedCodexAuth(resolved.authSecret, codexHome);
      }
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
