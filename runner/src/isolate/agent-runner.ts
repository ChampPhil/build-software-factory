import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { BuilderResult, VerifierResult } from "@bsf/shared";
import type { ClaudeStreamFacts } from "../harness/limits.js";

const BLOCKED_ENV_PREFIXES = [
  "GITHUB_", "ACTIONS_", "RUNNER_", "FACTORY_", "AWS_", "AZURE_",
  "GOOGLE_", "STRIPE_", "OPENAI_", "ANTHROPIC_", "NPM_TOKEN", "GH_TOKEN",
];

const BLOCKED_ENV_EXACT = new Set([
  "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES",
  "NODE_OPTIONS", "PYTHONPATH", "RUBYOPT", "PERL5OPT",
  "BASH_ENV", "ENV", "PROMPT_COMMAND",
]);

export function buildAgentEnv(opts: {
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly proxyUrl: string;
  readonly proxyToken: string;
  readonly outDir: string;
  readonly extraEnv?: Readonly<Record<string, string>>;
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
  out["HOME"] = opts.homeDir;
  out["USERPROFILE"] = opts.homeDir;
  out["XDG_CONFIG_HOME"] = join(opts.homeDir, ".config");
  out["XDG_CACHE_HOME"] = join(opts.homeDir, ".cache");
  out["ANTHROPIC_BASE_URL"] = opts.proxyUrl;
  out["ANTHROPIC_API_KEY"] = opts.proxyToken;
  out["CLAUDE_CODE_DISABLE_1M_CONTEXT"] = "1";
  out["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] = "32000";
  out["BSF_OUT_DIR"] = opts.outDir;
  if (opts.extraEnv) {
    for (const [k, v] of Object.entries(opts.extraEnv)) out[k] = v;
  }
  return out;
}

export function assertCleanAgentEnv(env: Readonly<Record<string, string>>, forbiddenValues: readonly string[] = []): void {
  for (const [k, v] of Object.entries(env)) {
    const upper = k.toUpperCase();
    if (upper === "ANTHROPIC_API_KEY" && v.startsWith("bsf-tok-")) continue;
    if (upper === "ANTHROPIC_BASE_URL" && /^http:\/\/(127\.0\.0\.1|172\.|host\.docker\.internal)/.test(v)) continue;
    if (BLOCKED_ENV_EXACT.has(upper)) throw new Error(`Forbidden env var leaked to agent: ${k}`);
    if (BLOCKED_ENV_PREFIXES.some((p) => upper.startsWith(p))) throw new Error(`Forbidden host env var leaked to agent: ${k}`);
    for (const secret of forbiddenValues) {
      if (secret.length >= 6 && v.includes(secret)) {
        throw new Error(`Forbidden secret value leaked into agent env var ${k}`);
      }
    }
  }
}

export function ensureCanonicalWorkspaceLink(targetDir: string, canonicalLinkPath: string): string {
  const absTarget = resolve(targetDir);
  const absLink = resolve(canonicalLinkPath);
  if (absTarget === absLink) return absLink;
  mkdirSync(resolve(absLink, ".."), { recursive: true });
  if (existsSync(absLink)) rmSync(absLink, { recursive: true, force: true });
  symlinkSync(absTarget, absLink, process.platform === "win32" ? "junction" : "dir");
  return absLink;
}

export interface AgentRunOptions {
  readonly role: "builder" | "verifier" | "chief_of_staff";
  readonly model: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly workspaceDir: string;
  readonly homeDir: string;
  readonly outDir: string;
  readonly proxyUrl: string;
  readonly proxyToken: string;
  readonly resumeSessionId?: string | null;
  readonly readOnly?: boolean;
  readonly timeoutMs?: number;
  readonly claudeBin?: string;
  /** Ask the tool to print summaries of its thinking. Left off for a run that keeps thinking private. */
  readonly showThinking?: boolean;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly forbiddenSecrets?: readonly string[];
  readonly useDockerImage?: string;
  readonly signal?: AbortSignal;
}

export interface AgentRunOutput {
  readonly exitCode: number;
  readonly sessionId: string | null;
  readonly finalText: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** What the tool's own event stream said about a usage limit; filled only when it said something. */
  readonly limitFacts?: ClaudeStreamFacts;
}

/** Reads the two stream-json events that carry a usage limit: `rate_limit_event` and an error `result`. */
function noteLimitEvent(ev: Record<string, unknown>, into: { rejected: ClaudeStreamFacts["rejected"]; resultError: ClaudeStreamFacts["resultError"] }): void {
  if (ev["type"] === "rate_limit_event") {
    const info = ev["rate_limit_info"] as Record<string, unknown> | undefined;
    if (info && info["status"] === "rejected") {
      into.rejected = {
        resetsAt: typeof info["resetsAt"] === "number" || typeof info["resetsAt"] === "string" ? (info["resetsAt"]) : null,
        rateLimitType: typeof info["rateLimitType"] === "string" ? info["rateLimitType"] : null,
      };
    }
  }
  if (ev["type"] === "result" && ev["is_error"] === true) {
    const status = ev["api_error_status"];
    into.resultError = {
      status: typeof status === "number" || typeof status === "string" ? status : null,
      text: typeof ev["result"] === "string" ? ev["result"] : "",
    };
  }
}

export async function runAgentSession(opts: AgentRunOptions): Promise<AgentRunOutput> {
  mkdirSync(opts.homeDir, { recursive: true });
  mkdirSync(opts.outDir, { recursive: true });
  mkdirSync(join(opts.outDir, "media"), { recursive: true });

  const env = buildAgentEnv({
    homeDir: opts.homeDir,
    proxyUrl: opts.proxyUrl,
    proxyToken: opts.proxyToken,
    outDir: opts.outDir,
    ...(opts.extraEnv ? { extraEnv: opts.extraEnv } : {}),
  });
  assertCleanAgentEnv(env, opts.forbiddenSecrets);

  const claudeArgs = [
    "-p",
    "--model", opts.model,
    "--output-format", "stream-json",
    "--verbose",
    "--settings", "{}",
    "--dangerously-skip-permissions",
  ];
  // A headless tool leaves the text of its thinking out unless it is told to print summaries (its own option;
  // the proxy cannot change what the tool asks for on its own).
  if (opts.showThinking) claudeArgs.push("--thinking-display", "summarized");
  if (opts.systemPrompt) {
    if (Buffer.byteLength(opts.systemPrompt, "utf8") > 32_768) {
      const sysPath = join(opts.outDir, "system-prompt.md");
      writeFileSync(sysPath, opts.systemPrompt, "utf8");
      const effectiveSysPath = opts.useDockerImage && process.platform === "linux" ? "/out/system-prompt.md" : sysPath;
      claudeArgs.push("--append-system-prompt-file", effectiveSysPath);
    } else {
      claudeArgs.push("--append-system-prompt", opts.systemPrompt);
    }
  }
  if (opts.resumeSessionId) claudeArgs.push("--resume", opts.resumeSessionId);

  let bin = opts.claudeBin ?? "claude";
  let args = claudeArgs;
  const cwd = opts.workspaceDir;

  if (!opts.useDockerImage && /\.(m?js)$/i.test(bin) && existsSync(bin)) {
    args = [bin, ...claudeArgs];
    bin = process.execPath;
  }

  if (opts.useDockerImage && process.platform === "linux") {
    bin = "docker";
    const mountMode = opts.readOnly ? "ro" : "rw";
    const dockerEnvArgs: string[] = [];
    for (const [k, v] of Object.entries(env)) {
      if (k === "HOME" || k === "USERPROFILE") continue;
      dockerEnvArgs.push("-e", `${k}=${v}`);
    }
    args = [
      "run", "-i", "--rm", "--add-host=host.docker.internal:host-gateway",
      "-e", "HOME=/home/bsf",
      "-v", `${resolve(opts.workspaceDir)}:/workspace:${mountMode}`,
      "-v", `${resolve(opts.homeDir)}:/home/bsf:rw`,
      "-v", `${resolve(opts.outDir)}:/out:rw`,
      "-w", "/workspace",
      ...dockerEnvArgs,
      opts.useDockerImage,
      opts.claudeBin ?? "claude",
      ...claudeArgs,
    ];
  }

  return await new Promise<AgentRunOutput>((resolveRun) => {
    const child = spawn(bin, args, {
      cwd,
      env: bin === "docker" ? process.env : env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdoutBuf = "";
    let stderr = "";
    let sessionId: string | null = opts.resumeSessionId ?? null;
    let finalText = "";
    let timedOut = false;
    let finished = false;
    const limitNotes: { rejected: ClaudeStreamFacts["rejected"]; resultError: ClaudeStreamFacts["resultError"] } = { rejected: null, resultError: null };
    const limitFacts = (): { readonly limitFacts?: ClaudeStreamFacts } =>
      limitNotes.rejected || limitNotes.resultError ? { limitFacts: { rejected: limitNotes.rejected ?? null, resultError: limitNotes.resultError ?? null } } : {};

    const killChild = (): void => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, "SIGTERM");
          setTimeout(() => {
            try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* exited */ }
          }, 3_000).unref();
        } else {
          child.kill("SIGTERM");
          setTimeout(() => {
            try { child.kill("SIGKILL"); } catch { /* exited */ }
          }, 3_000).unref();
        }
      } catch {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }
    };

    const resolveOnce = (result: AgentRunOutput): void => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", killChild);
      resolveRun(result);
    };

    if (opts.signal?.aborted) {
      killChild();
    } else {
      opts.signal?.addEventListener("abort", killChild, { once: true });
    }

    child.stdin.on("error", () => {});
    child.stdin.write(opts.prompt, "utf8");
    child.stdin.end();

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killChild();
        }, opts.timeoutMs)
      : undefined;

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line) as { type?: string; session_id?: string; result?: string; message?: { content?: Array<{ type?: string; text?: string }> } };
          if (typeof ev.session_id === "string" && ev.session_id.length > 0) sessionId = ev.session_id;
          noteLimitEvent(ev, limitNotes);
          if (ev.type === "result" && typeof ev.result === "string") finalText = ev.result;
          if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
            const text = ev.message.content.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
            if (text) finalText = text;
          }
        } catch {
          finalText += (finalText ? "\n" : "") + line;
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => {
      if (stdoutBuf.trim()) {
        try {
          const ev = JSON.parse(stdoutBuf) as { session_id?: string; result?: string };
          noteLimitEvent(ev, limitNotes);
          if (typeof ev.session_id === "string") sessionId = ev.session_id;
          if (typeof ev.result === "string") finalText = ev.result;
        } catch {
          finalText += (finalText ? "\n" : "") + stdoutBuf.trim();
        }
      }
      resolveOnce({ exitCode: code ?? (timedOut ? 124 : 1), sessionId, finalText, stderr, timedOut, ...limitFacts() });
    });
    child.on("error", (err) => {
      resolveOnce({ exitCode: 1, sessionId, finalText, stderr: `${stderr}\n${err.message}`, timedOut, ...limitFacts() });
    });
  });
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const fenced = /```json\s*([\s\S]*?)```/i.exec(text);
  const candidates = [fenced?.[1], text.trim()].filter((s): s is string => typeof s === "string" && s.length > 0);
  for (const raw of candidates) {
    try {
      const v = JSON.parse(raw) as unknown;
      if (v !== null && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch {
      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      if (start !== -1 && end > start) {
        try {
          const v = JSON.parse(raw.slice(start, end + 1)) as unknown;
          if (v !== null && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
        } catch {
          // next
        }
      }
    }
  }
  return null;
}

export function readBuilderResult(outDir: string, fallbackText: string): BuilderResult {
  const file = join(outDir, "result.json");
  let obj: Record<string, unknown> | null = null;
  if (existsSync(file)) {
    try {
      obj = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      obj = null;
    }
  }
  obj ??= extractJsonObject(fallbackText);
  if (obj !== null) {
    return {
      complete: obj["complete"] === true,
      report: typeof obj["report"] === "string" && obj["report"].trim() !== "" ? obj["report"] : fallbackText.trim(),
      ...(typeof obj["owner_setup_needed"] === "string" && obj["owner_setup_needed"].trim() !== ""
        ? { owner_setup_needed: obj["owner_setup_needed"].trim() }
        : {}),
    };
  }
  return { complete: fallbackText.trim().length > 0, report: fallbackText.trim() || "Builder exited without a report." };
}

export function readVerifierResult(outDir: string, fallbackText: string): VerifierResult {
  const file = join(outDir, "result.json");
  let obj: Record<string, unknown> | null = null;
  if (existsSync(file)) {
    try {
      obj = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      obj = null;
    }
  }
  obj ??= extractJsonObject(fallbackText);
  if (obj !== null) {
    const rawVerdict = obj["verdict"];
    const verdict: VerifierResult["verdict"] =
      rawVerdict === "pass" || rawVerdict === "fail" || rawVerdict === "blocked" ? rawVerdict : "fail";
    const winner = obj["winner"] === "A" || obj["winner"] === "B" ? obj["winner"] : null;
    return {
      verdict,
      breakdown: typeof obj["breakdown"] === "string" && obj["breakdown"].trim() !== "" ? obj["breakdown"] : fallbackText.trim(),
      ...(winner !== null ? { winner } : {}),
      ...(typeof obj["owner_setup_needed"] === "string" && obj["owner_setup_needed"].trim() !== ""
        ? { owner_setup_needed: obj["owner_setup_needed"].trim() }
        : {}),
    };
  }
  return { verdict: "fail", breakdown: fallbackText.trim() || "Verifier exited without a structured verdict." };
}

function deriveSessionKey(keyMaterial: string): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(keyMaterial, "utf8"), Buffer.from("bsf-session-salt-v1"), Buffer.from("bsf-session-aes256gcm"), 32));
}

export function sealSessionBlob(rawJsonl: Buffer, encryptWithSecret?: string): Buffer {
  const gz = gzipSync(rawJsonl, { level: 9 });
  if (!encryptWithSecret) return gz;
  const key = deriveSessionKey(encryptWithSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from("BSFENC1\0", "ascii"), iv, tag, encrypted]);
}

export function unsealSessionBlob(blob: Buffer, decryptWithSecret?: string): Buffer {
  const magic = blob.subarray(0, 8).toString("ascii");
  if (magic === "BSFENC1\0") {
    if (!decryptWithSecret) throw new Error("Session archive is encrypted and requires FACTORY_APP_PRIVATE_KEY to restore.");
    const key = deriveSessionKey(decryptWithSecret);
    const iv = blob.subarray(8, 20);
    const tag = blob.subarray(20, 36);
    const ciphertext = blob.subarray(36);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return gunzipSync(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
  }
  return gunzipSync(blob);
}

export function writeTaskFile(dir: string, filename: string, content: string): string {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, filename);
  writeFileSync(target, content, "utf8");
  return target;
}
