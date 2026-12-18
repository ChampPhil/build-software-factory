import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { HarnessDriverId, LiveLine, TrajectoryEvent, UsageLimit } from "@bsf/shared";
import { redactValues } from "../lib/redact.js";
import type { HarnessRunOptions, HarnessRunOutput } from "./types.js";
import { limitFromText, looksLikeLimit } from "./limits.js";

const BLOCKED_ENV_PREFIXES = [
  "GITHUB_", "ACTIONS_", "RUNNER_", "FACTORY_", "AWS_", "AZURE_",
  "GOOGLE_", "STRIPE_", "OPENAI_", "ANTHROPIC_", "NPM_TOKEN", "GH_TOKEN",
  "CLAUDE_CODE_OAUTH_", "CODEX_AUTH_", "OPENROUTER_", "XAI_", "DEEPSEEK_",
  "MISTRAL_", "GROQ_", "TOGETHER_", "FIREWORKS_", "CEREBRAS_", "GEMINI_",
];

const BLOCKED_ENV_EXACT = new Set([
  "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES",
  "NODE_OPTIONS", "PYTHONPATH", "RUBYOPT", "PERL5OPT",
  "BASH_ENV", "ENV", "PROMPT_COMMAND",
]);

export function buildCleanSubprocessEnv(opts: {
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly outDir: string;
  readonly allowEnv?: Readonly<Record<string, string>>;
  readonly preserveHome?: boolean;
}): Record<string, string> {
  const src = opts.baseEnv ?? process.env;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (BLOCKED_ENV_EXACT.has(upper)) continue;
    if (BLOCKED_ENV_PREFIXES.some((p) => upper.startsWith(p))) continue;
    out[k] = v;
  }
  if (!opts.preserveHome) {
    out["HOME"] = opts.homeDir;
    out["USERPROFILE"] = opts.homeDir;
    out["XDG_CONFIG_HOME"] = join(opts.homeDir, ".config");
    out["XDG_CACHE_HOME"] = join(opts.homeDir, ".cache");
  }
  out["BSF_OUT_DIR"] = opts.outDir;
  if (opts.allowEnv) {
    for (const [k, v] of Object.entries(opts.allowEnv)) {
      if (v !== "") out[k] = v;
    }
  }
  return out;
}

export function exportTrajectoryGz(events: readonly TrajectoryEvent[]): Buffer {
  const jsonl = events.map((e) => JSON.stringify(e)).join("\n") + (events.length ? "\n" : "");
  return gzipSync(Buffer.from(jsonl, "utf8"));
}

export interface ParsedStreamChunk {
  readonly event?: TrajectoryEvent;
  readonly live?: LiveLine;
  readonly textDelta?: string;
  readonly sessionId?: string;
  /** The total spent so far, when the tool reports a running total. */
  readonly costUsd?: number;
  /** The cost of one finished model step, when the tool reports each step on its own. Add these up. */
  readonly stepCostUsd?: number;
}

/** The longest any coding tool may run when the caller sets no limit of its own. */
export const DEFAULT_HARNESS_TIMEOUT_MS = 60 * 60 * 1000;

