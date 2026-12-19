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
    // Never fall back to the error's own message: for a failed command it is the whole command line, values and all.
    const code = (err as { status?: unknown }).status;
    throw new Error(redactValues(stderr || `docker stopped with an error${typeof code === "number" ? ` (exit code ${code})` : ""} and said nothing`, secrets).slice(-500));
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
  if (!existsSync(file)) throw new Error("This repository has no sandbox recipe yet, so the factory cannot start the app to check a change. Run setup again to create it.");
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
    /** Called with each piece of output as it arrives, for a live view. */
    readonly onOutput?: (chunk: string) => void;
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
    child.stdout.on("data", (d: Buffer) => { const t = d.toString("utf8"); stdout += t; opts.onOutput?.(t); });
    child.stderr.on("data", (d: Buffer) => { const t = d.toString("utf8"); stderr += t; opts.onOutput?.(t); });
    child.on("close", (code) => finish(code ?? 1));
    child.on("error", (err) => finish(1, err.message));
  });
}

/** One line about one recipe item. The key names the item, so a later line for the same item replaces the earlier one. */
export type StepSink = (key: string, text: string) => void;

/** How often a long step says it is still going. */
const HEARTBEAT_MS = 10_000;

function formatElapsed(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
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
    /** Called after each try that did not pass, with the seconds waited so far and the last thing the check said. */
    readonly onWaiting?: (waitedSec: number, lastSaid: string) => void;
  },
): Promise<void> {
  const startedAt = Date.now();
  const deadline = startedAt + opts.timeoutSec * 1000;
  let lastErr = "";
  while (Date.now() < deadline) {
    if (opts.proc && opts.proc.exitCode !== null) {
      const tail = (opts.getLogs?.() ?? "").slice(-600).trim();
      throw new ReadyFailure("exited", `The app stopped with code ${opts.proc.exitCode} before it was ready (${readyCommand})${tail ? `:\n${tail}` : ""}`);
    }
    const res = await runShellCommand(readyCommand, { cwd: opts.cwd, env: opts.env, secrets: opts.secrets, timeoutMs: 15_000 });
    if (res.code === 0) return;
    lastErr = (res.stderr || res.stdout).trim().slice(0, 300);
    opts.onWaiting?.(Math.round((Date.now() - startedAt) / 1000), lastErr);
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
  private stepSink: StepSink | undefined;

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

  /** Where the plain-English line for each recipe item goes while the sandbox starts, for the live view. */
  setStepSink(sink: StepSink | undefined): void { this.stepSink = sink; }

  /** Says one line about one recipe item. The key is the item, so a later line for it replaces the earlier one. */
  private say(key: string, text: string): void {
    if (!this.stepSink) return;
    this.stepSink(key, redactValues(text, this.secretValues).replace(/\s+/g, " ").trim().slice(0, 300));
  }

  /**
   * Runs one long step and says it is still going every few seconds, with the latest line it printed,
   * so a quiet step never looks frozen.
   */
  private async withHeartbeat<T>(key: string, label: string, work: (onOutput: (chunk: string) => void) => Promise<T>): Promise<T> {
    const startedAt = Date.now();
    let latest = "";
    const onOutput = (chunk: string): void => {
      const last = chunk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1);
      if (last) latest = last.slice(0, 160);
    };
    const beat = (): void => this.say(key, `${label} (${formatElapsed(Date.now() - startedAt)} so far)${latest ? `. Latest output: ${latest}` : ""}`);
    const timer = this.stepSink ? setInterval(beat, HEARTBEAT_MS) : undefined;
    timer?.unref();
    try {
      return await work(onOutput);
    } finally {
      if (timer) clearInterval(timer);
    }
  }

  get currentRecipe(): SandboxRecipe { return this.recipe; }
  get secrets(): readonly string[] { return this.secretValues; }
  get sandboxEnv(): Readonly<Record<string, string>> { return this.env; }
  get recordedEdits(): readonly SandboxEditRecord[] { return this.edits; }

  async runSetup(): Promise<void> {
    const total = this.recipe.setup.length;
    for (const [i, cmd] of this.recipe.setup.entries()) {
      const key = `setup:${i}`;
      const label = `Setup ${i + 1} of ${total}: ${cmd.replace(/\s+/g, " ").slice(0, 120)}`;
      let last: ShellResult | null = null;
      const waits = [0, 10, 30, 60];
      for (const [attempt, waitSec] of waits.entries()) {
        if (waitSec > 0) {
          this.say(key, `${label}. It failed, so it waits ${waitSec} seconds and tries again (try ${attempt + 1} of ${waits.length}).`);
          await new Promise((r) => setTimeout(r, waitSec * 1000));
        }
        this.say(key, `${label}. Running${attempt > 0 ? ` (try ${attempt + 1} of ${waits.length})` : ""}.`);
        last = await this.withHeartbeat(key, `${label}. Still running`, (onOutput) =>
          runShellCommand(cmd, { cwd: this.repoDir, env: this.env, secrets: this.secretValues, timeoutMs: 900_000, onOutput }));
        if (last.code === 0) break;
      }
      if (!last || last.code !== 0) {
        this.say(key, `${label}. It failed on every try.`);
        throw new BootError("setup", `Command: ${cmd}\n${last?.stderr || last?.stdout || "no output"}`, cmd.slice(0, 80));
      }
      this.say(key, `${label}. Done.`);
    }
  }

  async startServices(): Promise<void> {
    for (const svc of this.recipe.services) await this.startOneService(svc);
  }

  private async startOneService(svc: SandboxService): Promise<void> {
    const key = `service:${svc.name}`;
    const label = `Service ${svc.name}`;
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
      this.say(key, `${label}: downloading.`);
      try {
        pullImage(svc.image, this.secretValues);
      } catch (err) {
        throw new BootError("service_download", err instanceof Error ? err.message : String(err), svc.name);
      }
      this.say(key, `${label}: starting.`);
      try {
        docker(args, { ...process.env, ...passedByName }, this.secretValues);
      } catch (err) {
        throw new BootError("service_ready", `Docker could not start "${svc.name}": ${err instanceof Error ? err.message : String(err)}`, svc.name);
      }
      this.dockerContainers.push(cname);
    } else if (svc.command) {
      this.say(key, `${label}: starting.`);
      this.spawnBackground(`service:${svc.name}`, svc.command, this.repoDir, mergedEnv);
    }
    const serviceWait = svc.timeout_sec ?? 60;
    this.say(key, `${label}: waiting for it to answer.`);
    try {
      await waitForReady(svc.ready, {
        cwd: this.repoDir, env: mergedEnv, secrets: this.secretValues, timeoutSec: serviceWait,
        onWaiting: (sec, said) => { if (sec % 5 === 0 || sec < 3) this.say(key, `${label}: waiting for it to answer (${sec} of ${serviceWait} s).${said ? ` Latest answer: ${said.split(/\r?\n/)[0]!.slice(0, 120)}` : ""}`); },
      });
      this.say(key, `${label}: ready.`);
    } catch (err) {
      throw new BootError("service_ready", err instanceof Error ? err.message : String(err), svc.name);
    }
  }

  async startDaemons(workDir = this.repoDir): Promise<void> {
    if (this.recipe.seed) {
      const seedLabel = `Starting data: ${this.recipe.seed.replace(/\s+/g, " ").slice(0, 120)}`;
      this.say("seed", `${seedLabel}. Running.`);
      const seedRes = await this.withHeartbeat("seed", `${seedLabel}. Still running`, (onOutput) =>
        runShellCommand(this.recipe.seed!, { cwd: workDir, env: this.env, secrets: this.secretValues, timeoutMs: 300_000, onOutput }));
      if (seedRes.code === 0) this.say("seed", `${seedLabel}. Done.`);
      if (seedRes.code !== 0) throw new BootError("seed", `Command: ${this.recipe.seed}\n${seedRes.stderr || seedRes.stdout || "no output"}`);
    }
    for (const d of this.recipe.daemons) await this.startOneDaemon(d, workDir);
  }

  private async startOneDaemon(d: SandboxDaemon, workDir: string): Promise<void> {
    const cwd = d.cwd ? resolve(workDir, d.cwd) : workDir;
    const mergedEnv = { ...this.env, ...(d.env ?? {}) };
    const key = `daemon:${d.name}`;
    const label = `Daemon ${d.name}`;
    const daemonWait = d.timeout_sec ?? 90;
    this.say(key, `${label}: starting.`);
    this.spawnBackground(d.name, d.start, cwd, mergedEnv);
    const proc = this.daemonProcs.get(d.name);
    this.say(key, `${label}: waiting for it to answer.`);
    try {
      await waitForReady(d.ready, {
        onWaiting: (sec) => {
          if (sec % 5 !== 0 && sec >= 3) return;
          const latest = this.logsOf(d.name).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1);
          this.say(key, `${label}: waiting for it to answer (${sec} of ${daemonWait} s).${latest ? ` Latest output: ${latest.slice(0, 120)}` : ""}`);
        },
        cwd,
        env: mergedEnv,
        secrets: this.secretValues,
        timeoutSec: daemonWait,
        ...(proc ? { proc } : {}),
        getLogs: () => this.logsOf(d.name),
      });
      this.say(key, `${label}: ready.`);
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
      const key = `check:${check.name}`;
      const label = `Check ${check.name}`;
      this.say(key, `${label}: running.`);
      let res = await this.withHeartbeat(key, `${label}: still running`, (onOutput) =>
        runShellCommand(check.command, { cwd, env: this.env, secrets: this.secretValues, timeoutMs, onOutput }));
      let flaky = false;
      if (res.code !== 0) {
        this.say(key, `${label}: it failed, so it runs once more to be sure.`);
        const retry = await this.withHeartbeat(key, `${label}: still running (second try)`, (onOutput) =>
          runShellCommand(check.command, { cwd, env: this.env, secrets: this.secretValues, timeoutMs, onOutput }));
        if (retry.code === 0) { res = retry; flaky = true; }
      }
      this.say(key, res.code === 0 ? `${label}: passed${flaky ? " on the second try" : ""}.` : `${label}: failed.`);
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
