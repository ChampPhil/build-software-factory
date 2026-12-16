#!/usr/bin/env node
/**
 * Publishable npx CLI for Build Software Factory.
 *
 * Usage:
 *   npx build-software-factory init [--into PATH] [--force] [--dry-run] [--no-branch]
 *   npx build-software-factory upgrade [--into PATH] [--force] [--dry-run] [--no-branch]
 *   npx build-software-factory connect [--detect] [--refresh] [--driver ID] [--provider ID]
 *   npx build-software-factory setup-app --repo OWNER/NAME [--org ORG] [--port 8787]
 *   npx build-software-factory uninstall [--into PATH]
 *   npx build-software-factory doctor | check-local | harness | sandbox | guardrails | ...
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(HERE, "..");
const INSTALL_SCRIPT = join(PKG_ROOT, "scripts", "install-factory.mjs");
const CREATE_APP_SCRIPT = join(PKG_ROOT, "scripts", "create-app.mjs");
const ENV_SCREEN_SCRIPT = join(PKG_ROOT, "scripts", "env-screen.mjs");
const ENV_BLOB_SCRIPT = join(PKG_ROOT, "scripts", "env-blob.mjs");
const INIT_DATA_REFS_SCRIPT = join(PKG_ROOT, "scripts", "init-data-refs.mjs");
const VERIFY_UPGRADE_SCRIPT = join(PKG_ROOT, "scripts", "verify-upgrade.mjs");
const RUNNER_ENTRY = join(PKG_ROOT, "runner", "bsf.mjs");

function printHelp() {
  const pkg = JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8"));
  process.stdout.write(
    [
      `build-software-factory v${pkg.version} — Universal Autonomous Software Factory`,
      "",
      "Usage:",
      "  npx build-software-factory <command> [options]",
      "",
      "Setup & Lifecycle Commands:",
      "  init [--into DIR] [--force] [--dry-run] [--no-branch]   Install the factory into a git repository (default: .)",
      "  upgrade [--into DIR] [--force] [--dry-run]              Upgrade an existing factory installation in place",
      "  connect [--detect] [--refresh] [--driver ID]            Connect Claude Code, Codex, Copilot, Antigravity, or 16+ API providers",
      "  setup-app --repo OWNER/NAME [--org ORG] [--port 8787]   1-click GitHub App creation & credential upload",
      "  init-data-refs [--repo OWNER/NAME] [--dry-run]          Initialize refs/factory/data (state/1) and refs/factory/media",
      "  env-screen [--list-only|--upload] [--exclude K1,K2]     Screen local .env files safely (never prints values) & upload test secrets",
      "  env-blob [--exclude K1,K2] <env-file>...                Strip comments/blanks/excluded keys for FACTORY_SANDBOX_ENV",
      "  verify-upgrade --release DIR --into DIR --base SHA      Verify an upgrade PR matches the release MANIFEST",
      "  uninstall [--into DIR]                                  Remove .factory/, factory-* workflows, and local git hooks",
      "",
      "Factory Runner Commands (forwarded to bsf):",
      "  doctor                                                  Validate factory.yaml, sandbox/2, and guardrails/2",
      "  check-local [--prose]                                   Run sandbox checks and guardrails locally",
      "  harness ensure|test                                     Install or smoke-test the configured coding harness",
      "  sandbox checks|setup|prove                              Run universal sandbox/2 checks, setup, or full-stack proof locally",
      "  guardrails sync|run-static|run-formal|run-prose         Sync GUARDRAILS.md or run guardrails",
      "  local-hook --install|--uninstall|--sync|--sent          Manage the universal memex git hook (21+ harnesses)",
      "",
      "Docs & Dashboard: https://buildsoftwarefactory.com",
      "",
    ].join("\n"),
  );
}

function runNodeScript(scriptPath, args) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], { stdio: "inherit" });
  process.exit(res.status ?? 1);
}

function runUninstall(rest) {
  const intoIdx = rest.indexOf("--into");
  const targetDir = resolve(intoIdx >= 0 && rest[intoIdx + 1] ? rest[intoIdx + 1] : ".");
  const removed = [];

  for (const rel of [".factory", ".github/bsf", ".github/aw"]) {
    const full = join(targetDir, rel);
    if (existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
      removed.push(rel);
    }
  }

  const wfDir = join(targetDir, ".github", "workflows");
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir)) {
      if (f.startsWith("factory-")) {
        rmSync(join(wfDir, f), { force: true });
        removed.push(`.github/workflows/${f}`);
      }
    }
  }

  for (const rel of [".gitattributes", "AGENTS.md", "CLAUDE.md", "GEMINI.md", ".cursorrules", ".windsurfrules", ".github/copilot-instructions.md", "CONVENTIONS.md"]) {
    const full = join(targetDir, rel);
    if (!existsSync(full)) continue;
    const raw = readFileSync(full, "utf8");
    const next = raw
      .replace(/\r?\n?<!-- software factory: begin -->[\s\S]*?<!-- software factory: end -->\r?\n?/g, "\n")
      .replace(/\r?\n?# >>> software factory: line endings[\s\S]*?# <<< software factory: line endings\r?\n?/g, "\n");
    if (next !== raw) {
      writeFileSync(full, next, "utf8");
      removed.push(`${rel} (cleaned factory markers)`);
    }
  }

  for (const hook of ["post-commit", "pre-push"]) {
    const hf = join(targetDir, ".git", "hooks", hook);
    if (!existsSync(hf)) continue;
    const raw = readFileSync(hf, "utf8");
    const next = raw.replace(/\r?\n?# software factory: local-hook start[\s\S]*?# software factory: local-hook end\r?\n?/g, "\n");
    if (next !== raw) {
      writeFileSync(hf, next, "utf8");
      removed.push(`.git/hooks/${hook} (removed local-hook)`);
    }
  }

  // Clean up legacy Claude Code UserPromptSubmit factory hook if present.
  const claudeLocal = join(targetDir, ".claude", "settings.local.json");
  if (existsSync(claudeLocal)) {
    try {
      const raw = readFileSync(claudeLocal, "utf8");
      if (raw.includes(".factory/bin/bsf")) {
        const parsed = JSON.parse(raw);
        if (parsed?.hooks?.UserPromptSubmit && Array.isArray(parsed.hooks.UserPromptSubmit)) {
          parsed.hooks.UserPromptSubmit = parsed.hooks.UserPromptSubmit.filter(
            (entry) => !JSON.stringify(entry).includes(".factory/bin/bsf"),
          );
          if (parsed.hooks.UserPromptSubmit.length === 0) delete parsed.hooks.UserPromptSubmit;
          if (Object.keys(parsed.hooks).length === 0) delete parsed.hooks;
          if (Object.keys(parsed).length === 0) {
            rmSync(claudeLocal, { force: true });
            removed.push(".claude/settings.local.json (removed legacy factory hook)");
          } else {
            writeFileSync(claudeLocal, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
            removed.push(".claude/settings.local.json (cleaned legacy factory hook)");
          }
        }
      }
    } catch {
      // ignore non-JSON settings file
    }
  }

  if (removed.length === 0) {
    process.stdout.write(`No factory files found in ${targetDir}.\n`);
  } else {
    process.stdout.write(`Removed Software Factory from ${targetDir}:\n${removed.map((r) => `  - ${r}`).join("\n")}\n`);
  }
}

const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);

if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
  printHelp();
  process.exit(0);
}

if (cmd === "--version" || cmd === "-v") {
  const pkg = JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8"));
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

function runPreflight() {
  const major = Number(process.versions.node.split(".")[0] ?? 0);
  if (major < 22) {
    process.stderr.write(`Warning: Node ${process.versions.node} detected; Node 22+ is recommended for the Software Factory.\n`);
  }
  const gh = spawnSync("gh", ["auth", "status"], { stdio: "ignore", timeout: 5_000 });
  if (gh.error) {
    process.stderr.write("Note: GitHub CLI (`gh`) was not found. Install it (https://cli.github.com) and run `gh auth login` before connecting secrets or opening PRs.\n");
  } else if (gh.status !== 0) {
    process.stderr.write("Note: GitHub CLI (`gh`) is not signed in. Run `gh auth login` before running `bsf connect` or `setup-app`.\n");
  }
}

if (cmd === "init" || cmd === "install" || cmd === "upgrade") {
  runPreflight();
  const hasInto = rest.includes("--into");
  const args = hasInto ? rest : ["--into", ".", ...rest];
  runNodeScript(INSTALL_SCRIPT, args);
}

if (cmd === "setup-app" || cmd === "create-app") {
  runNodeScript(CREATE_APP_SCRIPT, rest);
}

if (cmd === "env-screen") {
  runNodeScript(ENV_SCREEN_SCRIPT, rest);
}

if (cmd === "env-blob") {
  runNodeScript(ENV_BLOB_SCRIPT, rest);
}

if (cmd === "init-data-refs") {
  runNodeScript(INIT_DATA_REFS_SCRIPT, rest);
}

if (cmd === "verify-upgrade") {
  runNodeScript(VERIFY_UPGRADE_SCRIPT, rest);
}

if (cmd === "uninstall") {
  runUninstall(rest);
  process.exit(0);
}

// Forward all other commands (connect, doctor, check-local, harness, sandbox, guardrails, local-hook, preview-pr, etc.) to bundled bsf runner.
runNodeScript(RUNNER_ENTRY, argv);