export function parseGenericJsonEvent(
  rawLine: string,
  role: TrajectoryEvent["role"],
  turn: number,
  secrets: readonly string[],
): ParsedStreamChunk | null {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith("{")) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
  const now = new Date().toISOString();
  const type = typeof obj["type"] === "string" ? obj["type"] : "";
  const sessionId =
    typeof obj["session_id"] === "string" ? obj["session_id"]
      : typeof obj["thread_id"] === "string" ? obj["thread_id"]
        : typeof obj["sessionID"] === "string" ? obj["sessionID"]
          : undefined;
  const costUsd = typeof obj["cost_usd"] === "number" ? obj["cost_usd"]
    : typeof obj["cost"] === "number" ? obj["cost"] : undefined;
  // Some tools (OpenCode) report each finished step with its own cost and token counts inside `part`.
  const stepPart = (type === "step_finish" || type === "step-finish") && obj["part"] && typeof obj["part"] === "object"
    ? obj["part"] as Record<string, unknown> : null;
  const stepCostUsd = stepPart && typeof stepPart["cost"] === "number" && Number.isFinite(stepPart["cost"]) && stepPart["cost"] > 0
    ? stepPart["cost"] : undefined;

  // Tool call / command events across codex, opencode, agy, copilot
  if (type.includes("tool") || type === "command_execution" || type === "item.started") {
    const item = (obj["item"] ?? obj["part"] ?? obj) as Record<string, unknown>;
    const rawTool = item["name"] ?? item["tool"] ?? item["type"];
    const toolName = typeof rawTool === "string" && rawTool.trim() ? rawTool : "tool";
    const rawDetail = typeof item["command"] === "string" ? item["command"]
      : typeof item["input"] === "string" ? item["input"]
        : item["input"] ? JSON.stringify(item["input"])
          : typeof item["output"] === "string" ? item["output"] : "";
    const text = redactValues(rawDetail, secrets).slice(0, 600);
    return {
      ...(sessionId ? { sessionId } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      event: { at: now, turn, role, kind: "tool_use", tool: toolName, text },
      live: { at: now, kind: "tool", tool: toolName, text: `${toolName}: ${text}`.slice(0, 400) },
    };
  }

  // Final / assistant text events
  const candidateText =
    typeof obj["result"] === "string" ? obj["result"]
      : typeof obj["text"] === "string" ? obj["text"]
        : typeof obj["response"] === "string" ? obj["response"]
          : typeof obj["content"] === "string" ? obj["content"]
            : (obj["part"] && typeof (obj["part"] as Record<string, unknown>)["text"] === "string")
              ? String((obj["part"] as Record<string, unknown>)["text"])
              : (obj["item"] && typeof (obj["item"] as Record<string, unknown>)["text"] === "string")
                ? String((obj["item"] as Record<string, unknown>)["text"])
                : undefined;

  if (candidateText) {
    const clean = redactValues(candidateText, secrets);
    return {
      ...(sessionId ? { sessionId } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      textDelta: clean,
      event: { at: now, turn, role, kind: "text", text: clean.slice(0, 4000) },
      live: { at: now, kind: "text", text: clean.slice(0, 400) },
    };
  }

  if (sessionId || costUsd !== undefined || stepCostUsd !== undefined) {
    return {
      ...(sessionId ? { sessionId } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(stepCostUsd !== undefined ? { stepCostUsd } : {}),
    };
  }
  return null;
}

export function boundPromptForArgv(prompt: string, outDir: string, maxBytes = 32_768): string {
  const needsFile =
    Buffer.byteLength(prompt, "utf8") > maxBytes ||
    (process.platform === "win32" && /[\r\n"&|<>^%]/.test(prompt));
  if (!needsFile) return prompt;
  mkdirSync(outDir, { recursive: true });
  const promptPath = join(outDir, "prompt.md");
  writeFileSync(promptPath, prompt, "utf8");
  return `Read and follow the complete instructions in ${promptPath} (all sections, constraints, and required output format).`;
}

/** cmd.exe splits unquoted arguments at spaces and treats `&|<>^()` as commands. */
export function quoteForCmd(arg: string): string {
  return /^[A-Za-z0-9_\-.:=/\\]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`;
}

export async function spawnJsonlHarness(opts: {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly runOpts: HarnessRunOptions;
  readonly secrets: readonly string[];
  readonly stdinText?: string;
  /** Reads the tool's own output for a usage limit. Called only when the tool stopped with an error. */
  readonly detectLimit?: (text: string) => UsageLimit | null;
  /**
   * How much this run may spend, in dollars. When the costs the tool reports add up to this, the process is
   * stopped and the result says so. The tool finishes the model call it is in, so it can overshoot by one call.
   * Leave it out for a plan that is not billed per request.
   */
  readonly budgetUsd?: number;
}): Promise<HarnessRunOutput> {
  mkdirSync(opts.runOpts.homeDir, { recursive: true });
  mkdirSync(opts.runOpts.outDir, { recursive: true });
  mkdirSync(join(opts.runOpts.outDir, "media"), { recursive: true });

  const steerFile = join(opts.runOpts.outDir, "steer.md");
  const seenSteerIds = new Set<string>();
  const deliveredSteers: string[] = [];
  const events: TrajectoryEvent[] = [];
  let turn = 1;
  let spentUsd = opts.runOpts.initialSpentUsd ?? 0;
  /** What this run alone has spent, kept apart from the amount it started with. */
  let runSpentUsd = 0;
  let sessionId: string | null = opts.runOpts.resumeSessionId ?? null;
  const textChunks: string[] = [];
  const rawLines: string[] = [];
  /** Lines that may say why the tool stopped (errors, failed turns), kept even when they are also events. */
  const errorLines: string[] = [];

  let steerTimer: NodeJS.Timeout | undefined;
  if (opts.runOpts.pollSteer) {
    steerTimer = setInterval(() => {
      void opts.runOpts.pollSteer!().then(async (notes) => {
        for (const n of notes) {
          if (seenSteerIds.has(n.id)) continue;
          seenSteerIds.add(n.id);
          deliveredSteers.push(n.note);
          const cleanNote = redactValues(n.note, opts.secrets);
          if (!existsSync(steerFile)) writeFileSync(steerFile, "# Live owner notes\n\n", "utf8");
          appendFileSync(steerFile, `- ${cleanNote}\n`, "utf8");
          const at = new Date().toISOString();
          events.push({ at, turn, role: opts.runOpts.role, kind: "steer", text: cleanNote });
          opts.runOpts.onLiveEvent?.({ at, kind: "steer", text: `Owner note delivered: ${cleanNote}` }, spentUsd);
          await opts.runOpts.onSteerDelivered?.(n);
        }
      }).catch(() => undefined);
    }, 5_000);
    steerTimer.unref();
  }

  return new Promise<HarnessRunOutput>((resolveOut) => {
    const useShell = process.platform === "win32" && !/[\\/]/.test(opts.bin) && !opts.bin.toLowerCase().endsWith(".exe");
    const child = spawn(opts.bin, useShell ? opts.args.map(quoteForCmd) : [...opts.args], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: [opts.stdinText ? "pipe" : "ignore", "pipe", "pipe"],
      shell: useShell,
      detached: process.platform !== "win32",
    });

    if (opts.stdinText && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.write(opts.stdinText);
      child.stdin.end();
    }

    let stdoutBuf = "";
    let stderr = "";
    let timedOut = false;
    let finished = false;
    let budgetStopped = false;

    const killChild = (): void => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, "SIGTERM");
          setTimeout(() => {
            try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* exited */ }
          }, 5_000).unref();
        } else {
          child.kill("SIGTERM");
          setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
        }
      } catch {
        child.kill("SIGTERM");
      }
    };

    if (opts.runOpts.signal?.aborted) {
      killChild();
    } else {
      opts.runOpts.signal?.addEventListener("abort", killChild, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, opts.runOpts.timeoutMs ?? DEFAULT_HARNESS_TIMEOUT_MS);

    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (errorLines.length < 100 && /"type"\s*:\s*"(?:error|turn\.failed|result)"|"error"\s*:|"is_error"\s*:\s*true/i.test(trimmed)) {
        errorLines.push(redactValues(trimmed, opts.secrets).slice(0, 2000));
      }
      const parsed = parseGenericJsonEvent(trimmed, opts.runOpts.role, turn, opts.secrets);
      if (parsed) {
        if (parsed.sessionId) sessionId = parsed.sessionId;
        if (parsed.costUsd !== undefined) {
          spentUsd = parsed.costUsd;
          runSpentUsd = parsed.costUsd;
        }
        if (parsed.stepCostUsd !== undefined) {
          spentUsd += parsed.stepCostUsd;
          runSpentUsd += parsed.stepCostUsd;
        }
        if (!budgetStopped && opts.budgetUsd !== undefined && runSpentUsd >= opts.budgetUsd) {
          budgetStopped = true;
          killChild();
        }
        if (parsed.event) {
          events.push(parsed.event);
          turn++;
        }
        if (parsed.live) opts.runOpts.onLiveEvent?.(parsed.live, spentUsd);
        if (parsed.textDelta) textChunks.push(parsed.textDelta);
      } else {
        rawLines.push(redactValues(trimmed, opts.secrets));
      }
    };

    child.stdout?.on("data", (d: Buffer) => {
      stdoutBuf += d.toString("utf8");
      let nl = stdoutBuf.indexOf("\n");
      while (nl !== -1) {
        handleLine(stdoutBuf.slice(0, nl));
        stdoutBuf = stdoutBuf.slice(nl + 1);
        nl = stdoutBuf.indexOf("\n");
      }
    });

    child.stderr?.on("data", (d: Buffer) => {
      stderr += redactValues(d.toString("utf8"), opts.secrets);
    });

    const finish = (exitCode: number): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      opts.runOpts.signal?.removeEventListener("abort", killChild);
      if (steerTimer) clearInterval(steerTimer);
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      const finalText = textChunks.length > 0 ? textChunks.join("\n").trim() : rawLines.join("\n").trim();
      const signal = [...errorLines, stderr, rawLines.join("\n")].join("\n");
      if (budgetStopped) {
        stderr += `\nFactory budget cap reached ($${runSpentUsd.toFixed(2)} of $${(opts.budgetUsd ?? 0).toFixed(2)}).`;
      }
      const code = budgetStopped && exitCode === 0 ? 1 : exitCode;
      const limit = code !== 0 && !timedOut && !budgetStopped && opts.detectLimit ? opts.detectLimit(signal) : null;
      resolveOut({
        ...(limit ? { limit } : {}),
        ...(budgetStopped ? { budgetStopped: true } : {}),
        exitCode: code,
        sessionId,
        finalText,
        stderr,
        timedOut,
        spentUsd,
        deliveredSteers,
        trajectory: events,
        trajectoryGz: exportTrajectoryGz(events),
      });
    };

    child.on("close", (code) => finish(code ?? (timedOut ? 124 : 1)));
    child.on("error", (err) => {
      stderr += err.message;
      finish(1);
    });
  });
}

export function classifyHarnessError(driver: HarnessDriverId, text: string, opts: { readonly includeLimit?: boolean } = {}): string | null {
  if (/credit balance is too low/i.test(text)) {
    return driver === "claude-code"
      ? "Anthropic API credit balance is too low. Top up billing or switch to a subscription harness with `./.factory/bin/bsf connect`."
      : "Provider API credit balance is too low. Top up billing or run `./.factory/bin/bsf connect` to switch providers.";
  }
  if (/token.*expired|token.*revoked|oauth.*revoked|failed to authenticate|refresh_token|invalid_grant|unauthorized|authentication required|not logged in/i.test(text)) {
    if (driver === "codex") return "Your Codex login expired or was rotated. Run `codex login` (ideally with an isolated CODEX_HOME) and `./.factory/bin/bsf connect --refresh`, or switch to an OPENAI_API_KEY.";
    if (driver === "claude-code") return "Your Claude Code token was revoked or expired. Run `claude setup-token` in your terminal to mint a 1-year cloud token and save it with `gh secret set FACTORY_HARNESS_AUTH`, then retry.";
    if (driver === "antigravity") return "Antigravity is not authenticated on this runner. Log in locally on a self-hosted runner or configure GEMINI_API_KEY via `./.factory/bin/bsf connect`.";
    if (driver === "copilot") return "GitHub Copilot authentication failed. For org repos enable `copilot-requests: write`; for personal repos save a fine-grained PAT (Copilot Requests permission) in `FACTORY_HARNESS_AUTH`.";
    return "Harness authentication failed. Run `./.factory/bin/bsf connect` to verify your API key.";
  }
  const limit = opts.includeLimit !== false && looksLikeLimit(text) ? limitFromText(driver, text) : null;
  if (limit) {
    return `The ${driver} usage or rate limit was reached. Wait for your quota window to reset and re-run, or switch providers via \`./.factory/bin/bsf connect\`.`;
  }
  return null;
}
