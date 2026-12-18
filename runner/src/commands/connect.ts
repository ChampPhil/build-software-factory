import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import YAML from "yaml";
import { hasNoDollarCap, NO_DOLLAR_CAP_NOTICE, type FactoryConfig, type HarnessAuthMode, HarnessConfig, HarnessDriverId } from "@bsf/shared";
import { detectLocalHarnesses, primaryDetectedHarness } from "../harness/detect.js";
import { defaultProviderForDriver, findProviderPreset, PROVIDER_PRESETS } from "../harness/providers.js";
import { billingModeForHarness, getHarnessDriver, isHarnessBinaryInstalled, resolveHarness, runOneShotText } from "../harness/index.js";
import { loadFactoryConfig } from "../state/store.js";

export interface ConnectOptions {
  readonly repoDir: string;
  readonly repo?: string;
  readonly detectOnly?: boolean;
  readonly refresh?: boolean;
  readonly driver?: HarnessDriverId;
  readonly auth?: HarnessAuthMode;
  readonly provider?: string;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly skipSecretUpload?: boolean;
  readonly skipSmokeTest?: boolean;
  readonly allowPublicSubscription?: boolean;
}

function isRepoPublic(repo: string | undefined, cwd: string): boolean | null {
  try {
    const args = ["repo", "view", ...(repo ? [repo] : []), "--json", "isPrivate", "-q", ".isPrivate"];
    const out = execFileSync("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
    if (out === "true") return false;
    if (out === "false") return true;
  } catch { /* gh unavailable or not authed */ }
  return null;
}

function setGitHubSecret(name: string, value: string, repo: string | undefined, cwd: string): void {
  const args = ["secret", "set", name, ...(repo ? ["-R", repo] : [])];
  execFileSync("gh", args, { cwd, input: value, stdio: ["pipe", "inherit", "inherit"], timeout: 20_000 });
}

function setGitHubVar(name: string, value: string, repo: string | undefined, cwd: string): void {
  const args = ["variable", "set", name, "--body", value, ...(repo ? ["-R", repo] : [])];
  execFileSync("gh", args, { cwd, stdio: ["ignore", "inherit", "inherit"], timeout: 20_000 });
}

function writeHarnessToFactoryYaml(repoDir: string, harness: HarnessConfig, models?: FactoryConfig["models"]): void {
  const path = join(repoDir, ".factory", "definition", "factory.yaml");
  if (!existsSync(path)) return;
  const doc = YAML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  doc["harness"] = {
    driver: harness.driver,
    auth: harness.auth,
    ...(harness.provider ? { provider: harness.provider } : {}),
    ...(harness.base_url ? { base_url: harness.base_url } : {}),
    ...(harness.max_ai_credits ? { max_ai_credits: harness.max_ai_credits } : {}),
  };
  if (models) doc["models"] = models;
  writeFileSync(path, YAML.stringify(doc), "utf8");
}

function readLocalCodexAuthB64(home = homedir()): string | null {
  const codexHome = process.env["CODEX_HOME"] ?? join(home, ".codex");
  const authPath = join(codexHome, "auth.json");
  if (!existsSync(authPath)) return null;
  return Buffer.from(readFileSync(authPath, "utf8"), "utf8").toString("base64");
}

function resolveLocalClaudeSubscriptionAuth(): string | null {
  // Never copy ~/.claude/.credentials.json to GitHub Secrets: its single-use refresh token
  // is shared with the local Claude CLI and gets revoked as soon as the laptop refreshes.
  // Require a real, independent 1-year setup token from `claude setup-token`.
  const fromEnv = process.env["CLAUDE_CODE_OAUTH_TOKEN"]?.trim();
  if (fromEnv && fromEnv.startsWith("sk-ant-oat")) return fromEnv;
  return null;
}

function hasRemoteSecret(name: string, repo: string | undefined, cwd: string): boolean {
  try {
    const args = ["secret", "list", ...(repo ? ["--repo", repo] : [])];
    const out = execFileSync("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return new RegExp(`^${name}\\b`, "m").test(out);
  } catch {
    return false;
  }
}

function isRepoOwnedByOrg(repo: string | undefined, cwd: string): boolean | null {
  try {
    const args = repo ? ["api", `repos/${repo}`, "--jq", ".owner.type"] : ["repo", "view", "--json", "owner", "-q", ".owner.__typename"];
    const out = execFileSync("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (/organization/i.test(out)) return true;
    if (/user/i.test(out)) return false;
    return null;
  } catch {
    return null;
  }
}

export async function runHarnessSmokeTest(repoDir: string, overrideSecret?: string): Promise<{ readonly ok: boolean; readonly message: string }> {
  const cfg = loadFactoryConfig(repoDir);
  const resolved = resolveHarness(cfg, process.env, overrideSecret);
  try {
    const reply = await runOneShotText(resolved, {
      systemPrompt: "Reply with exactly: OK",
      userPrompt: "Ping",
      model: cfg.models.prose || cfg.models.chief_of_staff,
      maxTokens: 16,
      timeoutMs: 45_000,
      cwd: repoDir,
    });
    const trimmed = reply.trim();
    if (!trimmed || /issue with the selected model|model.*not found|invalid.*model/i.test(trimmed)) {
      return { ok: false, message: `Harness smoke test failed (${resolved.label}): ${trimmed.slice(0, 160) || "empty response"}` };
    }
    return { ok: true, message: `Harness smoke test passed (${resolved.label}): ${trimmed.slice(0, 60)}` };
  } catch (err) {
    return { ok: false, message: `Harness smoke test failed (${resolved.label}): ${(err as Error).message}` };
  }
}

export async function runConnectCommand(opts: ConnectOptions): Promise<void> {
  const detected = detectLocalHarnesses();
  if (opts.detectOnly) {
    stdout.write(`${JSON.stringify({ primary: detected[0] ?? null, detected, providers: PROVIDER_PRESETS.map((p) => ({ id: p.id, label: p.label, driver: p.defaultDriver, envVar: p.envVar })) }, null, 2)}\n`);
    return;
  }

  // Fast path: refresh an existing subscription token
  if (opts.refresh) {
    const cfg = loadFactoryConfig(opts.repoDir);
    const resolved = resolveHarness(cfg);
    if (resolved.driver === "codex" && resolved.auth === "subscription") {
      const b64 = readLocalCodexAuthB64();
      if (!b64) throw new Error("No ~/.codex/auth.json found. Run `codex login` locally first, then re-run `bsf connect --refresh`.");
      if (!opts.skipSecretUpload) setGitHubSecret("FACTORY_HARNESS_AUTH", b64, opts.repo, opts.repoDir);
      stdout.write("Refreshed Codex auth.json and uploaded FACTORY_HARNESS_AUTH.\n");
      return;
    }
    if (resolved.driver === "claude-code" && resolved.auth === "subscription") {
      const tok = resolveLocalClaudeSubscriptionAuth();
      if (!tok) {
        throw new Error(
          "Set CLAUDE_CODE_OAUTH_TOKEN to a 1-year token from `claude setup-token` (run in your terminal), " +
          "or upload it directly with `gh secret set FACTORY_HARNESS_AUTH`.",
        );
      }
      if (!opts.skipSecretUpload) setGitHubSecret("FACTORY_HARNESS_AUTH", tok, opts.repo, opts.repoDir);
      stdout.write("Uploaded 1-year Claude Code setup token to FACTORY_HARNESS_AUTH.\n");
      return;
    }
    stdout.write(`Current harness (${resolved.label}) does not use a refreshable OAuth token. Run \`bsf connect\` to reconfigure.\n`);
    return;
  }

  let driver: HarnessDriverId | undefined = opts.driver;
  let auth: HarnessAuthMode | undefined = opts.auth;
  let provider: string | undefined = opts.provider;
  let baseUrl: string | undefined = opts.baseUrl;
  let secretValue = opts.apiKey ?? "";

  const rl = stdin.isTTY && !driver ? createInterface({ input: stdin, output: stdout }) : null;
  try {
    const primary = primaryDetectedHarness();

    if (!driver && rl) {
      if (primary && primary.supportedNative) {
        const answer = (await rl.question(`I see you're running ${primary.label} (${primary.detail}). Use ${primary.label} to run your Cloud Factory? [Y/n] `)).trim().toLowerCase();
        if (answer === "" || answer === "y" || answer === "yes") {
          driver = primary.id as HarnessDriverId;
        }
      } else if (primary && !primary.supportedNative) {
        stdout.write(`Detected ${primary.label}. It doesn't support cloud subscription auth directly — pick an API-key provider below.\n`);
      }

      if (!driver) {
        stdout.write(`\nChoose a provider for your Cloud Factory (${PROVIDER_PRESETS.length} supported):\n`);
        PROVIDER_PRESETS.forEach((p, idx) => {
          stdout.write(`  ${String(idx + 1).padStart(2, " ")}. ${p.label}\n`);
        });
        const pickRaw = (await rl.question(`\nEnter number (1-${PROVIDER_PRESETS.length}) or provider id [1]: `)).trim();
        const pickNum = Number(pickRaw || "1");
        const preset = Number.isInteger(pickNum) && pickNum >= 1 && pickNum <= PROVIDER_PRESETS.length
          ? PROVIDER_PRESETS[pickNum - 1]!
          : (findProviderPreset(pickRaw) ?? PROVIDER_PRESETS[0]!);
        driver = preset.defaultDriver;
        provider = preset.id;
        auth = preset.defaultDriver === "copilot" ? "github_token" : "api_key";
        if (preset.requiresBaseUrl && !baseUrl) {
          baseUrl = (await rl.question(`Enter base URL for ${preset.label}: `)).trim();
        }
      }
    }

    if (!driver) {
      const preset = findProviderPreset(provider) ?? PROVIDER_PRESETS[0]!;
      driver = preset.defaultDriver;
      provider = preset.id;
      auth = auth ?? (driver === "copilot" ? "github_token" : "api_key");
    }

    provider = provider ?? defaultProviderForDriver(driver);
    const preset = findProviderPreset(provider);
    const repoIsPublic = isRepoPublic(opts.repo, opts.repoDir);

    if (!auth) {
      if (driver === "copilot") {
        auth = "github_token";
      } else if (driver === "antigravity") {
        if (rl) {
          const modeAns = (await rl.question("Run Antigravity on (1) your own machine/server (uses Google AI Pro subscription, $0 extra) or (2) GitHub Cloud (uses GEMINI_API_KEY, free tier ok)? [1/2] ")).trim();
          auth = modeAns === "2" ? "api_key" : "self_hosted";
        } else {
          auth = secretValue ? "api_key" : "self_hosted";
        }
      } else if (driver === "claude-code" || driver === "codex") {
        if (repoIsPublic && !opts.allowPublicSubscription) {
          stdout.write("Warning: this repository is public. Consumer subscriptions are single-user only; using an API key (or GitHub Copilot) is recommended for public repos.\n");
          auth = "api_key";
        } else {
          auth = "subscription";
        }
      } else {
        auth = "api_key";
      }
    }

    // Gather credential if needed
    if (auth === "subscription" && driver === "claude-code" && !secretValue) {
      secretValue = resolveLocalClaudeSubscriptionAuth() ?? "";
      if (!secretValue && rl) {
        secretValue = (await rl.question("Paste your Claude Code OAuth token (from `claude setup-token`): ")).trim();
      }
    } else if (auth === "subscription" && driver === "codex" && !secretValue) {
      secretValue = readLocalCodexAuthB64() ?? "";
      if (!secretValue) {
        throw new Error("Could not find ~/.codex/auth.json. Run `codex login` locally first, then re-run `./.factory/bin/bsf connect`.");
      }
    } else if (auth === "api_key" && !secretValue) {
      const envVar = preset?.envVar ?? "OPENAI_API_KEY";
      secretValue = process.env[envVar] ?? "";
      if (!secretValue && rl) {
        stdout.write(`Get a key at: ${preset?.docsUrl ?? "your provider dashboard"}\n`);
        secretValue = (await rl.question(preset?.secretIsFile
          ? `Path to your Google service account JSON file (${envVar}): `
          : `Paste your ${envVar}: `)).trim();
      }
      // Google Cloud signs in with a file. The file's text is what gets saved as the secret.
      if (preset?.secretIsFile && secretValue && !secretValue.startsWith("{")) {
        if (!existsSync(secretValue)) throw new Error(`The file ${secretValue} does not exist. Give the path to your Google service account JSON file.`);
        secretValue = readFileSync(secretValue, "utf8");
      }
    }

    // Hard gate: never silently succeed without a real credential when the chosen auth mode requires one,
    // UNLESS the user already uploaded FACTORY_HARNESS_AUTH directly via `gh secret set`.
    const remoteSecretAlreadySet = !opts.skipSecretUpload && hasRemoteSecret("FACTORY_HARNESS_AUTH", opts.repo, opts.repoDir);
    if ((auth === "subscription" || auth === "api_key") && !secretValue && !remoteSecretAlreadySet) {
      if (driver === "claude-code" && auth === "subscription") {
        throw new Error(
          "Claude Code cloud auth requires a 1-year token from `claude setup-token` (never the laptop's temporary ~/.claude/.credentials.json, which revokes when your laptop refreshes). " +
          "Run `claude setup-token` in your terminal, then either run `gh secret set FACTORY_HARNESS_AUTH` or pass it via CLAUDE_CODE_OAUTH_TOKEN / --api-key and re-run `./.factory/bin/bsf connect --driver claude-code --auth subscription`.",
        );
      }
      throw new Error(
        `Missing required credential for ${driver} (${auth}). No GitHub secret was uploaded and factory.yaml was not modified. ` +
        `Provide the credential and re-run \`./.factory/bin/bsf connect\`.`,
      );
    }

    const harnessConfig: HarnessConfig = {
      driver,
      auth,
      provider,
      ...(baseUrl ? { base_url: baseUrl } : {}),
      ...(driver === "copilot" ? { max_ai_credits: 50 } : {}),
    };

    writeHarnessToFactoryYaml(opts.repoDir, harnessConfig, preset?.defaultModels);

    if (driver === "copilot") {
      const isOrg = isRepoOwnedByOrg(opts.repo, opts.repoDir);
      const copilotPat = secretValue || process.env["COPILOT_GITHUB_TOKEN"]?.trim() || "";
      if (copilotPat && !opts.skipSecretUpload) {
        setGitHubSecret("FACTORY_HARNESS_AUTH", copilotPat, opts.repo, opts.repoDir);
        stdout.write("Configured GitHub Copilot CLI with fine-grained PAT (COPILOT_GITHUB_TOKEN via FACTORY_HARNESS_AUTH).\n");
      } else if (isOrg === false) {
        stdout.write("Configured GitHub Copilot CLI. Note: on personal (non-org) repositories, Copilot CLI requires a fine-grained PAT with the `Copilot Requests` permission saved in FACTORY_HARNESS_AUTH (pass via --api-key or COPILOT_GITHUB_TOKEN).\n");
      } else {
        stdout.write("Configured GitHub Copilot CLI (zero secrets needed on org repos with Copilot CLI org billing enabled — uses GITHUB_TOKEN with copilot-requests: write).\n");
      }
    } else if (auth === "self_hosted") {
      if (!opts.skipSecretUpload) {
        try { setGitHubVar("FACTORY_RUNS_ON", '["self-hosted","factory"]', opts.repo, opts.repoDir); } catch { /* manual setup */ }
      }
      stdout.write("Configured self-hosted runner mode (FACTORY_RUNS_ON=[\"self-hosted\",\"factory\"]) for local Antigravity subscription.\n");
    } else if (secretValue && !opts.skipSecretUpload) {
      setGitHubSecret("FACTORY_HARNESS_AUTH", secretValue, opts.repo, opts.repoDir);
      stdout.write(`Uploaded FACTORY_HARNESS_AUTH for ${driver} (${provider}, ${auth}).\n`);
      if (driver === "codex" && auth === "subscription") {
        stdout.write("Tip: For zero-collision Codex cloud runs, mint a dedicated login with `CODEX_HOME=/tmp/bsf-codex codex login --device-auth` so your laptop never collides with GitHub Actions; rotated refresh tokens are written back automatically when the Factory App has `secrets: write`.\n");
      }
    }

    if (hasNoDollarCap(billingModeForHarness(harnessConfig))) stdout.write(`${NO_DOLLAR_CAP_NOTICE}\n`);

    if (!opts.skipSmokeTest && (secretValue || auth === "github_token" || auth === "self_hosted")) {
      const drv = getHarnessDriver(driver);
      if (!isHarnessBinaryInstalled(drv.binaryName)) {
        stdout.write(`Note: \`${drv.binaryName}\` is not installed on this machine, so the local smoke test was skipped. The cloud-runner setup-proof job will install and smoke-test it on GitHub Actions.\n`);
      } else {
        const smoke = await runHarnessSmokeTest(opts.repoDir, secretValue || undefined);
        stdout.write(`${smoke.message}\n`);
        if (!smoke.ok) {
          throw new Error(
            `${smoke.message}\n` +
            `Fix the model name in .factory/definition/factory.yaml (if it is a model error) or check your credentials, then re-run \`./.factory/bin/bsf harness test\`.`,
          );
        }
      }
    }
  } finally {
    rl?.close();
  }
}
