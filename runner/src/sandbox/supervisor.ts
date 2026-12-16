import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SandboxCheck, SandboxDaemon, SandboxEditRecord, SandboxRecipe, SandboxService } from "@bsf/shared";
import { assertValid } from "../lib/schema.js";
import { redactValues } from "../lib/redact.js";
import { BootError } from "./boot.js";

/** Runs docker, and on failure says what docker said rather than only which command failed. */
function docker(args: readonly string[], env: NodeJS.ProcessEnv, secrets: readonly string[]): void {
  try {
    execFileSync("docker", [...args], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", env });
  } catch (err) {
    const raw = (err as { stderr?: unknown }).stderr;
    const stderr = typeof raw === "string" ? raw.trim() : "";
    throw new Error(redactValues(stderr || (err instanceof Error ? err.message : String(err)), secrets).slice(-500));
  }
}

/**
 * Downloads a service image. A machine can come with a registry login that has stopped working,
 * which makes even a public image fail, so a failed download is tried once more with no login.
 */
export function pullImage(image: string, secrets: readonly string[] = []): void {
  try {
    docker(["image", "inspect", image], process.env, secrets);
    return;
  } catch { /* not downloaded yet */ }
  try {
    docker(["pull", "-q", image], process.env, secrets);
  } catch {
    const noLogin = mkdtempSync(join(tmpdir(), "bsf-docker-"));
    try {
      docker(["pull", "-q", image], { ...process.env, DOCKER_CONFIG: noLogin }, secrets);
    } catch (err) {
      throw new Error(`Could not download the "${image}" image. Docker said: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      rmSync(noLogin, { recursive: true, force: true });
    }
  }
}

const LIVE_KEY_PATTERNS: readonly RegExp[] = [
  /\bsk_live_[A-Za-z0-9]{16,}/,
  /\brk_live_[A-Za-z0-9]{16,}/,
  /\bpk_live_[A-Za-z0-9]{16,}/,
  /\bwhsec_[A-Za-z0-9]{24,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
];

export function detectLiveKey(name: string, value: string): string | null {
  for (const pat of LIVE_KEY_PATTERNS) {
    if (pat.test(value)) {
      return `Refusing live production credential in sandbox env ${name}. Provide a test/sandbox key instead.`;
    }
  }
  return null;
}

export function loadSandboxRecipe(repoDir: string): SandboxRecipe {
  const file = join(repoDir, ".factory", "sandbox", "sandbox.json");
  if (!existsSync(file)) throw new Error(`Missing ${file}.`);
  return assertValid<SandboxRecipe>("sandbox", JSON.parse(readFileSync(file, "utf8")));
}

export function resolveSandboxEnv(
  recipe: SandboxRecipe,
  sandboxSecrets: Readonly<Record<string, string>>,
): { readonly env: Record<string, string>; readonly secretValues: readonly string[]; readonly missingSecrets: readonly string[] } {
  const env: Record<string, string> = {};
  const secretValues: string[] = [];
  const missingSecrets: string[] = [];
  for (const entry of recipe.env) {
    if (entry.secret) {
      const val = sandboxSecrets[entry.secret];
      if (val === undefined || val === "") {
        missingSecrets.push(entry.secret);
        continue;
      }
      const liveErr = detectLiveKey(entry.name, val);
      if (liveErr) throw new Error(liveErr);
      env[entry.name] = val;
      secretValues.push(val);
    } else if (entry.value !== undefined) {
      const liveErr = detectLiveKey(entry.name, entry.value);
      if (liveErr) throw new Error(liveErr);
      env[entry.name] = entry.value;
    }
  }
  return { env, secretValues, missingSecrets };
}

export function parseSandboxSecretsEnv(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim() === "") return {};
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
      return out;
    } catch {
      throw new Error("The sandbox secrets look like JSON but cannot be read. Save them again as valid JSON, or as NAME=value lines.");
    }
  }
  const out: Record<string, string> = {};
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) continue;
    const eq = clean.indexOf("=");
    if (eq <= 0) continue;
    out[clean.slice(0, eq).trim()] = clean.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

export interface ShellResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

export async function runShellCommand(
  command: string,
  opts: {
    readonly cwd: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly secrets?: readonly string[];
    readonly timeoutMs?: number;
  },
): Promise<ShellResult> {
  const started = Date.now();
  const secrets = opts.secrets ?? [];
  return await new Promise<ShellResult>((resolveCmd) => {
    const child = spawn(command, {
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env ?? {}) },
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let finished = false;
    const finish = (code: number, extraErr = ""): void => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      const errText = extraErr ? `${stderr}\n${extraErr}` : stderr;
      resolveCmd({ code, stdout: redactValues(stdout, secrets), stderr: redactValues(errText, secrets), durationMs: Date.now() - started });
    };
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          try {
            if (process.platform === "win32" && child.pid) {
              execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
            } else if (child.pid) {
              process.kill(-child.pid, "SIGTERM");
              setTimeout(() => {
                try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* exited */ }
              }, 3_000).unref();
            } else {
              child.kill("SIGTERM");
            }
          } catch {
            try { child.kill("SIGKILL"); } catch { /* ignore */ }
          }
        }, opts.timeoutMs)
      : undefined;
    child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
    child.on("close", (code) => finish(code ?? 1));
    child.on("error", (err) => finish(1, err.message));
  });
}

/** A ready check that never passed: the program stopped early, or it was still not answering at the deadline. */
class ReadyFailure extends Error {
  constructor(readonly how: "exited" | "timeout", message: string) { super(message); }
}

async function waitForReady(
  readyCommand: string,
  opts: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly secrets: readonly string[];
    readonly timeoutSec: number;
    readonly proc?: ChildProcess;
    readonly getLogs?: () => string;
  },
): Promise<void> {
  const deadline = Date.now() + opts.timeoutSec * 1000;
  let lastErr = "";
  while (Date.now() < deadline) {
    if (opts.proc && opts.proc.exitCode !== null) {
      const tail = (opts.getLogs?.() ?? "").slice(-600).trim();
      throw new ReadyFailure("exited", `The app stopped with code ${opts.proc.exitCode} before it was ready (${readyCommand})${tail ? `:\n${tail}` : ""}`);
    }
    const res = await runShellCommand(readyCommand, { cwd: opts.cwd, env: opts.env, secrets: opts.secrets, timeoutMs: 15_000 });
    if (res.code === 0) return;
    lastErr = (res.stderr || res.stdout).trim().slice(0, 300);
    await new Promise((r) => setTimeout(r, 1_000));
  }
  const tail = (opts.getLogs?.() ?? "").slice(-600).trim();
  throw new ReadyFailure("timeout", `The ready check did not pass within ${opts.timeoutSec}s (${readyCommand}): ${lastErr}${tail ? `\n${tail}` : ""}`);
}

export class SandboxSupervisor {
  private readonly dockerContainers: string[] = [];
  private readonly dockerNetwork: string | null = null;
  private readonly daemonProcs = new Map<string, ChildProcess>();
  private readonly daemonLogs = new Map<string, string[]>();
  private readonly edits: SandboxEditRecord[] = [];
  private env: Record<string, string>;
  private readonly secretValues: readonly string[];
  readonly missingSecrets: readonly string[];
  private recipe: SandboxRecipe;

  constructor(
    private readonly repoDir: string,
    recipe: SandboxRecipe,
    sandboxSecrets: Readonly<Record<string, string>> = {},
    networkName?: string,
  ) {
    this.recipe = recipe;
    const resolved = resolveSandboxEnv(recipe, sandboxSecrets);
    this.missingSecrets = resolved.missingSecrets;
    if (resolved.missingSecrets.length > 0) {
      process.stderr.write(`Note: optional sandbox secrets not set in FACTORY_SANDBOX_ENV (skipped): ${resolved.missingSecrets.join(", ")}\n`);
    }
    this.env = resolved.env;
    this.secretValues = resolved.secretValues;
    if (networkName && process.platform === "linux") {
      try {
        execFileSync("docker", ["network", "create", networkName], { stdio: "ignore" });
        this.dockerNetwork = networkName;
      } catch {
        // Docker unavailable
      }
    }
  }

  get currentRecipe(): SandboxRecipe { return this.recipe; }
  get secrets(): readonly string[] { return this.secretValues; }
  get sandboxEnv(): Readonly<Record<string, string>> { return this.env; }
  get recordedEdits(): readonly SandboxEditRecord[] { return this.edits; }

  async runSetup(): Promise<void> {
    for (const cmd of this.recipe.setup) {
      let last: ShellResult | null = null;
      for (const waitSec of [0, 10, 30, 60]) {
        if (waitSec > 0) await new Promise((r) => setTimeout(r, waitSec * 1000));
        last = await runShellCommand(cmd, { cwd: this.repoDir, env: this.env, secrets: this.secretValues, timeoutMs: 900_000 });
        if (last.code === 0) break;
      }
      if (!last || last.code !== 0) throw new BootError("setup", `Command: ${cmd}\n${last?.stderr || last?.stdout || "no output"}`, cmd.slice(0, 80));
    }
  }

  async startServices(): Promise<void> {
    for (const svc of this.recipe.services) await this.startOneService(svc);
  }

  private async startOneService(svc: SandboxService): Promise<void> {
    const mergedEnv = { ...this.env, ...(svc.env ?? {}) };
    if (svc.image) {
      const cname = `bsf-svc-${svc.name}-${Date.now().toString(36)}`;
      const args = ["run", "-d", "--rm", "--name", cname];
      if (this.dockerNetwork) args.push("--network", this.dockerNetwork, "--network-alias", svc.name);
      else if (svc.port) args.push("-p", `127.0.0.1:${svc.port}:${svc.port}`);
      // Only what the recipe lists for this service; ${NAME} pulls in one named sandbox value.
      // A secret never goes on the command line, where process lists and error messages show it:
      // docker is given only its name and reads the value from its own environment.
      const passedByName: Record<string, string> = {};
      for (const [k, v] of Object.entries(svc.env ?? {})) {
        const value = v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => this.env[name] ?? whole);
        if (this.secretValues.some((s) => value.includes(s))) {
          passedByName[k] = value;
          args.push("-e", k);
        } else {
          args.push("-e", `${k}=${value}`);
        }
      }
      args.push(svc.image);
      try {
        pullImage(svc.image, this.secretValues);
      } catch (err) {
        throw new BootError("service_download", err instanceof Error ? err.message : String(err), svc.name);
      }
      try {
        docker(args, { ...process.env, ...passedByName }, this.secretValues);
      } catch (err) {
        throw new BootError("service_ready", `Docker could not start "${svc.name}": ${err instanceof Error ? err.message : String(err)}`, svc.name);
      }
      this.dockerContainers.push(cname);
    } else if (svc.command) {
      this.spawnBackground(`service:${svc.name}`, svc.command, this.repoDir, mergedEnv);
    }
    try {
      await waitForReady(svc.ready, { cwd: this.repoDir, env: mergedEnv, secrets: this.secretValues, timeoutSec: svc.timeout_sec ?? 60 });
    } catch (err) {
      throw new BootError("service_ready", err instanceof Error ? err.message : String(err), svc.name);
    }
  }

  async startDaemons(workDir = this.repoDir): Promise<void> {
    if (this.recipe.seed) {
      const seedRes = await runShellCommand(this.recipe.seed, { cwd: workDir, env: this.env, secrets: this.secretValues, timeoutMs: 300_000 });
      if (seedRes.code !== 0) throw new BootError("seed", `Command: ${this.recipe.seed}\n${seedRes.stderr || seedRes.stdout || "no output"}`);
    }
    for (const d of this.recipe.daemons) await this.startOneDaemon(d, workDir);
  }

  private async startOneDaemon(d: SandboxDaemon, workDir: string): Promise<void> {
    const cwd = d.cwd ? resolve(workDir, d.cwd) : workDir;
    const mergedEnv = { ...this.env, ...(d.env ?? {}) };
    this.spawnBackground(d.name, d.start, cwd, mergedEnv);
    const proc = this.daemonProcs.get(d.name);
    try {
      await waitForReady(d.ready, {
        cwd,
        env: mergedEnv,
        secrets: this.secretValues,
        timeoutSec: d.timeout_sec ?? 90,
        ...(proc ? { proc } : {}),
        getLogs: () => this.logsOf(d.name),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new BootError(err instanceof ReadyFailure && err.how === "exited" ? "app_start" : "app_ready", message, d.name);
    }
  }

  private spawnBackground(name: string, command: string, cwd: string, env: Record<string, string>): void {
    const proc = spawn(command, {
      cwd,
      env: { ...process.env, ...env },
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    proc.unref();
    const buf: string[] = [];
    this.daemonLogs.set(name, buf);
    const push = (chunk: Buffer): void => {
      buf.push(redactValues(chunk.toString("utf8"), this.secretValues));
      if (buf.length > 500) buf.shift();
    };
    proc.stdout.on("data", push);
    proc.stderr.on("data", push);
    this.daemonProcs.set(name, proc);
  }

  private killTree(proc: ChildProcess): void {
    try { proc.stdout?.destroy(); } catch { /* ignore */ }
    try { proc.stderr?.destroy(); } catch { /* ignore */ }
    if (!proc.pid) return;
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      }
    } else {
      try { process.kill(-proc.pid, "SIGTERM"); } catch { /* ignore */ }
      try { process.kill(-proc.pid, "SIGKILL"); } catch { /* ignore */ }
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
    }
  }

  async stopDaemons(): Promise<void> {
    for (const [name, proc] of this.daemonProcs.entries()) {
      if (name.startsWith("service:")) continue;
      this.killTree(proc);
      this.daemonProcs.delete(name);
    }
  }

  async stopAll(): Promise<void> {
    for (const proc of this.daemonProcs.values()) this.killTree(proc);
    this.daemonProcs.clear();
    for (const cname of this.dockerContainers) { try { execFileSync("docker", ["rm", "-f", cname], { stdio: "ignore" }); } catch { /* ignore */ } }
    this.dockerContainers.length = 0;
    if (this.dockerNetwork) { try { execFileSync("docker", ["network", "rm", this.dockerNetwork], { stdio: "ignore" }); } catch { /* ignore */ } }
  }

  logsOf(name: string): string { return (this.daemonLogs.get(name) ?? []).join(""); }

  async runChecks(workDir = this.repoDir): Promise<{ readonly ok: boolean; readonly results: readonly { readonly check: SandboxCheck; readonly result: ShellResult; readonly flaky: boolean }[] }> {
    const results: { check: SandboxCheck; result: ShellResult; flaky: boolean }[] = [];
    let allOk = true;
    for (const check of this.recipe.checks) {
      const cwd = check.cwd ? resolve(workDir, check.cwd) : workDir;
      const timeoutMs = (check.timeout_sec ?? 600) * 1000;
      let res = await runShellCommand(check.command, { cwd, env: this.env, secrets: this.secretValues, timeoutMs });
      let flaky = false;
      if (res.code !== 0) {
        const retry = await runShellCommand(check.command, { cwd, env: this.env, secrets: this.secretValues, timeoutMs });
        if (retry.code === 0) { res = retry; flaky = true; }
      }
      if (res.code !== 0) allOk = false;
      results.push({ check, result: res, flaky });
    }
    return { ok: allOk, results };
  }

  applyEdit(label: "for_this_check" | "sandbox_is_wrong", why: string, changes: Readonly<Record<string, string>>): void {
    for (const [k, v] of Object.entries(changes)) {
      const liveErr = detectLiveKey(k, v);
      if (liveErr) throw new Error(liveErr);
      this.env[k] = v;
    }
    this.edits.push({ label, why, changes, at: new Date().toISOString() });
    if (label === "sandbox_is_wrong") {
      const nextEnv = [...this.recipe.env];
      for (const [k, v] of Object.entries(changes)) {
        const idx = nextEnv.findIndex((e) => e.name === k);
        if (idx >= 0) nextEnv[idx] = { name: k, value: v, why };
        else nextEnv.push({ name: k, value: v, why });
      }
      this.recipe = { ...this.recipe, env: nextEnv };
    }
  }

  renderEnvCheatSheet(repoDir: string, outDir: string): string {
    const verifyGuidePath = join(repoDir, ".factory", "sandbox", "how-to-verify.md");
    const verifyGuide = existsSync(verifyGuidePath) ? readFileSync(verifyGuidePath, "utf8").trim() : "Exercise the built artifact directly and capture proof into `/out/media/`.";
    const lines = [
      "# Environment Cheat Sheet",
      "",
      `- **Active services:** ${this.recipe.services.length > 0 ? this.recipe.services.map((s) => `${s.name}${s.port ? ` (port ${s.port})` : ""}`).join(", ") : "none"}`,
      `- **Active daemons:** ${this.recipe.daemons.length > 0 ? this.recipe.daemons.map((d) => `${d.name}${d.port ? ` (port ${d.port})` : ""}`).join(", ") : "none"}`,
      `- **Declared checks:** ${this.recipe.checks.length > 0 ? this.recipe.checks.map((c) => `\`${c.name}\`: \`${c.command}\``).join("; ") : "none"}`,
      `- **Proof output directory:** \`${join(outDir, "media")}\``,
      `- **Result JSON path:** \`${join(outDir, "result.json")}\``,
      "",
      "## How to Verify This Repository",
      "",
      verifyGuide,
      "",
    ];
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "env.md"), lines.join("\n"), "utf8");
    return lines.join("\n");
  }
}
