import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DetectedHarness } from "./types.js";

function hasBinary(bin: string): boolean {
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    execFileSync(cmd, [bin], { stdio: "ignore", timeout: 3_000 });
    return true;
  } catch {
    return false;
  }
}

export interface DetectEnv {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly checkBin?: (bin: string) => boolean;
}

/**
 * Detect which coding harness the user is currently running (from active env vars)
 * and which supported harnesses are installed / logged in locally.
 */
export function detectLocalHarnesses(opts: DetectEnv = {}): readonly DetectedHarness[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const binOk = opts.checkBin ?? hasBinary;

  const results: DetectedHarness[] = [];

  // 1. Claude Code
  const claudeActive = Boolean(env["CLAUDECODE"] || env["CLAUDE_CODE"] || env["CLAUDE_CODE_ENTRYPOINT"] || env["CLAUDE_CODE_SESSION"]);
  const claudeCli = binOk("claude");
  const claudeAuth = Boolean(
    env["CLAUDE_CODE_OAUTH_TOKEN"]
    || env["ANTHROPIC_API_KEY"]
    || existsSync(join(home, ".claude", ".credentials.json"))
    || existsSync(join(home, ".claude.json")),
  );
  if (claudeActive || claudeCli || claudeAuth) {
    results.push({
      id: "claude-code",
      label: "Claude Code",
      supportedNative: true,
      activeInEnv: claudeActive,
      cliInstalled: claudeCli,
      localAuthFound: claudeAuth,
      detail: claudeActive ? "Active harness in current session" : claudeAuth ? "Installed with local credentials" : "CLI installed",
    });
  }

  // 2. OpenAI Codex
  const codexActive = Boolean(env["CODEX_SANDBOX"] || env["CODEX_THREAD_ID"] || env["CODEX_CLI"] || env["CODEX_HOME"]);
  const codexCli = binOk("codex");
  const codexHome = env["CODEX_HOME"] ?? join(home, ".codex");
  const codexAuth = existsSync(join(codexHome, "auth.json")) || Boolean(env["OPENAI_API_KEY"]);
  if (codexActive || codexCli || codexAuth) {
    results.push({
      id: "codex",
      label: "OpenAI Codex",
      supportedNative: true,
      activeInEnv: codexActive,
      cliInstalled: codexCli,
      localAuthFound: codexAuth,
      detail: codexActive ? "Active harness in current session" : existsSync(join(codexHome, "auth.json")) ? "ChatGPT auth.json found" : "CLI installed",
    });
  }

  // 3. Google Antigravity (agy)
  const agyActive = Boolean(
    env["ANTIGRAVITY_AGENT"]
    || env["ANTIGRAVITY_CLI"]
    || env["AGY_SESSION_ID"]
    || env["AGY_WORKSPACE"]
    || (env["TERM_PROGRAM"] && /antigravity/i.test(env["TERM_PROGRAM"])),
  );
  const agyCli = binOk("agy");
  const agyAuth = existsSync(join(home, ".gemini", "antigravity")) || existsSync(join(home, ".gemini", "antigravity-cli", "settings.json"));
  if (agyActive || agyCli || agyAuth) {
    results.push({
      id: "antigravity",
      label: "Google Antigravity (agy)",
      supportedNative: true,
      activeInEnv: agyActive,
      cliInstalled: agyCli,
      localAuthFound: agyAuth,
      detail: agyActive ? "Active harness in current session" : agyAuth ? "Local Antigravity profile found" : "CLI installed",
    });
  }

  // 4. GitHub Copilot CLI
  const copilotActive = Boolean(env["GITHUB_COPILOT"] || env["COPILOT_CLI"] || env["GH_COPILOT"]);
  const copilotCli = binOk("copilot") || binOk("gh");
  const copilotAuth = existsSync(join(home, ".config", "github-copilot")) || existsSync(join(home, ".config", "gh", "hosts.yml"));
  if (copilotActive || binOk("copilot") || (copilotCli && existsSync(join(home, ".config", "github-copilot")))) {
    results.push({
      id: "copilot",
      label: "GitHub Copilot",
      supportedNative: true,
      activeInEnv: copilotActive,
      cliInstalled: copilotCli,
      localAuthFound: copilotAuth,
      detail: copilotActive ? "Active harness in current session" : "Zero-secret GitHub Actions auth available",
    });
  }

  // 5. Unsupported / IDE-only harnesses (detected so we can cleanly route to the 16 supported API providers)
  const unsupportedChecks: ReadonlyArray<{ id: DetectedHarness["id"]; label: string; active: boolean }> = [
    { id: "cursor", label: "Cursor", active: Boolean(env["CURSOR_TRACE_ID"] || env["CURSOR_AGENT"] || (env["TERM_PROGRAM"] && /cursor/i.test(env["TERM_PROGRAM"]))) },
    { id: "windsurf", label: "Windsurf", active: Boolean(env["WINDSURF_SESSION"] || (env["TERM_PROGRAM"] && /windsurf/i.test(env["TERM_PROGRAM"]))) },
    { id: "cline", label: "Cline", active: Boolean(env["CLINE_ACTIVE"]) },
    { id: "zed", label: "Zed", active: Boolean(env["ZED_TERM"]) },
    { id: "aider", label: "Aider", active: Boolean(env["AIDER_MODEL"]) },
  ];
  for (const u of unsupportedChecks) {
    if (u.active) {
      results.push({
        id: u.id,
        label: u.label,
        supportedNative: false,
        activeInEnv: true,
        cliInstalled: false,
        localAuthFound: false,
        detail: "IDE/local harness without cloud subscription auth — use an API key from the 16 supported providers",
      });
    }
  }

  // Sort active-in-env first, then native supported with local auth, then others
  return results.sort((a, b) => {
    if (a.activeInEnv !== b.activeInEnv) return a.activeInEnv ? -1 : 1;
    if (a.supportedNative !== b.supportedNative) return a.supportedNative ? -1 : 1;
    if (a.localAuthFound !== b.localAuthFound) return a.localAuthFound ? -1 : 1;
    return 0;
  });
}

export function primaryDetectedHarness(opts: DetectEnv = {}): DetectedHarness | null {
  const all = detectLocalHarnesses(opts);
  return all[0] ?? null;
}
