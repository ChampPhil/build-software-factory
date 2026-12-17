import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentSession } from "../../isolate/agent-runner.js";
import { startAnthropicProxy } from "../../proxy/anthropic-proxy.js";
import { isClaudeOAuthSecret } from "../claude-oauth.js";
import { genericLimit, parseClaudeLimit } from "../limits.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, OneShotTextOptions, ResolvedHarness } from "../types.js";

export const claudeCodeDriver: HarnessDriver = {
  id: "claude-code",
  binaryName: "claude",
  installCommand: "npm install -g @anthropic-ai/claude-code",

  async runSession(resolved: ResolvedHarness, opts: HarnessRunOptions): Promise<HarnessRunOutput> {
    const isOAuth = resolved.auth === "subscription" || isClaudeOAuthSecret(resolved.authSecret);
    const proxy = await startAnthropicProxy({
      realApiKey: resolved.authSecret,
      authMode: isOAuth ? "oauth" : "api_key",
      billingMode: isOAuth ? "subscription" : "api",
      role: opts.role,
      budgetUsd: opts.budgetUsd,
      ...(opts.initialSpentUsd !== undefined ? { initialSpentUsd: opts.initialSpentUsd } : {}),
      ...(opts.forbiddenSecrets ? { secrets: opts.forbiddenSecrets } : {}),
      ...(opts.omitThinking !== undefined ? { omitThinking: opts.omitThinking } : {}),
      ...(opts.budgetFile ? { budgetFile: opts.budgetFile } : {}),
      ...(opts.pollSteer ? { pollSteer: opts.pollSteer } : {}),
      ...(opts.onSteerDelivered ? { onSteerDelivered: opts.onSteerDelivered } : {}),
      ...(opts.onLiveEvent ? { onLiveEvent: opts.onLiveEvent } : {}),
    });

    try {
      const out = await runAgentSession({
        role: opts.role,
        model: opts.model,
        prompt: opts.prompt,
        ...(opts.systemPrompt ? { systemPrompt: opts.systemPrompt } : {}),
        workspaceDir: opts.workspaceDir,
        showThinking: opts.omitThinking !== true,
        homeDir: opts.homeDir,
        outDir: opts.outDir,
        proxyUrl: proxy.url,
        proxyToken: proxy.token,
        ...(opts.resumeSessionId !== undefined ? { resumeSessionId: opts.resumeSessionId } : {}),
        ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
        ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        ...(opts.extraEnv ? { extraEnv: opts.extraEnv } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(process.env["FACTORY_CLAUDE_BIN"] ? { claudeBin: process.env["FACTORY_CLAUDE_BIN"] } : {}),
        forbiddenSecrets: [resolved.authSecret, ...(opts.forbiddenSecrets ?? [])].filter(Boolean),
      });

      // A limit only counts when the run really stopped on it: a "rejected" notice during a run that finished is not a stop.
      const stopped = out.exitCode !== 0 || out.limitFacts?.resultError != null;
      const limit = stopped ? (parseClaudeLimit(out.limitFacts ?? {}, `${out.finalText}\n${out.stderr}`) ?? genericLimit(`${out.finalText}\n${out.stderr}`)) : null;
      return {
        ...(limit ? { limit } : {}),
        exitCode: out.exitCode,
        sessionId: out.sessionId,
        finalText: out.finalText,
        stderr: out.stderr,
        timedOut: out.timedOut,
        spentUsd: proxy.spentUsd(),
        deliveredSteers: proxy.deliveredSteers(),
        trajectory: proxy.trajectory(),
        trajectoryGz: proxy.exportTrajectoryGz(),
      };
    } finally {
      await proxy.close();
    }
  },

  async runOneShot(resolved: ResolvedHarness, opts: OneShotTextOptions): Promise<string> {
    const isOAuth = resolved.auth === "subscription" || isClaudeOAuthSecret(resolved.authSecret);
    if (!isOAuth) {
      const res = await (opts.fetchImpl ?? fetch)("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": resolved.authSecret,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: opts.model,
          max_tokens: opts.maxTokens ?? 4096,
          ...(opts.systemPrompt ? { system: opts.systemPrompt } : {}),
          messages: [{ role: "user", content: opts.userPrompt }],
        }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
      });
      if (!res.ok) throw new Error(`Anthropic Messages API failed with HTTP ${res.status}`);
      const body = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
      return (body.content ?? []).filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n").trim();
    }

    // OAuth subscription tokens must only be used through the official Claude Code CLI.
    const scratch = mkdtempSync(join(tmpdir(), "bsf-claude-oneshot-"));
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
        forbiddenSecrets: [resolved.authSecret].filter(Boolean),
      });
      if (res.exitCode !== 0 && !res.finalText) {
        throw new Error(`Claude Code one-shot failed (exit ${res.exitCode}): ${res.stderr.slice(0, 300)}`);
      }
      return res.finalText.trim();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
};
