import { createHash } from "node:crypto";
import { livePhase } from "../lib/live-phase.js";
import { sandboxSettings } from "../lib/settings.js";
import { assertAgentCanSee, stringValues } from "../lib/agent-visible.js";
import { PORT_POOL, planPorts, portsRecord, type PortPlan } from "../lib/ports.js";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { applyInterception, startStubs, type InterceptedStub } from "./stubs.js";
import { lookAtPages, mintSession, proofComplete, runProbes, storageState, type PageLook, type ProbeOutcome, type SessionCookie } from "./sandbox-proof.js";
import { readCoverage, runSarifCheck } from "../lib/tools.js";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { resolveRead } from "../lib/config.js";
import { validate } from "../lib/schema.js";
import { SUPERVISOR_SOURCE } from "./supervisor-source.js";
import { HTTP_FORWARD_SOURCE } from "./http-forward-source.js";
import { bootProblems, namesFromBootLog } from "./boot-checks.js";
import type { CachedStep } from "./command-cache.js";
import { serverOf, waysOf } from "../lib/ways.js";
import { plainRun, since, StepRunner, tailOf, type Phase, type StepName, type StepOutcome } from "./step-runner.js";
import { ensureHowToUse, HOW_TO_USE_PATH } from "../lib/how-to-use.js";
import { networkNote, retryWhileNetworkTrouble } from "../lib/transient.js";
import { redactValues } from "../lib/redact.js";

export { redactValues } from "../lib/redact.js";

export { tailOf, type StepAttempt, type StepOutcome, type Phase } from "./step-runner.js";

/**
 * `bsf sandbox start` — bring up the frozen sandbox for a role.
 *
 * Replaces `.factory/sandbox/start.sh`, which the role workflows ran as a
 * free-form script. This reads the manifest in the checkout — the pull
 * request head when a change is being judged — and does only what it
 * declares. It does not read the default branch's copy, so a fix to the
 * manifest is what this run starts. Secret values still come only from
 * FACTORY_SANDBOX_ENV, not from workflow YAML.
 */

export interface SandboxManifest {
  readonly schema: "sandbox/1";
  readonly tier: "renders" | "build_and_test" | "static";
  readonly tier_reason?: string | null;
  readonly commands: {
    readonly install: string | null;
    readonly build: string | null;
    readonly run: string | null;
    readonly test: string | null;
    /** Runs once per sandbox, before the seed: migrations, a bucket, a queue. */
    readonly warm_up?: string | null;
    /** Data the journeys need. May run again on the same sandbox, so it must be safe to repeat. */
    readonly seed?: string | null;
    readonly coverage?: string | null;
  };
  /** Globs for the UI's files; a product-work PR touching one needs a video (fix 28). */
  readonly ui_paths?: readonly string[];
  /** `convert`: a command that turns a tool's own report into one of the three formats, for a tool that writes none of them. */
  readonly coverage_report?: { readonly path: string; readonly format: "lcov" | "cobertura" | "istanbul-summary"; readonly convert?: string };
  /** How people or programs use the product, in a form that fits any product (2.0.4). A record with only `app_url` is read as one web way. */
  readonly use?: SandboxUse;
  /**
   * One line per finding in the research file: followed, or differs and why.
   * Kept in the schema for a manifest written before setup became one
   * session; nothing writes or checks it any more, and a new manifest should
   * not set it.
   */
  readonly from_research?: readonly { readonly finding: string; readonly status: "followed" | "differs"; readonly why: string }[];
  /** Home-folder download caches, added to the built-in defaults (2.0.4). */
  readonly download_caches?: readonly string[];
  readonly static_checks?: readonly StaticCheck[];
  readonly app_url?: string | null;
  readonly app_ports?: readonly number[];
  readonly env: readonly {
    readonly name: string;
    readonly kind: string;
    readonly value?: string;
    readonly secret?: string;
    readonly why: string;
  }[];
  readonly services: readonly {
    readonly name: string;
    readonly image: string;
    readonly port: number;
    readonly container_port?: number;
    readonly extra_ports?: readonly number[];
    readonly ready_command?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly command?: readonly string[];
    readonly entrypoint?: string;
    readonly why: string;
  }[];
  readonly stubs?: readonly InterceptedStub[];
  readonly dropped?: readonly { readonly from: string; readonly what: string; readonly why: string }[];
  readonly dependencies?: readonly Dependency[];
  readonly sign_in?: { readonly command: string; readonly why: string };
  /** Hosts the firewall refused that stay refused on purpose, and what the person sees without each. */
  readonly egress_refused?: readonly { readonly host: string; readonly seen_by_person: string }[];
  readonly capabilities?: {
    readonly exercised: readonly string[];
    readonly not_exercised: readonly { readonly what: string; readonly paths?: readonly string[]; readonly why: string }[];
  };
}

/** Something outside the app's own code it needs, its stand-in here, and the request that proves it. */
export interface Dependency {
  readonly name: string;
  readonly kind: string;
  readonly stand_in: "test_mode" | "session" | "service" | "stub" | "inert";
  readonly probe: Probe | null;
  readonly proven?: boolean;
  readonly why: string;
}

/**
 * HTTP probe verifying a dependency in the running sandbox.
 *
 * Targets either a path on the running app's origin (`path`) or a direct
 * loopback service endpoint (`url` on `localhost`/`127.0.0.1:<port>`).
 *
 * @property path Relative path on `app_url` (e.g. `/api/health`).
 * @property url Direct loopback URL on a started service port (e.g. `http://127.0.0.1:8288/health`).
 * @property method HTTP method (`GET` or `POST`, defaults to `GET`).
 * @property body Optional request body payload.
 * @property content_type Optional `Content-Type` header for request bodies.
 * @property signed_in Whether to send the cookies minted by `sign_in`.
 * @property expect_text Optional substring required in the 2xx response body.
 */
export interface Probe {
  readonly path?: string;
  readonly url?: string;
  readonly method?: "GET" | "POST";
  readonly body?: string;
  readonly content_type?: string;
  readonly signed_in: boolean;
  readonly expect_text?: string;
}

/** A checker the repo's own toolchain runs, declared by setup, writing a report. */
export interface StaticCheck {
  readonly name: string;
  readonly command: string;
  /** Where the report is written. */
  readonly sarif: string;
  /** How to read the report: "sarif" (the default) or the name of a built-in reader. */
  readonly reader?: string;
  /** The checker's own config files, so the policy protects them. */
  readonly config?: readonly string[];
  /** Where this checker's "ignore this" entries live: a file, or a pattern for in-code markers. */
  readonly ignores?: { readonly file?: string; readonly pattern?: string };
  readonly why?: string;
}

/** One way the product is used: a command line, a web page, a desktop window, a job. */
export interface SandboxWay {
  readonly name: string;
  /** Command that starts it, or null when nothing needs starting. */
  readonly start: string | null;
  /** Command that exits 0 once it can be used, or null when it is always ready. */
  readonly ready_when: string | null;
  /** What the agent uses: an address, a command, a file. */
  readonly reach: string;
  /** Commands the agent drives it with. */
  readonly tools: readonly string[];
  /** What to save as proof, and the command that saves it. */
  readonly proof: string;
}

export interface SandboxUse {
  readonly how_users_reach_it: string;
  readonly ways: readonly SandboxWay[];
}

export { waysOf, serverOf, type ResolvedWay } from "../lib/ways.js";

export const MANIFEST_PATH = ".factory/sandbox/manifest.json";

/** Where the closed environment is written for the agent's shell to source. */
export const RUNTIME_ENV = ".factory/sandbox/.runtime.env";

/** Beside the app's log on the runner: the secret values the sandbox started with, for `bsf sandbox app-log` to replace. */
export const REDACT_FILE = "redact.json";

export type LoadedManifest =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid"; readonly errors: readonly string[] }
  | { readonly kind: "ok"; readonly manifest: SandboxManifest };

/** The manifest in this checkout, validated. Invalid is never treated as absent. */
export function loadManifest(root: string): LoadedManifest {
  return loadManifestAt(resolveRead(root, MANIFEST_PATH));
}

/** A manifest at an explicit path, validated. */
export function loadManifestAt(path: string): LoadedManifest {
  if (!existsSync(path)) return { kind: "missing" };
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { kind: "invalid", errors: [`not JSON: ${(e as Error).message}`] };
  }
  const r = validate("sandbox", doc);
  if (!r.ok) return { kind: "invalid", errors: r.errors.map((e) => `${e.path} ${e.message}`) };
  return { kind: "ok", manifest: doc as SandboxManifest };
}

/** Parse a dotenv blob. Used for the one secret that carries test-mode keys. */
/** What a shell needs to find tools, and nothing else from the runner. */
export function shellBase(): Record<string, string> {
  const base: Record<string, string> = {};
  for (const k of ["PATH", "HOME", "TMPDIR", "LANG", "CI", "RUNNER_TEMP"]) {
    const v = process.env[k];
    if (v !== undefined) base[k] = v;
  }
  return base;
}

/**
 * The environment a gate runs the app's own commands in: the sandbox's
 * closed environment, as `bsf sandbox start` wrote it, over the shell base.
 * Null when the sandbox was not started here, so the caller can say so.
 */
export function closedEnv(workspace: string): Record<string, string> | null {
  const file = join(workspace, RUNTIME_ENV);
  if (!existsSync(file)) return null;
  return { ...shellBase(), ...parseDotenv(readFileSync(file, "utf8")) };
}

export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m?.[1] === undefined) continue;
    const key = m[1];
    const raw = (m[2] ?? "").trimStart();
    if (raw.startsWith('"') || raw.startsWith("'")) {
      const quote = raw[0]!;
      const inner = raw.slice(1);
      // Support multi-line quoted values (such as PEM private keys or JSON certs).
      const findClosing = (s: string): number => {
        for (let k = 0; k < s.length; k += 1) {
          if (s[k] === quote && (quote === "'" || s[k - 1] !== "\\")) return k;
        }
        return -1;
      };
      let closeIdx = findClosing(inner);
      if (closeIdx !== -1) {
        out[key] = inner.slice(0, closeIdx);
      } else {
        const parts = [inner];
        while (i + 1 < lines.length) {
          i += 1;
          const next = lines[i] ?? "";
          closeIdx = findClosing(next);
          if (closeIdx !== -1) {
            parts.push(next.slice(0, closeIdx));
            break;
          }
          parts.push(next);
        }
        out[key] = parts.join("\n");
      }
    } else {
      out[key] = raw.trimEnd();
    }
  }
  return out;
}

/** Reject recognizable live payment and identity key formats without returning their values. */
export function assertTestCredentials(values: Readonly<Record<string, string>>): void {
  const live = Object.entries(values).filter(([, value]) => /^(?:(?:sk|pk|rk)_live_|sk-ant-api)[a-z\d-]/i.test(value.trim())).map(([name]) => name);
  if (live.length > 0) throw new Error(`Use test credentials for the sandbox. These settings have a live key format: ${live.join(", ")}.`);
}

/**
 * The sandbox's whole environment: exactly the manifest's variables.
 *
 * A variable whose value comes from a secret is looked up in one repository
 * secret, FACTORY_SANDBOX_ENV, a dotenv blob. One fixed name, because a
 * workflow can only pass secrets it names, and per-repo secret names would
 * mean generating a different workflow for every repo.
 */
export function sandboxEnv(
  manifest: SandboxManifest,
  secretBlob: string | undefined,
): { readonly env: Record<string, string>; readonly missing: readonly string[] } {
  const secrets = secretBlob === undefined ? {} : parseDotenv(secretBlob);
  assertTestCredentials(secrets);
  const env: Record<string, string> = {};
  const missing: string[] = [];
  for (const v of manifest.env) {
    if (v.value !== undefined) env[v.name] = v.value;
    else if (v.secret !== undefined) {
      const s = Object.hasOwn(secrets, v.secret) ? secrets[v.secret] : undefined;
      if (s === undefined) missing.push(`${v.name} (from ${v.secret} in FACTORY_SANDBOX_ENV)`);
      else env[v.name] = s;
    }
  }
  assertTestCredentials(env);
  return { env, missing };
}

/** A shell-safe `export NAME='value'` file the agent's shell can source. */
export function toEnvFile(env: Readonly<Record<string, string>>): string {
  const q = (s: string): string => `'${s.replace(/'/g, `'"'"'`)}'`;
  return Object.keys(env)
    .sort()
    .map((k) => `export ${k}=${q(env[k] ?? "")}`)
    .join("\n") + "\n";
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host: "127.0.0.1", port });
    s.setTimeout(1000);
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", () => resolve(false));
    s.once("timeout", () => { s.destroy(); resolve(false); });
  });
}

/**
 * Whether something real is listening behind a published port.
 *
 * Docker's port proxy accepts a connection even when nothing in the container
 * listens yet, then closes it at once. A real server keeps a new connection
 * open (waiting for the client to speak, as Postgres does) or sends a greeting
 * (as MySQL and Redis-style servers do). So: connect, and call it held when the
 * connection is still open after `holdMs`, or data arrived first.
 *
 * port: the host port.
 * holdMs: how long the connection must stay open.
 * Returns true when a real listener answered.
 */
export function portHolds(port: number, holdMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok);
    };
    const s = connect({ host: "127.0.0.1", port });
    s.setTimeout(holdMs + 1000);
    s.once("connect", () => setTimeout(() => finish(true), holdMs));
    s.once("data", () => finish(true));
    s.once("end", () => finish(false));
    s.once("close", () => finish(false));
    s.once("error", () => finish(false));
    s.once("timeout", () => finish(false));
  });
}

export interface StartReport {
  readonly tier: string;
  readonly services: readonly string[];
  readonly envNames: readonly string[];
  readonly envFile: string;
}

/**
 * Remove a leftover container of ours by name, so starting is safe to repeat
 * (setup starts the sandbox for the baseline and again for the dry run).
 * Nothing to remove is fine.
 */
export function clearContainer(name: string): void {
  spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
}

/**
 * Wait for a sandbox Docker container service to become genuinely ready to accept traffic.
 *
 * First waits for the TCP port to accept connections, then either runs `svc.ready_command`
 * inside the container until exit 0, or requires a real listener to hold a connection
 * open twice (`portHolds`), so Docker's port proxy accepting for a container that
 * is still initialising does not count as ready.
 *
 * @param svc - Service definition from `.factory/sandbox/manifest.json`.
 * @param timeoutMs - Maximum milliseconds to wait before reporting failure.
 * @returns True when the service is ready, false on timeout.
 */
async function waitForServiceReady(
  svc: SandboxManifest["services"][number],
  timeoutMs = 90_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const container = `bsf-${svc.name}`;
  while (Date.now() <= deadline) {
    if (await portOpen(svc.port)) {
      if (svc.ready_command !== undefined && svc.ready_command.trim() !== "") {
        const probe = spawnSync("docker", ["exec", container, "sh", "-c", svc.ready_command], {
          encoding: "utf8",
          timeout: 15_000,
        });
        if (probe.status === 0) return true;
      } else {
        // Brief stability settle: confirm container is still running and port stays open
        // after docker-proxy's initial TCP accept before DB/service init finishes.
        await new Promise((res) => setTimeout(res, 600));
        const running = spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", container], {
          encoding: "utf8",
          timeout: 5_000,
        });
        const state = running.stdout.trim().toLowerCase();
        const containerAlive = running.status === 0 && state !== "false" && state !== "exited" && state !== "dead";
        // A held connection, twice: Postgres's first start runs a temporary
        // server with no TCP listener, then restarts, so one open port proves little.
        if (containerAlive && (await portHolds(svc.port)) && (await portHolds(svc.port))) {
          return true;
        }
      }
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  return false;
}

/**
 * Start one service container, trying again when the failure is the network and not the service.
 *
 * A service image is fetched from a registry the first time it runs, and a registry
 * fails for a minute now and then. That is not the change's fault, so it is tried
 * again after a wait. Any other failure (a port taken, a bad setting) is reported at once.
 *
 * Returns whether it started, what it printed, and, when it still failed from the
 * network, one plain sentence saying so.
 */
export async function runServiceContainer(
  svc: { readonly name: string },
  args: readonly string[],
  log: (line: string) => void,
  run: (args: readonly string[]) => { status: number | null; stdout: string; stderr: string } = (a) => {
    const r = spawnSync("docker", [...a], { encoding: "utf8" });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  },
  sleep?: (s: number) => Promise<void>,
): Promise<{ readonly ok: boolean; readonly status: number | null; readonly text: string; readonly note: string | null }> {
  const out = await retryWhileNetworkTrouble(
    () => {
      const r = run(args);
      return { ok: r.status === 0, status: r.status, text: `${r.stdout}\n${r.stderr}` };
    },
    { what: `starting ${svc.name}`, log, ...(sleep === undefined ? {} : { sleep }) },
  );
  return { ok: out.result.ok, status: out.result.status, text: out.result.text, note: out.trouble === null ? null : networkNote(out.trouble, out.tries) };
}

/**
 * Build the `docker run` argument vector for a declared sandbox service.
 *
 * Keeps container naming, port mapping (`port:container_port` plus `extra_ports`),
 * environment variables, and optional entrypoint/command overrides identical between
 * `startSandbox` and `trialSandbox`.
 *
 * @param svc Service definition from `.factory/sandbox/manifest.json`.
 * @returns Argument list to pass to `docker`.
 */
export function dockerRunArgs(svc: SandboxManifest["services"][number]): string[] {
  // Docker parses arguments before IMAGE as options. Keep recipe data in the
  // image position from being interpreted as runner privileges or mounts.
  if (!/^[A-Za-z0-9][A-Za-z0-9./_:@-]*$/.test(svc.image)) {
    throw new Error("A sandbox service needs a valid container image reference.");
  }
  const targetPort = svc.container_port ?? svc.port;
  const args = ["run", "-d", "--rm", "--name", `bsf-${svc.name}`, "-p", `127.0.0.1:${svc.port}:${targetPort}`];
  for (const extra of svc.extra_ports ?? []) {
    if (extra !== svc.port) args.push("-p", `127.0.0.1:${extra}:${extra}`);
  }
  for (const [k, v] of Object.entries(svc.env ?? {})) args.push("-e", `${k}=${v}`);
  if (svc.entrypoint !== undefined && svc.entrypoint.trim() !== "") {
    args.push("--entrypoint", svc.entrypoint);
  }
  args.push(svc.image);
  if (svc.command !== undefined && svc.command.length > 0) {
    args.push(...svc.command);
  }
  return args;
}

/**
 * Strip secret-backed and test_mode variables from an environment map before it
 * is written into a workspace file mounted inside an untrusted agent container.
 *
 * Host processes (the app server, seed script, and session minter) receive the
 * full environment in memory, while workspace `.runtime.env` / `.agent.env`
 * files only expose non-secret configuration and forwarded service URLs.
 *
 * @param m The validated sandbox manifest declaring which variables are secret or test_mode.
 * @param env Resolved environment map for the sandbox.
 * @returns A shallow copy of `env` omitting every secret-backed and `test_mode` variable.
 */
export function stripHostSecrets(
  m: SandboxManifest,
  env: Readonly<Record<string, string>>,
): Record<string, string> {
  const secretNames = new Set(
    m.env
      .filter((v) => v.secret !== undefined || v.kind === "test_mode")
      .map((v) => v.name),
  );
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (!secretNames.has(k)) out[k] = v;
  }
  return out;
}

/** Start a service using the same image, bindings and readiness checks as setup. */
export async function startSandboxService(svc: SandboxManifest["services"][number], log: (line: string) => void): Promise<void> {
  const args = dockerRunArgs(svc);
  clearContainer(`bsf-${svc.name}`);
  log(`starting ${svc.name} (${svc.image}) on ${svc.port}`);
  const started = await runServiceContainer(svc, args, log);
  if (!started.ok) throw new Error(`${svc.name} did not start: ${tailOf(started.text)}${started.note === null ? "" : `\n${started.note}`}`);
  if (!(await waitForServiceReady(svc, 90_000))) throw new Error(`${svc.name} did not become ready on port ${svc.port} within 90s`);
}

/** Replace only changed services and put the previous recipes back if a new service fails. */
export async function replaceSandboxServices(
  before: SandboxManifest["services"],
  after: SandboxManifest["services"],
  tools: { start: typeof startSandboxService; clear: typeof clearContainer } = {
    start: startSandboxService, clear: clearContainer,
  },
): Promise<void> {
  const diff = (left: SandboxManifest["services"], right: SandboxManifest["services"]) =>
    left.filter((service) => !right.some((other) => JSON.stringify(other) === JSON.stringify(service)));
  const remove = diff(before, after);
  const add = diff(after, before);
  for (const service of remove) tools.clear(`bsf-${service.name}`);
  try {
    for (const service of add) await tools.start(service, () => undefined);
  } catch (error) {
    for (const service of add) tools.clear(`bsf-${service.name}`);
    try {
      for (const service of remove) await tools.start(service, () => undefined);
    } catch {
      throw new Error("The new service could not start, and the previous service could not be restored.");
    }
    throw error;
  }
}

export async function startSandbox(opts: {
  readonly root: string;
  readonly workspace: string;
  readonly secretBlob?: string;
  /** When true, keep secret-backed/test_mode values out of workspace `.runtime.env`. */
  readonly keepSecretsOffWorkspace?: boolean;
  readonly log?: (line: string) => void;
  /** The step runner to use; a test passes one. */
  readonly runner?: StepRunner;
  /** False to install without the command cache. */
  readonly cache?: boolean;
}): Promise<StartReport & { readonly resolvedEnv: Record<string, string> }> {
  const log = opts.log ?? ((l: string) => process.stdout.write(`${l}\n`));
  const loaded = loadManifest(opts.root);
  if (loaded.kind === "missing") {
    throw new Error(`no ${MANIFEST_PATH} in this checkout: setup has not finished, so there is no sandbox to start`);
  }
  if (loaded.kind === "invalid") throw new Error(`${MANIFEST_PATH} is invalid:\n  ${loaded.errors.join("\n  ")}`);
  const m = loaded.manifest;

  const { env, missing } = sandboxEnv(m, opts.secretBlob);
  if (missing.length > 0) throw new Error(`the sandbox needs values that are not set: ${missing.join(", ")}`);

  if (m.services.length > 0) livePhase(`Sandbox: starting ${m.services.map((s) => s.name).join(", ")}`);
  for (const svc of m.services) await startSandboxService(svc, log);

  // Stubs that answer at a third party's own address: names, trust, front.
  const stubDir = join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-stubs");
  const interception = applyInterception(stubDir, m.stubs ?? [], log);
  if (interception !== null) Object.assign(env, interception.env);
  await startStubs(m.stubs ?? [], opts.workspace, { ...shellBase(), ...env }, join(stubDir, "logs"), log);

  // Written into the workspace so the agent's shell can source it, and kept
  // out of every commit by the repo's own exclude file, so a value can never
  // ride along in a diff. When serving an untrusted agent container, secret
  // values stay strictly on the runner host and are stripped here.
  const workspaceEnv = opts.keepSecretsOffWorkspace === true ? stripHostSecrets(m, env) : env;
  // What `bsf sandbox app-log` must replace before the app's log leaves the
  // runner: kept beside that log, in a folder the agent's container is not given.
  try {
    const appDir = join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, REDACT_FILE), JSON.stringify(Object.entries(env).filter(([k]) => !(k in stripHostSecrets(m, env))).map(([, v]) => v)), { mode: 0o600 });
  } catch {
    // app-log then redacts only what FACTORY_SANDBOX_ENV holds
  }
  const file = join(opts.workspace, RUNTIME_ENV);
  mkdirSync(join(opts.workspace, ".factory/sandbox"), { recursive: true });
  writeFileSync(file, toEnvFile(workspaceEnv), { mode: 0o600 });
  const exclude = join(opts.workspace, ".git/info/exclude");
  if (existsSync(join(opts.workspace, ".git"))) {
    mkdirSync(join(opts.workspace, ".git/info"), { recursive: true });
    const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (!current.split("\n").includes(RUNTIME_ENV)) appendFileSync(exclude, `${RUNTIME_ENV}\n`);
  }
  // The roles are told to follow how-to-use.md. A repository without one gets a default made from this recipe.
  if (ensureHowToUse(opts.workspace, m, excludeFromGit)) log(`wrote a default ${HOW_TO_USE_PATH}: the repository has none`);

  const secrets = secretValuesOf(m, env, opts.secretBlob);
  const runner = opts.runner ?? new StepRunner(opts.workspace, { ...shellBase(), ...env }, log, undefined, 30 * 60 * 1000, opts.cache ?? true, m.download_caches ?? [], secrets);
  if (m.commands.install !== null) {
    // The last trial's install is restored when its inputs are unchanged.
    livePhase("Sandbox: installing dependencies");
    const r = await runner.run("install", m.commands.install, { cacheable: true, retry: false });
    if (r.tail !== "") log(r.tail);
    if (!r.ok) throw new Error("install failed (exit " + (r.exit ?? "signal") + ")");
  }

  // Seed and warm-up write to this run's data and must execute on every boot.
  // Use the same output filter as install even when the command fails.
  for (const [step, command] of [["warm_up", m.commands.warm_up], ["seed", m.commands.seed]] as const) {
    if (!command) continue;
    livePhase(step === "seed" ? "Sandbox: loading the seed data" : "Sandbox: warming up");
    const result = await runner.run("seed", command, { cacheable: false, retry: false });
    if (result.tail !== "") log(result.tail);
    if (!result.ok) throw new Error(step + " failed (exit " + (result.exit ?? "signal") + ")");
  }

  return {
    tier: m.tier,
    services: m.services.map((s) => s.name),
    envNames: Object.keys(workspaceEnv).sort(),
    envFile: RUNTIME_ENV,
    resolvedEnv: { ...env },
  };
}

/* ========================================================================== *
 * Trial: run a candidate manifest and measure the tier it actually reaches
 * ========================================================================== */

export type Tier = "renders" | "build_and_test" | "static";

const TIER_RANK: Record<Tier, number> = { static: 0, build_and_test: 1, renders: 2 };

export function tierAtLeast(a: Tier, b: Tier): boolean {
  return TIER_RANK[a] >= TIER_RANK[b];
}

export interface TrialReport {
  readonly schema: "sandbox-trial/1";
  readonly claimed: Tier;
  readonly reached: Tier;
  readonly steps: readonly StepOutcome[];
  readonly app_url: string | null;
  readonly app_status: number | null;
  readonly screenshot: string | null;
  /** One line for a person: what happened, in the order it happened. */
  readonly summary: string;
  /** The coverage and static checks the candidate declared, and whether each worked. */
  readonly checks?: readonly CheckOutcome[];
  /** Whether the declared sign_in minted a session, and on failure what the runner saw when it looked. */
  readonly sign_in?: { readonly ok: boolean; readonly detail: string; readonly diagnosis?: readonly PageLook[] };
  /** Each dependency's probe against the running app. */
  readonly probes?: readonly ProbeOutcome[];
  /** Names the running app asked for. The person answers these on the screen. */
  readonly return_to_screen?: readonly string[];
  /** Development keys a vendor rejected. The screen asks for a replacement. */
  readonly rejected_names?: readonly string[];
  /** Every named span of the trial, in order, with its seconds. */
  readonly phases?: readonly Phase[];
  /** The trial's wall-clock seconds. */
  readonly wall_seconds?: number;
  /** Seconds of the wall clock no phase accounts for. */
  readonly unattributed_seconds?: number;
  /** Steps that failed once and passed on the second attempt. */
  readonly unstable?: readonly string[];
  /** Steps whose cached effect was not trusted after a later failure, and were run for real. */
  readonly healed?: readonly string[];
  /** The stage the trial was told to stop after, when it was. */
  readonly until?: string;
  /** With --until: the tier the stages that ran would support. reached stays below the claim. */
  readonly measured_before_stop?: Tier;
  /** Whether each way the product is used could be used, in the order written. Only when the record says how it is used. */
  readonly ways?: readonly WayOutcome[];
}

/** One way the product is used, and whether the trial found it ready. */
export interface WayOutcome {
  readonly name: string;
  readonly ready: boolean;
  /** What the trial saw, in plain words. */
  readonly detail: string;
  /** The status the address answered with, for a way that has one. */
  readonly status?: number | null;
}

export interface CheckOutcome {
  readonly kind: "coverage" | "static";
  readonly name: string;
    readonly ok: boolean;
    readonly detail: string;
    /** For a coverage check that read a report: the total percent of lines covered. */
    readonly total_pct?: number;
  }

/**
 * The report's sentence about the listen. Takes the status as a parameter so
 * the sentence is typed from the value the listen recorded, including when
 * that write happened inside a nested function.
 *
 * @param status - The HTTP status the process answered with, or null when it never answered.
 * @param address - The URL the trial probed.
 * @returns A clause to append to the trial summary.
 */
function listenSentence(status: number | null, address: string): string {
  if (status === null) return `; the app did not answer at ${address}`;
  return `; the app answered ${status}`;
}

/**
 * The tier the measured steps support. Mechanical, so the agent's claim is
 * checked rather than believed: build_and_test needs every declared install,
 * build and test command to pass; renders needs the app answering at its URL
 * and a screenshot of it.
 *
 * A failed test does not hide an app that answered. When the manifest has a
 * run command and a URL, the process is heard before the suite, and a red
 * suite leaves that answer in place. A repo with no run command has nothing
 * to hear: a failed test is still the finish line, and the tier stays static.
 *
 * @param steps - What the trial ran, in order.
 * @param appOk - The process answered with a status under 500.
 * @param screenshot - A screenshot of that answer was saved.
 * @returns The tier those facts support.
 */
export function reachedTier(steps: readonly StepOutcome[], appOk: boolean, screenshot: boolean): Tier {
  const failed = (s: StepOutcome["step"]): boolean => steps.some((x) => x.step === s && !x.ok);
  const ran = (s: StepOutcome["step"]): boolean => steps.some((x) => x.step === s && x.command !== null);
  if (failed("install") || failed("build") || failed("seed")) return "static";
  // The control: the same build and test, run in an empty directory, also
  // passed. Commands that pass with no code under them test nothing here.
  if (failed("control")) return "static";
  // Nothing to build or test still counts: a repo with no test suite can
  // build_and_test when it builds, and a repo with neither is static.
  if (!ran("build") && !ran("test") && !ran("install")) return "static";
  if (appOk && screenshot) return "renders";
  if (failed("test")) return "static";
  return "build_and_test";
}

/** A round is done when the trial reached what was claimed, the suite passed, and every dependency was proved. */
export function trialMet(t: TrialReport): boolean {
  if (t.until !== undefined) return false;
  const suiteFailed = t.steps.some((s) => s.step === "test" && s.command !== null && !s.ok);
  if (suiteFailed) return false;
  return t.reached === t.claimed && proofComplete(t);
}

/** How much of the app a trial proved: its working non-inert probes, and sign-in. */
export function provenCount(t: TrialReport): number {
  return (t.probes ?? []).filter((p) => p.ok && p.status !== "inert").length + (t.sign_in?.ok === true ? 1 : 0);
}

/**
 * The other loopback host for a localhost or 127.0.0.1 URL, or null when the
 * host is neither. On the GitHub runner those two names are different sockets:
 * localhost is ::1, and a server bound with -H 127.0.0.1 does not answer ::1.
 *
 * url: an absolute http(s) URL, usually the manifest's app_url.
 */
function loopbackAlternate(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname === "localhost") parsed.hostname = "127.0.0.1";
  else if (parsed.hostname === "127.0.0.1") parsed.hostname = "localhost";
  else return null;
  return parsed.toString();
}

/**
 * Detailed outcome of a single HTTP liveness probe against the app server.
 *
 * Captures the status code when a response arrives, or the exact network/timeout
 * error and elapsed milliseconds when the probe fails so callers can distinguish
 * a 5s hang (such as a proxy loop) from an immediate connection refusal.
 *
 * @property status HTTP status code when the server answered, or null on failure.
 * @property url The exact URL attempted (initial or loopback alternate).
 * @property elapsedMs Milliseconds elapsed before the attempt completed or failed.
 * @property error Human-readable error summary when `status` is null, otherwise null.
 */
export interface HttpProbeResult {
  readonly status: number | null;
  readonly url: string;
  readonly elapsedMs: number;
  readonly error: string | null;
}

/**
 * Format an unknown fetch error into a compact diagnostic string including any
 * nested Node/undici socket error code (e.g. `ECONNREFUSED`, `ECONNRESET`).
 *
 * @param err The caught exception thrown by `fetch`.
 * @returns Short diagnostic string naming the error type, code, and message.
 */
function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  const causeCode =
    cause !== null && typeof cause === "object" && "code" in cause && typeof (cause as { code?: unknown }).code === "string"
      ? (cause as { code: string }).code
      : null;
  const causeMsg = cause instanceof Error ? cause.message : null;
  const parts = [err.name || "Error"];
  if (causeCode !== null) parts.push(causeCode);
  else if (causeMsg !== null && causeMsg !== err.message) parts.push(causeMsg);
  else if (err.message) parts.push(err.message);
  return parts.join(": ");
}

/**
 * Probe `url` over HTTP and return its status or detailed failure diagnostics.
 *
 * A status of 500 or higher still counts as an answer. When the host is
 * `localhost` or `127.0.0.1` and the first attempt fails, the alternate loopback
 * host is tried on the same port and path.
 *
 * @param url The manifest's `app_url` to probe.
 * @param timeoutMs Per-attempt HTTP timeout in milliseconds (defaults to 5000).
 * @returns Structured probe result with status (or null), URL, elapsed ms, and error detail.
 */
export async function httpProbe(url: string, timeoutMs = 5000): Promise<HttpProbeResult> {
  const once = async (target: string, limitMs: number): Promise<HttpProbeResult> => {
    const t0 = Date.now();
    try {
      const r = await fetch(target, { redirect: "manual", signal: AbortSignal.timeout(Math.max(100, limitMs)) });
      return { status: r.status, url: target, elapsedMs: Date.now() - t0, error: null };
    } catch (err) {
      return { status: null, url: target, elapsedMs: Date.now() - t0, error: describeFetchError(err) };
    }
  };
  const first = await once(url, timeoutMs);
  if (first.status !== null) return first;
  const alt = loopbackAlternate(url);
  if (alt === null) return first;
  const second = await once(alt, timeoutMs);
  if (second.status !== null) return second;
  return {
    status: null,
    url: first.url,
    elapsedMs: first.elapsedMs,
    error: `${first.error ?? "no response"} (${first.elapsedMs}ms); alternate ${second.url}: ${second.error ?? "no response"} (${second.elapsedMs}ms)`,
  };
}

/**
 * The HTTP status at `url`, or null when nothing accepted the connection.
 *
 * A status of 500 or higher still counts: a process is listening and the page
 * failed. Null is the only "did not answer". When the host is localhost or
 * 127.0.0.1 and the first attempt throws, the other host is tried on the same
 * port and path.
 *
 * @param url The manifest's app_url, or the same URL with the other loopback host.
 * @returns HTTP status code or null when unreachable.
 */
export async function httpStatus(url: string): Promise<number | null> {
  const res = await httpProbe(url);
  return res.status;
}

/**
 * Quote a string for a single-quoted bash word. A quote inside the command
 * is closed, inserted, and reopened, which is the POSIX form that needs no
 * backslash rules.
 *
 * command: one shell command from the sandbox manifest.
 */
function shellSingleQuote(command: string): string {
  return `'${command.replace(/'/g, `'"'"'`)}'`;
}

/**
 * The command the runner's supervisor starts, rebuilt from the repository
 * root after every file change.
 *
 * build: the manifest's commands.build, or null when the app has no build step.
 * run: the manifest's commands.run, the process that listens.
 *
 * Each half runs in its own shell that starts at the workspace. A `cd` inside
 * the build cannot leave the server in that directory.
 */
export function hostAppCommand(build: string | null, run: string): string {
  if (build === null || build.trim() === "") return run;
  return `bash -c ${shellSingleQuote(build)} && bash -c ${shellSingleQuote(run)}`;
}

/**
 * Whether the seed's effect can come from the command cache. With a service
 * declared, the seed's effect is rows in containers every trial and every
 * start throws away, so it always runs.
 *
 * @param m - The sandbox manifest.
 */
export function seedIsCacheable(m: SandboxManifest): boolean {
  return m.services.length === 0;
}

/** Stages a trial can be told to stop after with `--until`, in the order they run. */
export const UNTIL_STAGES = ["install", "build", "seed", "run", "sign_in", "probes", "test"] as const;

/** A stage `--until` accepts. */
export type UntilStage = (typeof UNTIL_STAGES)[number];

/**
 * What to say about an `--until` value that is not a stage: the nearest stage
 * by spelling (`signin`, `tests`, `probe`), or the flag that does the thing
 * when it is the walkthrough, which is chosen with `--stage`.
 */
export function untilProblem(value: string): string {
  const all = `--until takes one of: ${UNTIL_STAGES.join(", ")}`;
  const v = value.trim().toLowerCase().replace(/[-\s]/g, "_");
  if (v === "walkthrough" || v === "walk") return `${all}. The walkthrough is its own stage: use --stage walkthrough.`;
  const near = [...UNTIL_STAGES]
    .map((s) => ({ s, d: editDistance(v, s) }))
    .sort((a, b) => a.d - b.d)[0];
  return near !== undefined && near.d <= Math.max(2, Math.floor(near.s.length / 3)) ? `${all}. Did you mean --until ${near.s}?` : all;
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = row[j] ?? 0;
      row[j] = Math.min(cur + 1, (row[j - 1] ?? 0) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length] ?? 0;
}

/**
 * Run a candidate manifest and measure the tier it reaches.
 *
 * Every stage that can run does: a failed install stops the trial, because
 * nothing after it can be trusted, but a failed build still lets the seed and
 * the tests run (the app is not started), and a failed seed still lets the
 * app start and the tests run. Each stage that ran after a failure names it
 * in `after_failed`. A failed command is tried once more without the tracer,
 * and every span of the trial is timed in `phases`.
 *
 * @param opts.manifestPath - The candidate manifest.
 * @param opts.workspace - The checkout the commands run in.
 * @param opts.out - Where `trial.json` is written; screenshots and sign-in evidence go beside it.
 * @param opts.secretBlob - FACTORY_SANDBOX_ENV.
 * @param opts.fakeKeys - Names marked to fake; null skips the stand-in check.
 * @param opts.appWaitMs - How long to wait for the app to answer.
 * @param opts.screenshot - Takes a screenshot of a URL into a file; tests inject one.
 * @param opts.traceReads - A test's stand-in for the tracer.
 * @param opts.until - Stop after this stage; tests, the control and coverage are skipped.
 * @param opts.beforeStep - Test seam: called before each recipe step runs.
 * @param opts.cache - False to run without the command cache.
 * @param opts.look - Test seam: what the runner sees when it looks at a page after a failed sign-in.
 * @param opts.log - Where progress lines go.
 * @returns The report, also written to `opts.out`.
 */
export async function trialSandbox(opts: {
  readonly manifestPath: string;
  readonly workspace: string;
  readonly out: string;
  readonly secretBlob?: string;
  /** Names marked to fake. Null skips the stand-in check, for a trial that has no decisions yet. */
  readonly fakeKeys?: readonly string[] | null;
  readonly appWaitMs?: number;
  readonly screenshot?: (url: string, file: string, storage?: string | null) => boolean;
  /**
   * Which workspace files a command read, when the test already knows.
   * Undefined lets the trial trace the process; with no tracer nothing is skipped.
   */
  readonly traceReads?: (step: CachedStep, command: string, workspace: string) => readonly string[] | null;
  readonly until?: UntilStage;
  readonly beforeStep?: (step: StepName, workspace: string) => void;
  readonly cache?: boolean;
  readonly look?: typeof lookAtPages;
  readonly log?: (line: string) => void;
}): Promise<TrialReport> {
  const tStart = Date.now();
  const log = opts.log ?? ((l: string) => process.stdout.write(`${l}\n`));
  mkdirSync(dirname(opts.out), { recursive: true });
  const loaded = loadManifestAt(opts.manifestPath);
  if (loaded.kind !== "ok") {
    const why = loaded.kind === "missing" ? "the candidate manifest was not written" : `the candidate manifest is invalid: ${loaded.errors.join("; ")}`;
    const report: TrialReport = {
      schema: "sandbox-trial/1", claimed: "static", reached: "static", steps: [], app_url: null,
      app_status: null, screenshot: null, summary: why,
    };
    writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`);
    return report;
  }
  const m = loaded.manifest;
  const outDir = dirname(opts.out);
  const signInDir = join(outDir, "sign-in");

  const tRead = Date.now();
  const ways = waysOf(m);
  // The first way with a web address: the one the screenshot, the sign-in and the probes use.
  const webAddress = m.app_url ?? ways.find((w) => w.address !== null)?.address ?? null;
  const { env, missing } = sandboxEnv(m, opts.secretBlob);
  // The sign-in helper reads where to open pages and where to leave evidence from these.
  const runEnv: Record<string, string> = { ...shellBase(), ...env, BSF_SIGN_IN_DIR: signInDir, ...(webAddress === null ? {} : { BSF_APP_URL: webAddress }) };
  const problems = bootProblems(m, opts.workspace, parseDotenv(opts.secretBlob ?? ""), opts.fakeKeys ?? null);
  excludeFromGit(opts.workspace, ".factory/sandbox/command-cache/");
  // Every value the sandbox's secrets hold, so a command's own echo of one
  // never reaches the trial report the agent reads next.
  const secretValues = secretValuesOf(m, env, opts.secretBlob);
  const runner = new StepRunner(opts.workspace, runEnv, (l) => log(`trial ${l}`), opts.traceReads, 30 * 60 * 1000, opts.cache ?? true, m.download_caches ?? [], secretValues);
  runner.mark("read the recipe and check it", tRead);

  // Static recipe problems (thinner tests, missing NEXT_PUBLIC names) used
  // to mark install failed and still start `commands.run`. The writer then
  // spent the next round "fixing" `next start` with no `.next`, or
  // `python -m uvicorn` with no packages, while the real miss sat in the
  // install tail. Skip the listen when install never ran.
  const skippedInstall = missing.length > 0 || problems.length > 0;

  let steps: StepOutcome[] = [];
  let appStatus: number | null = null;
  let shot: string | null = null;
  let signIn: { ok: boolean; detail: string; diagnosis?: readonly PageLook[] } | undefined;
  let probes: readonly ProbeOutcome[] | undefined;
  let heard = false;
  let wayOutcomes: WayOutcome[] = [];
  let stopped = false;
  let checks: CheckOutcome[] = [];

  /**
   * Whether `--until` names this stage, which then ends the trial.
   *
   * stage: the stage that just finished.
   */
  const stopAfter = (stage: UntilStage): boolean => {
    if (opts.until === stage) stopped = true;
    return stopped;
  };

  /**
   * Start every declared service, replacing any container left from before.
   *
   * record: whether a failure is recorded as a failed install step.
   * Returns true when every service is ready.
   */
  const startServices = async (record: boolean): Promise<boolean> => {
    let all = true;
    for (const svc of m.services) {
      clearContainer(`bsf-${svc.name}`);
      const r = await runServiceContainer(svc, dockerRunArgs(svc), log);
      const up = r.ok && (await waitForServiceReady(svc, 90_000));
      if (!up) {
        all = false;
        if (record) {
          steps.push({ step: "install", command: `docker run ${svc.image}`, ok: false, exit: r.status, seconds: 0,
            tail: tailOf(`${r.text}\n${svc.name} did not open port ${svc.port}${r.note === null ? "" : `\n${r.note}`}`) });
        }
      }
    }
    return all;
  };

  /**
   * One pass over the recipe: services, commands, the listen, the suite, the control and the checks.
   */
  const pass = async (): Promise<void> => {
    if (skippedInstall) {
      steps.push({
        step: "install", command: null, ok: false, exit: null, seconds: 0,
        tail: missing.length > 0 ? `values not set: ${missing.join(", ")}` : problems.join("\n"),
      });
      return;
    }
    if (m.services.length > 0 && !(await runner.time("services", () => startServices(true)))) return;
    if ((m.stubs ?? []).length > 0) {
      const stubDir = join(outDir, "stubs");
      const started = await runner.time("stubs", async () => {
        try {
          const interception = applyInterception(stubDir, m.stubs ?? [], log);
          if (interception !== null) Object.assign(runEnv, interception.env);
          await startStubs(m.stubs ?? [], opts.workspace, runEnv, join(stubDir, "logs"), log);
          return true;
        } catch (e) {
          steps.push({ step: "install", command: "start the stubs", ok: false, exit: null, seconds: 0, tail: (e as Error).message });
          return false;
        }
      });
      if (!started) return;
    }

    const failed: StepName[] = [];
    const step = async (name: StepName, command: string | null, cacheable: boolean, beforeRetry?: () => Promise<void>): Promise<boolean> => {
      opts.beforeStep?.(name, opts.workspace);
      const outcome = await runner.run(name, command, {
        cacheable, retry: true, afterFailed: failed, ...(beforeRetry === undefined ? {} : { beforeRetry }),
      });
      steps.push(outcome);
      if (!outcome.ok) failed.push(name);
      return outcome.ok;
    };

    // Nothing after a failed install can be trusted.
    if (!(await step("install", m.commands.install, true))) return;
    if (stopAfter("install")) return;
    const built = await step("build", m.commands.build, true);
    if (stopAfter("build")) return;
    // The seed (migrations and records) runs before the tests, as the setup
    // hook of Heroku CI's test-setup does, because a suite that talks to the
    // database needs its tables. Its effect is rows in containers every trial
    // throws away, so with a service declared it is never skipped, and a
    // second attempt starts from empty containers.
    // warm_up is the once-per-sandbox half (migrations, buckets): it runs
    // before the seed, and never again on the same data.
    // Not retried: a second attempt would run it twice on the same data. It is
    // recorded as part of the seed stage, which it is.
    if (m.commands.warm_up) {
      opts.beforeStep?.("seed", opts.workspace);
      const warmed = await runner.run("seed", m.commands.warm_up, { cacheable: false, retry: false, afterFailed: failed });
      steps.push(warmed);
      if (!warmed.ok) failed.push("seed");
    }
    if (m.commands.seed) {
      await step(
        "seed",
        m.commands.seed,
        seedIsCacheable(m),
        m.services.length > 0 ? async () => { await runner.time("services (recreated before the second seed)", () => startServices(false)); } : undefined,
      );
    }
    if (stopAfter("seed")) return;
    // A recipe with a process and a URL is heard after the seed and before
    // the suite. A failed build means there is nothing to serve, so the app
    // is not started; a failed seed still lets it start.
    if (built && m.use !== undefined && ways.length > 0) {
      await hearWays(failed);
      runner.invalidateSnapshot();
    } else if (built && m.commands.run !== null && (m.app_url ?? null) !== null) {
      await hear(failed);
      runner.invalidateSnapshot();
    }
    if (stopped || stopAfter("run") || stopAfter("sign_in") || stopAfter("probes")) return;
    await step("test", m.commands.test, true);
    if (stopAfter("test")) return;
    // A command can pass without exercising anything — guarded on a file the
    // repo does not have, or an echo. The same build and test are run once
    // more in an empty directory: if they pass there too, they are not
    // building or testing this repo, whatever the manifest says. Language
    // blind: it asks only whether the commands depend on the code.
    const real = [m.commands.build, m.commands.test].filter((c): c is string => c !== null);
    if (real.length > 0 && steps.every((s) => s.ok)) {
      const t0 = Date.now();
      const empty = mkdtempSync(join(tmpdir(), "bsf-control-"));
      const passedEmpty = real.every((c) => spawnSync("bash", ["-c", c], { cwd: empty, env: runEnv, encoding: "utf8", timeout: 10 * 60 * 1000 }).status === 0);
      runner.mark("empty-directory control", t0);
      steps.push({
        step: "control", command: real.join(" && "), ok: !passedEmpty, exit: null,
        seconds: Math.round((Date.now() - t0) / 1000),
        tail: passedEmpty
          ? "the build and test commands also pass in an empty directory, so they do not build or test this repo"
          : "the build and test commands fail in an empty directory: they depend on this repo's code",
      });
    }
    if (steps.every((s) => s.ok)) checks = await runChecks();
  };

  /**
   * The checks the gates will run, run here first: a coverage command that
   * writes no report, or a checker that writes no SARIF, would make every
   * gate after setup fail. Whatever fails here is dropped at freeze.
   */
  const runChecks = async (): Promise<CheckOutcome[]> => {
    const found: CheckOutcome[] = [];
    if (m.commands.coverage != null && m.commands.coverage.trim() !== "") {
      const report = m.coverage_report;
      if (report === undefined) {
        found.push({ kind: "coverage", name: "coverage", ok: false, detail: "commands.coverage is set but coverage_report says nowhere to read it" });
      } else {
        // The test run just ran against the seeded data, and a test that
        // changes rows (sends a draft, closes an invoice) leaves it different
        // for the coverage run, which runs the suite again. Seed again so
        // both runs start from the same data.
        const reseedErr: string | null = null;
        if (m.commands.seed) {
          log(`trial seed again, before coverage: ${m.commands.seed}`);
          const reseed = plainRun(runner, "seed again, before coverage", m.commands.seed, opts.workspace, runEnv, 10 * 60 * 1000, secretValues);
          if (reseed.status !== 0) {
            // The data the first seed loaded is still there; coverage runs
            // against it rather than failing on a seed that is not safe to
            // repeat. The recipe is told to move the once-only part to warm_up.
            log(`the seed could not run a second time (exit ${String(reseed.status)}), so coverage uses the data the first seed loaded. ` +
              `Move what must run only once (migrations, creating a bucket) to commands.warm_up. ${tailOf(reseed.output)}`);
          }
        }
        if (reseedErr !== null) {
          found.push({ kind: "coverage", name: "coverage", ok: false, detail: reseedErr });
        } else {
          log(`trial coverage: ${m.commands.coverage}`);
          const r = plainRun(runner, "coverage", m.commands.coverage, opts.workspace, runEnv, 30 * 60 * 1000, secretValues);
          const numbers = readCoverage(opts.workspace, report);
          const files = numbers === null ? 0 : Object.keys(numbers.by_file).length;
          found.push({
            kind: "coverage", name: "coverage", ok: r.status === 0 && files > 0,
            detail: r.status !== 0
              ? `exit ${String(r.status)}: ${tailOf(r.output)}`
              : files === 0
                ? `no ${report.format} report with any file in it at ${report.path}`
                : `${report.format} report at ${report.path}: ${files} file(s), ${numbers?.total_pct ?? 0}% of lines`,
            ...(r.status === 0 && files > 0 && numbers !== null ? { total_pct: numbers.total_pct } : {}),
          });
        }
      }
    }
    for (const check of m.static_checks ?? []) {
      log(`trial static check ${check.name}: ${check.command}`);
      const r = await runner.time(`static check ${check.name}`, () => runSarifCheck(opts.workspace, check, runEnv, secretValues));
      const n = Object.values(r.counts).reduce((a, f) => a + Object.values(f).reduce((x, y) => x + y, 0), 0);
      found.push({
        kind: "static", name: check.name, ok: !r.unavailable,
        detail: r.unavailable ? r.detail : `SARIF at ${check.sarif}: ${n} finding(s) across ${Object.keys(r.counts).length} rule(s)`,
      });
    }
    return found;
  };

  /**
   * With a web address answering: screenshot it, mint the session, run the
   * probes. Returns false when `--until` ends the trial at one of these.
   *
   * address: where the app answers.
   */
  async function inspect(address: string, screenshotRequired = true): Promise<boolean> {
    const file = join(outDir, "screenshot.png");
    const took = await runner.time("screenshot", () => (opts.screenshot ?? defaultScreenshot)(address, file));
    steps.push({ step: "screenshot", command: null, ok: took || !screenshotRequired, exit: null, seconds: 0,
      tail: took ? file : screenshotRequired ? "the screenshot could not be taken" : "no screenshot was taken; this way is proved some other way" });
    if (took) shot = file;
    if (opts.until === "run") return false;
    let cookies: readonly SessionCookie[] = [];
    if (m.sign_in !== undefined) {
      log(`trial sign_in: ${m.sign_in.command}`);
      mkdirSync(signInDir, { recursive: true });
      const minted = await runner.time("sign-in", () => mintSession(m, opts.workspace, runEnv));
      signIn = { ok: minted.ok, detail: minted.detail };
      cookies = minted.cookies;
      log(`  ${minted.detail}`);
      if (!minted.ok) {
        const printed = minted.printed ?? [];
        signIn = { ...signIn, diagnosis: await runner.time("look at the pages after a failed sign-in", () => (opts.look ?? lookAtPages)({ appUrl: address, paths: signedInPaths(m), cookies: printed, dir: signInDir, screenshot: opts.screenshot ?? defaultScreenshot })) };
      }
    }
    if (opts.until === "sign_in") return false;
    if ((m.dependencies ?? []).length > 0) {
      probes = await runner.time("probes", () => runProbes(m, address, cookies));
      for (const p of probes) log(`  probe ${p.dependency}: ${p.ok ? (p.status ?? "ok") : "failed"}: ${p.detail}`);
      // A session that was minted but not accepted: look at what the signed-in pages showed.
      const refused = probes.filter((p) => p.signed_in && !p.ok);
      if (signIn?.ok === true && refused.length > 0) {
        const paths = refused.map((p) => p.path).filter((p) => p.startsWith("/"));
        signIn = { ...signIn, diagnosis: await runner.time("look at the pages a signed-in probe was refused", () => (opts.look ?? lookAtPages)({ appUrl: address, paths, cookies, dir: signInDir, screenshot: opts.screenshot ?? defaultScreenshot })) };
      }
    }
    return true;
  }

  /**
   * Start every way that needs starting, wait for each to be ready, and
   * record each one. A way with an address is ready when it answers under
   * 500; a way with a `ready_when` command is ready when that exits 0; a way
   * with neither is ready at once. A web way that answered is looked at like
   * a web app. Every process started here is stopped before the suite.
   *
   * failedBefore: steps that had already failed, recorded on the run step.
   */
  async function hearWays(failedBefore: readonly StepName[]): Promise<void> {
    if (heard) return;
    heard = true;
    const t0 = Date.now();
    const started: { child: ReturnType<typeof spawn>; output: () => string }[] = [];
    try {
      const deadline = t0 + (opts.appWaitMs ?? 180_000);
      const waiting = ways.map(async (w): Promise<WayOutcome & { child: ReturnType<typeof spawn> | null }> => {
        let child: ReturnType<typeof spawn> | null = null;
        let out = "";
        if (w.start !== null && w.start.trim() !== "") {
          log(`trial start ${w.name}: ${w.start}`);
          child = spawn("bash", ["-c", w.start], { cwd: opts.workspace, env: runEnv, detached: process.platform !== "win32" });
          child.stdout?.on("data", (d: Buffer) => { out += d.toString(); });
          child.stderr?.on("data", (d: Buffer) => { out += d.toString(); });
          started.push({ child, output: () => out });
        }
        let status: number | null = null;
        let note = "";
        for (;;) {
          let ready = false;
          if (w.ready_when !== null && w.ready_when.trim() !== "") {
            const r = spawnSync("bash", ["-c", w.ready_when], { cwd: opts.workspace, env: runEnv, encoding: "utf8", timeout: 60_000 });
            ready = r.status === 0;
            note = ready ? "its ready check passed" : `its ready check did not pass (exit ${String(r.status)})`;
            if (w.address !== null) {
              const p = await httpProbe(w.address, 5000);
              status = p.status;
            }
          } else if (w.address !== null) {
            const p = await httpProbe(w.address, Math.min(5000, Math.max(250, deadline - Date.now())));
            status = p.status;
            ready = status !== null && status < 500;
            note = status === null ? `${w.address} did not answer${p.error ? ` (last probe: ${p.error})` : ""}` : `${w.address} answered ${String(status)}`;
          } else {
            ready = true;
            note = "nothing to wait for";
          }
          if (ready) return { name: w.name, ready: true, detail: note, ...(w.address === null ? {} : { status }), child };
          if (Date.now() >= deadline || (child !== null && child.exitCode !== null)) {
            return { name: w.name, ready: false, detail: child !== null && child.exitCode !== null ? `it stopped (exit ${String(child.exitCode)}); ${note}` : note, ...(w.address === null ? {} : { status }), child };
          }
          await new Promise((res) => setTimeout(res, Math.min(2000, Math.max(100, deadline - Date.now()))));
        }
      });
      const done = await Promise.all(waiting);
      runner.mark("run (waiting for each way to be ready)", t0);
      wayOutcomes = done.map(({ child: _c, ...o }) => o);
      const any = wayOutcomes.some((o) => o.ready);
      const startedCmds = ways.filter((w) => w.start !== null && w.start.trim() !== "");
      if (startedCmds.length > 0 || wayOutcomes.some((o) => !o.ready)) {
        steps.push({ step: "run", command: startedCmds.map((w) => w.start).join(" && ") || null, ok: any, exit: null,
          seconds: Math.round((Date.now() - t0) / 1000),
          tail: tailOf(redactValues(`${started.map((x) => x.output()).join("\n")}\n${wayOutcomes.map((o) => `${o.name}: ${o.ready ? "ready" : "not ready"}; ${o.detail}`).join("\n")}`, secretValues)),
          ...(failedBefore.length > 0 ? { after_failed: [...failedBefore] } : {}) });
      }
      const firstWeb = ways.findIndex((w, i) => w.address !== null && wayOutcomes[i]?.ready === true);
      if (any && firstWeb < 0 && (m.dependencies ?? []).length > 0 && opts.until !== "run" && opts.until !== "sign_in") {
        // Nothing has a web address: only probes that name a local service address can run.
        probes = await runner.time("probes", () => runProbes(m, "", []));
        for (const p of probes) log(`  probe ${p.dependency}: ${p.ok ? (p.status ?? "ok") : "failed"}: ${p.detail}`);
      }
      if (!any || firstWeb < 0) return;
      const web = ways[firstWeb] as (typeof ways)[number];
      appStatus = wayOutcomes[firstWeb]?.status ?? null;
      await inspect(web.address as string, web.needsScreenshot);
    } finally {
      for (const x of started) stopChild(x.child);
    }
  }

  /**
   * Start the app, wait for it to answer, screenshot it, mint the session,
   * run the probes, then stop it so a suite that binds the same port can start.
   *
   * failedBefore: steps that had already failed, recorded on the run step.
   */
  async function hear(failedBefore: readonly StepName[]): Promise<void> {
    const address = m.app_url ?? null;
    if (heard || m.commands.run === null || address === null) return;
    heard = true;
    log(`trial run: ${m.commands.run}`);
    const child = spawn("bash", ["-c", m.commands.run], {
      cwd: opts.workspace,
      env: runEnv,
      // On Windows a detached process leaves a pid that taskkill cannot see,
      // and the server keeps the port. The Unix process group still needs it.
      detached: process.platform !== "win32",
    });
    let output = "";
    child.stdout?.on("data", (d: Buffer) => { output += d.toString(); });
    child.stderr?.on("data", (d: Buffer) => { output += d.toString(); });
    try {
      const t0 = Date.now();
      const deadline = t0 + (opts.appWaitMs ?? 180_000);
      let lastProbe: HttpProbeResult | null = null;
      while (Date.now() < deadline) {
        const remaining = Math.max(250, deadline - Date.now());
        lastProbe = await httpProbe(address, Math.min(5000, remaining));
        appStatus = lastProbe.status;
        if (appStatus !== null) break;
        if (child.exitCode !== null) break;
        const sleepMs = Math.min(2000, deadline - Date.now());
        if (sleepMs <= 0) break;
        await new Promise((res) => setTimeout(res, sleepMs));
      }
      runner.mark("run (waiting for the app to answer)", t0);
      const answered = appStatus !== null;
      const probeDetail = lastProbe?.error ? ` (last probe: ${lastProbe.error})` : "";
      const listenNote = answered ? `the app answered ${appStatus}` : `${address} did not answer${probeDetail}`;
      steps.push({ step: "run", command: m.commands.run, ok: answered, exit: child.exitCode,
        seconds: Math.round((Date.now() - t0) / 1000),
        tail: tailOf(redactValues(`${output}\n${listenNote}`, secretValues)),
        ...(failedBefore.length > 0 ? { after_failed: [...failedBefore] } : {}) });
      if (!answered) return;
      if (!(await inspect(address))) return;
    } finally {
      // Stop the process before the suite. A test that binds the same port
      // can then start. The answer above is already recorded.
      stopChild(child);
    }
  }

  await pass();

  // Heal in the same trial: a step failed, or the app did not answer, after
  // an earlier step's effect was restored rather than run. The restore is
  // the first suspect, so those steps run for real and the rest once more.
  const restoredSteps = [...runner.restored];
  const brokeAfterRestore =
    restoredSteps.length > 0 &&
    !skippedInstall &&
    (steps.some((s) => !s.ok && s.step !== "control" && s.step !== "screenshot") || (heard && (m.use !== undefined ? !wayOutcomes.some((o) => o.ready) : appStatus === null)));
  let healed: CachedStep[] = [];
  if (brokeAfterRestore) {
    // The restore whose files changed since is the suspect; running it for
    // real runs every step after it for real too. With none changed, every
    // restored step is suspect.
    const broken = runner.brokenRestores();
    healed = broken.length > 0 ? [broken[0] as CachedStep] : restoredSteps;
    log(`trial: something failed after ${healed.join(", ")} came from the cache; running ${healed.length === 1 ? "it" : "them"} for real and trying again`);
    runner.forceReal(healed);
    steps = [];
    appStatus = null;
    shot = null;
    signIn = undefined;
    probes = undefined;
    wayOutcomes = [];
    heard = false;
    stopped = false;
    checks = [];
    await pass();
  }

  const tReport = Date.now();
  const listenBlocked =
    skippedInstall ||
    steps.some((s) => !s.ok && (s.step === "install" || s.step === "build"));
  const url = webAddress;
  // Declared but never reached, because the app did not answer: not proven.
  // Skip this when install never ran or already failed, or the trial was
  // told to stop before: those sentences made the writer chase a dead server.
  const stoppedEarly = opts.until !== undefined && UNTIL_STAGES.indexOf(opts.until) < UNTIL_STAGES.indexOf("sign_in");
  if (!listenBlocked && !stoppedEarly && m.sign_in !== undefined && signIn === undefined) signIn = { ok: false, detail: "the app did not answer, so no session was minted" };
  if (!listenBlocked && !stoppedEarly && opts.until !== "sign_in" && probes === undefined && (m.dependencies ?? []).length > 0) {
    probes = (m.dependencies ?? []).map((d) => ({ dependency: d.name, path: d.probe?.url ?? d.probe?.path ?? "", signed_in: d.probe?.signed_in ?? false, ok: false, status: "failed" as const, detail: "the app did not answer, so nothing was probed" }));
  }

  // Names the app asked for go back to the screen.
  const named = namesFromBootLog(steps.map((s) => s.tail).join("\n"));

  // renders still needs a page under 500 plus a screenshot. A 500 means the
  // process answered and the page failed, which is not a rendered screen.
  // With a record that says how the product is used, the top level is reached
  // when at least one way is ready, and a screenshot is owed only by a ready
  // web way whose proof is one.
  const readyWays = ways.filter((_, i) => wayOutcomes[i]?.ready === true);
  const measured = m.use !== undefined
    ? reachedTier(steps, readyWays.length > 0, shot !== null || !readyWays.some((w) => w.address !== null && w.needsScreenshot))
    : reachedTier(steps, appStatus !== null && appStatus < 500, shot !== null);
  // A trial told to stop early never reports the claimed tier as reached,
  // so it cannot be recorded as a pass.
  const reached: Tier = opts.until === undefined ? measured : "static";
  const failedSteps = steps.filter((s) => !s.ok);
  const stopNote = opts.until === undefined ? "" : `stopped after ${opts.until} as asked (--until), measured ${measured} so far; `;
  const summaryBody =
    failedSteps.length === 0
      ? `${stopNote}reached ${reached}${reached === m.tier ? ", as claimed" : `; the manifest claimed ${m.tier}`}`
      : `${stopNote}reached ${reached}: ${failedSteps.map((s) => `${s.step} failed${s.command === null ? "" : ` (${s.command})`}${s.after_failed === undefined ? "" : ` after ${s.after_failed.join(", ")} failed`}`).join("; ")}`;
  const listen = !heard || url === null ? "" : listenSentence(appStatus, url);
  const summary = summaryBody + listen;
  const failedChecks = checks.filter((c) => !c.ok);
  const unproven = [
    ...(signIn !== undefined && !signIn.ok ? ["sign-in"] : []),
    ...(probes ?? []).filter((p) => !p.ok).map((p) => p.dependency),
  ];
  runner.mark("write the report", tReport);
  const wall = since(tStart);
  const attributed = runner.phases.reduce((n, p) => n + p.seconds, 0);
  const report: TrialReport = {
    schema: "sandbox-trial/1", claimed: m.tier, reached, steps, app_url: url, app_status: appStatus,
    screenshot: shot,
    summary:
      summary +
      (failedChecks.length === 0 ? "" : `; ${failedChecks.map((c) => `${c.name} check failed`).join(", ")}`) +
      (unproven.length === 0 ? "" : `; not proven: ${unproven.join(", ")}`),
    ...(checks.length === 0 ? {} : { checks }),
    ...(wayOutcomes.length === 0 ? {} : { ways: wayOutcomes }),
    ...(signIn === undefined ? {} : { sign_in: signIn }),
    ...(probes === undefined ? {} : { probes }),
    ...(named.missing.length === 0 ? {} : { return_to_screen: named.missing }),
    ...(named.rejected.length === 0 ? {} : { rejected_names: named.rejected }),
    phases: runner.phases,
    wall_seconds: wall,
    unattributed_seconds: Math.max(0, Math.round((wall - attributed) * 10) / 10),
    ...(runner.unstable.length === 0 ? {} : { unstable: [...runner.unstable] }),
    ...(healed.length === 0 ? {} : { healed }),
    ...(opts.until === undefined ? {} : { until: opts.until, measured_before_stop: measured }),
  };
  writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`);
  log(summary);
  for (const line of formatPhases(report)) log(line);
  return report;
}

/**
 * The phase table of a trial, one line per phase, then the total and what had no name.
 *
 * @param report - A trial report; older reports without phases print one line saying so.
 * @returns Lines ready to print.
 */
export function formatPhases(report: Pick<TrialReport, "phases" | "wall_seconds" | "unattributed_seconds">): string[] {
  if (report.phases === undefined) return ["this trial did not record its phases"];
  const width = Math.max(10, ...report.phases.map((p) => p.name.length));
  return [
    "where the trial's time went:",
    ...report.phases.map((p) => `  ${p.name.padEnd(width)}  ${p.seconds.toFixed(1).padStart(7)} s`),
    `  ${"total".padEnd(width)}  ${(report.wall_seconds ?? 0).toFixed(1).padStart(7)} s`,
    `  ${"not in any phase".padEnd(width)}  ${(report.unattributed_seconds ?? 0).toFixed(1).padStart(7)} s`,
  ];
}

/**
 * The paths a failed sign-in is diagnosed on: the app's own address, then each signed-in probe's path.
 *
 * @param m - The sandbox manifest.
 */
function signedInPaths(m: SandboxManifest): string[] {
  const paths = ["/"];
  for (const d of m.dependencies ?? []) {
    const p = d.probe?.path;
    if (p !== undefined && d.probe?.signed_in === true && !paths.includes(p)) paths.push(p);
  }
  return paths;
}

/**
 * Stop a command and the processes it started.
 *
 * On Windows the shell and the server are different processes, so the tree
 * has to be killed or the port stays taken. Elsewhere the process group is
 * enough.
 *
 * @param child - The shell the trial spawned for `commands.run`.
 */
function stopChild(child: ReturnType<typeof spawn>): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore" });
    return;
  }
  try { process.kill(-pid, "SIGTERM"); } catch { /* no process group */ }
  try { child.kill("SIGTERM"); } catch { /* already gone */ }
}

/**
 * Screenshot a URL with Playwright's own CLI, on a browser already on the
 * machine when there is one, and download Chromium only when there is none.
 *
 * @param url - The page to capture.
 * @param file - Where the PNG goes.
 * @param storage - A Playwright storage-state file to load first, or null.
 * @returns True when the file was written.
 */
export function defaultScreenshot(url: string, file: string, storage: string | null = null): boolean {
  const plan = screenshotPlan(findBrowser(), chromiumPresent(), url, file, storage);
  if (plan.install) {
    const install = spawnSync("npx", ["-y", "playwright@1", "install", "--with-deps", "chromium"], { stdio: "inherit" });
    if (install.status !== 0) return false;
  }
  const r = spawnSync("npx", ["-y", "playwright@1", ...plan.args], { stdio: "inherit" });
  return r.status === 0 && existsSync(file);
}

/** A browser already installed on this machine that Playwright can drive by channel. */
export interface FoundBrowser {
  readonly channel: "chrome" | "msedge";
  readonly path: string;
}

/**
 * Where a channel's browser is installed, by the paths Playwright itself
 * looks at for that channel. Nothing here names an app's stack.
 */
const CHANNEL_PATHS: Record<FoundBrowser["channel"], readonly string[]> = {
  chrome: ["/opt/google/chrome/chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"],
  msedge: ["/opt/microsoft/msedge/msedge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"],
};

/**
 * The first installed browser Playwright can use by channel.
 *
 * @param exists - Test seam for the file check.
 * @returns The browser, or null when none is installed.
 */
export function findBrowser(exists: (path: string) => boolean = existsSync): FoundBrowser | null {
  for (const channel of ["chrome", "msedge"] as const) {
    const path = CHANNEL_PATHS[channel].find((p) => exists(p));
    if (path !== undefined) return { channel, path };
  }
  return null;
}

/**
 * What the screenshot needs to run: whether to download Chromium first, and the CLI arguments.
 *
 * @param browser - An installed browser, or null.
 * @param chromiumCached - Whether Playwright's own Chromium is already downloaded.
 * @param url - The page.
 * @param file - The PNG.
 * @param storage - A storage-state file to load, or null.
 */
export function screenshotPlan(
  browser: FoundBrowser | null,
  chromiumCached: boolean,
  url: string,
  file: string,
  storage: string | null,
): { install: boolean; args: string[] } {
  const args = ["screenshot", "--full-page", "--wait-for-timeout", "2000"];
  if (browser !== null) args.push("--channel", browser.channel);
  if (storage !== null) args.push("--load-storage", storage);
  args.push(url, file);
  return { install: browser === null && !chromiumCached, args };
}

/**
 * Whether this machine already has the Chromium build the screenshot tool uses.
 *
 * The tool is the factory's, installed once per machine rather than again in
 * the middle of every trial. A repo's own browser, if it has one, is untouched.
 *
 * @returns True when a Chromium directory is already in the Playwright cache.
 */
function chromiumPresent(): boolean {
  const roots = [
    process.env["PLAYWRIGHT_BROWSERS_PATH"],
    join(homedir(), ".cache", "ms-playwright"),
    join(homedir(), "AppData", "Local", "ms-playwright"),
  ].filter((p): p is string => typeof p === "string" && p !== "");
  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      if (readdirSync(root).some((name) => name.startsWith("chromium"))) return true;
    } catch {
      /* an unreadable cache is the same as no browser */
    }
  }
  return false;
}

/* ========================================================================== *
 * Freeze: the manifest that lands, from the best measured round
 * ========================================================================== */

export interface Round {
  readonly candidate: string;
  readonly trial: string;
}

/**
 * Pick the round whose trial reached the highest tier (the latest one on a
 * tie, since later rounds had more to go on) and write its manifest with the
 * tier the trial measured. The agent's claim is replaced by what happened.
 */
export function freezeManifest(rounds: readonly Round[], now: string): {
  readonly manifest: Record<string, unknown>;
  readonly chosen: number;
} {
  let best: { i: number; tier: Tier; m: Record<string, unknown>; t: TrialReport } | null = null;
  const trials: TrialReport[] = [];
  rounds.forEach((r, i) => {
    let t: TrialReport;
    try { t = JSON.parse(readFileSync(r.trial, "utf8")) as TrialReport; } catch { return; }
    trials.push(t);
    const loaded = loadManifestAt(r.candidate);
    if (loaded.kind !== "ok") return;
    // The highest tier wins; at the same tier, the round that proved more of
    // the app; on a full tie, the later round, which had more to go on.
    if (
      best === null ||
      TIER_RANK[t.reached] > TIER_RANK[best.tier] ||
      (TIER_RANK[t.reached] === TIER_RANK[best.tier] && provenCount(t) >= provenCount(best.t))
    ) {
      best = { i, tier: t.reached, m: JSON.parse(readFileSync(r.candidate, "utf8")) as Record<string, unknown>, t };
    }
  });
  if (best === null) throw new Error("no round produced a valid candidate manifest");
  const b: { i: number; tier: Tier; m: Record<string, unknown>; t: TrialReport } = best;
  const agentEpisode = Array.isArray(b.m["episode"]) ? (b.m["episode"] as { attempt: number }[]) : [];
  const next = agentEpisode.reduce((n, e) => Math.max(n, e.attempt), 0) + 1;
  // A declared check the trial could not make work is not frozen: the gates
  // would fail every PR on it. It is recorded as dropped, with what happened.
  const kept: Record<string, unknown> = { ...b.m };
  const droppedChecks: { from: string; what: string; why: string }[] = [];
  for (const c of b.t.checks ?? []) {
    if (c.ok) continue;
    if (c.kind === "coverage") {
      const commands = { ...(kept["commands"] as Record<string, unknown>) };
      droppedChecks.push({ from: "trial", what: `commands.coverage: ${String(commands["coverage"])}`, why: c.detail });
      delete commands["coverage"];
      kept["commands"] = commands;
      delete kept["coverage_report"];
    } else {
      const list = (kept["static_checks"] as { name: string; command: string }[] | undefined) ?? [];
      const gone = list.find((x) => x.name === c.name);
      kept["static_checks"] = list.filter((x) => x.name !== c.name);
      droppedChecks.push({ from: "trial", what: `static check ${c.name}: ${gone?.command ?? ""}`, why: c.detail });
    }
  }
  if (Array.isArray(kept["static_checks"]) && (kept["static_checks"] as unknown[]).length === 0) delete kept["static_checks"];
  applyProof(kept, b.t, droppedChecks);
  if (droppedChecks.length > 0) {
    kept["dropped"] = [...((kept["dropped"] as unknown[] | undefined) ?? []), ...droppedChecks];
  }
  const manifest: Record<string, unknown> = {
    ...kept,
    tier: b.tier,
    tier_reason:
      b.tier === "renders" ? null : b.t.claimed === b.tier ? (b.m["tier_reason"] ?? b.t.summary) : `measured: ${b.t.summary}`,
    episode: [
      ...agentEpisode,
      ...trials.map((t, k) => ({
        attempt: next + k,
        tried: `trial of round ${k + 1}: ${t.steps.filter((s) => s.command !== null).map((s) => s.step).join(", ") || "nothing to run"}`,
        observed: t.summary,
        changed: null,
      })),
    ],
    frozen_at: now,
  };
  const v = validate("sandbox", manifest);
  if (!v.ok) throw new Error(`the frozen manifest is invalid: ${v.errors.map((e) => `${e.path} ${e.message}`).join("; ")}`);
  return { manifest, chosen: b.i };
}

/**
 * What the trial proved, written into the frozen manifest: each dependency
 * marked proven or not, every unproven one listed under not_exercised with
 * what happened, and a sign_in that minted nothing dropped, so no role is
 * told it can sign in when it cannot.
 */
export function applyProof(kept: Record<string, unknown>, t: TrialReport, dropped: { from: string; what: string; why: string }[]): void {
  const deps = (kept["dependencies"] as Dependency[] | undefined) ?? [];
  const caps = (kept["capabilities"] as { exercised: string[]; not_exercised: { what: string; paths?: string[]; why: string }[] } | undefined) ?? {
    exercised: [],
    not_exercised: [],
  };
  const notEx = [...caps.not_exercised];
  const listed = (what: string): boolean => notEx.some((n) => n.what.toLowerCase() === what.toLowerCase());
  const signInFailed = kept["sign_in"] !== undefined && t.sign_in?.ok !== true;
  if (signInFailed) {
    const si = kept["sign_in"] as { command: string };
    dropped.push({ from: "trial", what: `sign_in: ${si.command}`, why: t.sign_in?.detail ?? "it was not run" });
    delete kept["sign_in"];
    if (!listed("pages behind sign-in")) notEx.push({ what: "pages behind sign-in", why: `no session could be minted: ${t.sign_in?.detail ?? "not run"}` });
  }
  if (deps.length > 0) {
    kept["dependencies"] = deps.map((d) => {
      const p = (t.probes ?? []).find((x) => x.dependency === d.name);
      const proven = p?.ok === true && p?.status !== "inert";
      if (!proven && !listed(d.name)) notEx.push({ what: d.name, why: p?.detail ?? "not probed" });
      return { ...d, proven };
    });
  }
  // A capability claimed as exercised that its probe disproved is not exercised.
  const unproven = new Set(((kept["dependencies"] as Dependency[] | undefined) ?? []).filter((d) => d.proven !== true).map((d) => d.name.toLowerCase()));
  const exercised = caps.exercised.filter((e) => !unproven.has(e.toLowerCase()));
  if (deps.length > 0 || signInFailed) kept["capabilities"] = { exercised, not_exercised: notEx };
}

/* ------------------------------------------------------------- inadequacy */

/**
 * What a role writes when it answers a guardrail check `could_not_do`: the
 * sandbox did not have what the check needed. A role can now also fix what
 * it needs for its own run on the spot, with `bsf sandbox edit`, labelled
 * `sandbox_is_wrong` when every run would need the same fix — that in-run
 * edit is recorded beside the run, not here. This report is still how a
 * need gets carried into an amendment round when fixing it on the spot
 * either isn't enough (`needs_the_change`) or wasn't done.
 */
export interface InadequacyReport {
  readonly role: string;
  readonly needs: string;
  readonly paths: readonly string[];
  readonly why: string;
  /**
   * True only when what is missing is something the change itself adds (a
   * test runner, a new service): fixing it only makes sense once the change
   * merges. Anything main's sandbox already lacks can be fixed on the spot.
   */
  readonly needs_the_change?: boolean;
}

export function inadequacyProblems(r: unknown): readonly string[] {
  if (typeof r !== "object" || r === null) return ["the report is not an object"];
  const o = r as Record<string, unknown>;
  const out: string[] = [];
  for (const k of ["role", "needs", "why"]) {
    if (typeof o[k] !== "string" || (o[k]).trim() === "") out.push(`${k} is required`);
  }
  if (!Array.isArray(o["paths"]) || !(o["paths"] as unknown[]).every((p) => typeof p === "string")) out.push("paths is a list of file paths");
  if (o["needs_the_change"] !== undefined && typeof o["needs_the_change"] !== "boolean") out.push("needs_the_change is true or false");
  return out;
}

/** One amendment per need: the same need reported by every run must not start setup every time. */
export function inadequacyKey(r: InadequacyReport): string {
  const norm = `${r.needs.toLowerCase().replace(/\s+/g, " ").trim()}|${[...r.paths].sort().join(",")}`;
  return createHash("sha256").update(norm).digest("hex").slice(0, 16);
}

/* ------------------------------------------------------------- host access */

/**
 * The port the app is reached on when nothing else is using it. Which port a
 * run really uses is chosen by {@link planPorts} and recorded in the info file;
 * this is only where that choice starts.
 */
export const HOST_APP_PORT = 8787;

/** The environment for the agent's own shell: every service address rewritten to where the container reaches it. */
export const AGENT_ENV = ".factory/sandbox/.agent.env";

/**
 * Whether the sandbox needs the runner itself: services, or stubs answering
 * at a third party's own address. Then the app is run on the runner and the
 * role uses its host-access variant to reach it.
 */
/**
 * Whether the sandbox needs the runner itself: services, stubs answering at a
 * third party's own address, sign-in minting, or secret-backed test_mode
 * credentials. Running on the host keeps raw secrets strictly outside the
 * untrusted agent container's filesystem.
 *
 * @param m The validated sandbox manifest.
 * @returns True when the app should be served from the runner host.
 */
export function needsHost(m: SandboxManifest): boolean {
  // Services, intercepted stubs, sign-in minting, or secret-backed test_mode
  // variables all run on the runner host so raw secrets never enter the
  // untrusted agent container's filesystem.
  return (
    m.services.length > 0 ||
    (m.stubs ?? []).some((s) => (s.hosts ?? []).length > 0) ||
    m.sign_in !== undefined ||
    m.env.some((v) => v.secret !== undefined || v.kind === "test_mode")
  );
}

/**
 * Whether a role serves the app on the runner, where the browser runs too.
 *
 * With an open network (the "Open network for the app's browser" setting, on by default)
 * every app with a run command is served on the runner, so the browser that
 * drives it runs beside it, outside the agent's firewall, and reaches what
 * the app calls with no host list. Otherwise only what {@link needsHost}
 * says needs the runner goes there.
 *
 * @param m The validated sandbox manifest.
 * @param root The checkout whose factory.yaml is read.
 */
export function servesOnHost(m: SandboxManifest, root: string): boolean {
  if (needsHost(m)) return true;
  if (m.commands.run === null || m.commands.run.trim() === "") return false;
  let yaml: string | null = null;
  try {
    yaml = readFileSync(join(root, ".factory/definition/factory.yaml"), "utf8");
  } catch {
    yaml = null;
  }
  return sandboxSettings(yaml).openNetwork;
}

/**
 * The environment for the agent's own shell, as the agent's container sees it.
 *
 * It is an allow-list. It holds only the settings the repo's own manifest
 * declares (never a secret or `test_mode` value, which stay on the runner),
 * with `127.0.0.1:<service>` / `localhost:<service>` rewritten to
 * `host.docker.internal:<forward>`, plus the factory's own addresses.
 * Whatever the runner adds for itself (certificate settings for the app's
 * fake third parties, tool settings, the runner's folders) is left out: the
 * container is another machine, with its own files, and would not have them.
 *
 * @param m The validated sandbox manifest.
 * @param env Full resolved sandbox environment on the runner host.
 * @returns Container-safe environment map.
 */
export function agentEnv(m: SandboxManifest, env: Record<string, string>, plan?: PortPlan): Record<string, string> {
  const declared = new Set(m.env.map((v) => v.name));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(stripHostSecrets(m, env))) {
    if (declared.has(k)) out[k] = v;
  }
  const ports = plan ?? chosenPorts(m, new Set());
  ports.services.forEach((svc) => {
    const to = `host.docker.internal:${svc.agentPort}`;
    const re = new RegExp(`(127\\.0\\.0\\.1|localhost):${svc.port}(?![0-9])`, "g");
    for (const k of Object.keys(out)) out[k] = (out[k] ?? "").replace(re, to);
  });
  // Where the agent finds the factory's own endpoints. Read from here, never from a constant.
  out["BSF_CONTROL_URL"] = `http://host.docker.internal:${ports.control}`;
  out["BSF_BROWSER_PORT"] = String(ports.browser);
  if (ports.app !== null) out["BSF_APP_PORT"] = String(ports.app.agentPort);
  return out;
}

/** Where the app listens, from the manifest's address. Null when the sandbox has no app to serve. */
function appListenPort(m: SandboxManifest): number | null {
  const server = serverOf(m);
  if (server === null) return null;
  const target = new URL(server.address);
  return Number(target.port || (target.protocol === "https:" ? 443 : 80));
}

/** The ports for this manifest, given what else is listening on the runner. Throws the plain reason when they cannot be had. */
export function chosenPorts(m: SandboxManifest, busy: ReadonlySet<number>): PortPlan {
  const planned = planPorts({ appPort: appListenPort(m), services: m.services.map((s) => ({ name: s.name, port: s.port })), busy });
  if (!planned.ok) throw new Error(planned.message);
  return planned.plan;
}

/**
 * Bring the sandbox within the agent's reach. Each service is forwarded on
 * one of the agent's ports, and the agent's shell gets an environment that
 * points there. The app, if the manifest runs one, runs on the runner in the
 * closed environment and restarts whenever the workspace changes — the agent
 * edits the same files — so what it opens is always its latest change.
 */
export async function serveOnHost(opts: {
  readonly manifest: SandboxManifest;
  readonly workspace: string;
  readonly env: Record<string, string>;
  readonly infoFile: string;
  readonly log: (l: string) => void;
  /** The step runner for the first build; a test or `startSandbox`'s caller passes one. */
  readonly runner?: StepRunner;
  /** False to build without the command cache. */
  readonly cache?: boolean;
  /** Where the request log of the app's responses is written; defaults beside the app log. */
  readonly requestLog?: string;
}): Promise<{ url: string | null; services: readonly string[]; appExpected: boolean; failure: string | null }> {
  const m = opts.manifest;
  // One app per runner: an app or forward left from an earlier start would
  // keep the agent's ports, and the agent would be shown the old app.
  stopServing();
  // Everything written for the agent is checked: a path into the runner would be missing in its container.
  const visibleHere = [opts.workspace, dirname(opts.infoFile)];
  const writeInfo = (info: Record<string, unknown>): void => {
    assertAgentCanSee("The sandbox info file", stringValues(info, new Set(["log_tail", "error", "sign_in_problem"])), visibleHere);
    mkdirSync(dirname(opts.infoFile), { recursive: true });
    writeFileSync(opts.infoFile, `${JSON.stringify(info, null, 2)}\n`);
  };
  // Which pool ports the agent can reach are chosen now, from what is free.
  const busy = new Set<number>();
  for (const p of PORT_POOL) if (await portOpen(p)) busy.add(p);
  let plan: PortPlan;
  try {
    plan = chosenPorts(m, busy);
  } catch (e) {
    const message = (e as Error).message;
    opts.log(message);
    writeInfo({ url: null, services: [], env_file: AGENT_ENV, error: message });
    return { url: null, services: [], appExpected: serverOf(m) !== null, failure: message };
  }
  const forwards: string[] = [];
  plan.services.forEach((svc) => {
    if (!svc.direct) forward(svc.agentPort, svc.port);
    forwards.push(`${svc.name}: host.docker.internal:${svc.agentPort}`);
  });
  const forAgent = agentEnv(m, opts.env, plan);
  assertAgentCanSee("The agent's environment file", forAgent, visibleHere);
  writeFileSync(join(opts.workspace, AGENT_ENV), toEnvFile(forAgent), { mode: 0o600 });
  excludeFromGit(opts.workspace, AGENT_ENV);
  // Every value the sandbox's secrets hold, so a failed start's own log tail
  // — written into the agent's folder so it can read why — never carries one.
  const secretValues = secretValuesOf(m, opts.env);

  const logDir = join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-app");
  mkdirSync(logDir, { recursive: true });
  let url: string | null = null;
  let failure: string | null = null;
  let logTail: string | null = null;
  let sessionFile: string | null = null;
  let signInNote: string | null = null;
  let requestLog: string | null = null;
  const server = serverOf(m);
  if (server !== null) {
    const target = new URL(server.address);
    const appPort = Number(target.port || (target.protocol === "https:" ? 443 : 80));
    // An app whose run command serves a build (`next start`, a compiled
    // server) needs the build first, and again after every change. Each
    // half starts in the workspace, so a cd in the build cannot move the server.
    const command = hostAppCommand(m.commands.build, server.command);
    const appUrl = server.address;
    const run = server.command;
    const build = m.commands.build;
    opts.log(`running the app on the runner, rebuilt and restarted on every change: ${command}`);
    // The first build goes through the command cache, so the build the last
    // trial made is restored instead of made again. Later rebuilds, on file
    // changes, are the supervisor's as before.
    const runner = opts.runner ?? new StepRunner(opts.workspace, { ...shellBase(), ...opts.env }, opts.log, undefined, 30 * 60 * 1000, opts.cache ?? true, m.download_caches ?? [], secretValues);
    let firstOnly: string | null = null;
    let restoredBuild = false;
    let firstBuildFailed = false;
    if (build !== null && build.trim() !== "") {
      const built = await runner.run("build", build, { cacheable: true, retry: false });
      if (built.ok) {
        firstOnly = run;
        restoredBuild = built.restored === true;
      } else {
        firstBuildFailed = true;
        opts.log(`the first build failed; the supervisor will try it again and its output is in the app log:\n${built.tail}`);
      }
    }
    const out = openSync(join(logDir, "app.log"), "a");
    const launch = (first: string | null) =>
      launchApp({ command, workspace: opts.workspace, first, env: opts.env, out, appUrl, patient: build !== null && first === null, ...(firstBuildFailed ? { waitMs: FAILED_BUILD_WAIT_MS } : {}) });
    let launched = await launch(firstOnly);
    if (launched.status === null && restoredBuild) {
      // A restored build the app cannot serve: build for real once and try again.
      opts.log("the app did not answer on the restored build; building for real once and starting it again");
      if (launched.pid !== undefined) {
        try { process.kill(-launched.pid, "SIGTERM"); } catch { /* already gone */ }
      }
      runner.forceReal(["build"]);
      const rebuilt = await runner.run("build", build, { cacheable: true, retry: false });
      launched = await launch(rebuilt.ok ? run : null);
    }
    const status = launched.status;
    const lastProbe = launched.lastProbe;
    const supervisorExit = launched.supervisorExit;
    if (status === null) {
      const probeDetail = lastProbe?.error ? ` (last probe: ${lastProbe.error})` : "";
      failure =
        supervisorExit === 3
          ? "the app restarted itself in a loop (see the log tail)"
          : `the app did not answer at ${server.address}${probeDetail}`;
      opts.log(`${failure} (see ${logDir}/app.log)`);
      logTail = redactValues(tailOfFile(join(logDir, "app.log"), 200), secretValues);
      // The agent can only read its own folder, so the log goes there too.
      try {
        mkdirSync(dirname(opts.infoFile), { recursive: true });
        writeFileSync(join(dirname(opts.infoFile), "app.log"), logTail);
      } catch {
        /* the info file still carries the tail */
      }
    } else {
      // The app's port is the one the agent's browser uses: it goes through a
      // pass-through that records every response on the runner, where the
      // agent cannot write. The services keep the raw pipe.
      requestLog = opts.requestLog ?? join(logDir, "requests.jsonl");
      writeFileSync(requestLog, "");
      const reach = plan.app?.agentPort ?? appPort;
      // An app already on a pool port is reached there directly: no forwarder, so no request log.
      if (plan.app !== null && !plan.app.direct) {
        forwardHttp(reach, appPort, requestLog, join(dirname(opts.infoFile), "requests.jsonl"));
        // Wait briefly for the detached port-forwarder Node process to bind its port
        // before returning, so immediate callers (Playwright or tests) never hit ECONNREFUSED.
        const fwdDeadline = Date.now() + 5_000;
        while (Date.now() < fwdDeadline && !(await portOpen(reach))) {
          await new Promise((r) => setTimeout(r, 50));
        }
      } else {
        requestLog = null;
      }
      url = `${target.protocol}//host.docker.internal:${reach}${target.pathname}${target.search}`;
      opts.log(
        status >= 500
          ? `the app answered ${status} at ${server.address}; the agent reaches it at ${url}`
          : `the app answers at ${server.address}; the agent reaches it at ${url}`,
      );
      // A signed-in session, minted here in the sandbox's environment, so
      // the agent's browser never goes to the identity provider, whose
      // pages it cannot reach. Loaded with `playwright-cli state-load`.
      if (m.sign_in !== undefined) {
        const minted = mintSession(m, opts.workspace, { ...shellBase(), ...opts.env });
        if (minted.ok) {
          sessionFile = join(dirname(opts.infoFile), "session.json");
          mkdirSync(dirname(sessionFile), { recursive: true });
          // A throwaway user in a throwaway database: readable by the agent,
          // whose container may not run as this user.
          writeFileSync(sessionFile, `${JSON.stringify(storageState(minted.cookies, "host.docker.internal"), null, 2)}\n`);
          opts.log(`signed-in session ready: ${minted.detail}`);
        } else {
          signInNote = `no signed-in session: ${minted.detail}`;
          opts.log(signInNote);
        }
      }
    }
  }
  writeInfo({
    url,
    services: forwards,
    env_file: AGENT_ENV,
    ports: portsRecord(plan),
    restarts_on_change: url !== null,
    // The app's log lives on the runner, out of the agent's sight: it is read with this command.
    app_log_command: "bsf sandbox app-log --out FILE",
    ...(failure === null ? {} : { error: failure, log_tail: logTail }),
    session_file: sessionFile,
    // The copy of the request log the agent can read, refreshed while the app runs.
    request_log: requestLog === null ? null : join(dirname(opts.infoFile), "requests.jsonl"),
    ...(signInNote === null ? {} : { sign_in_problem: signInNote }),
  });
  return { url, services: forwards, appExpected: serverOf(m) !== null, failure };
}

/**
 * How long to wait for an app whose first build already failed. The supervisor
 * builds the same files again, so waiting for the usual build time only
 * repeats the failure (it cost eight minutes). A change to the files makes it
 * rebuild on its own, whoever waits.
 */
export const FAILED_BUILD_WAIT_MS = 20_000;

/**
 * Start the app's supervisor and wait for the app to answer.
 *
 * command: build then run. first: the command for the first start, or null
 * for build then run. env: added over the shell base, so settings given here
 * reach the app and every restart the supervisor makes on a file change.
 * patient: allow time for a build before the first answer.
 */
export async function launchApp(p: {
  readonly command: string;
  readonly workspace: string;
  readonly first: string | null;
  readonly env: Readonly<Record<string, string>>;
  readonly out: number;
  readonly appUrl: string;
  readonly patient: boolean;
  /** An exact wait instead of the usual one, for a start that cannot get better by waiting. */
  readonly waitMs?: number;
}): Promise<{ status: number | null; lastProbe: HttpProbeResult | null; supervisorExit: number | null; pid: number | undefined }> {
  const sup = spawn(process.execPath, ["--input-type=module", "-e", SUPERVISOR_SOURCE, p.command, p.workspace, ...(p.first === null ? [] : [p.first]), SUPERVISOR_MARK], {
    cwd: p.workspace, env: { ...shellBase(), ...p.env }, detached: true, stdio: ["ignore", p.out, p.out],
  });
  let supervisorExit: number | null = null;
  sup.on("exit", (code) => {
    supervisorExit = code ?? 1;
  });
  sup.unref();
  // Room for a build: a Next.js production build takes a minute or two. An
  // app with no build step, or whose build is already done, answers soon or is not going to.
  const deadline = Date.now() + (p.waitMs ?? (p.patient ? 480_000 : 120_000));
  let status: number | null = null;
  let lastProbe: HttpProbeResult | null = null;
  while (Date.now() < deadline) {
    lastProbe = await httpProbe(p.appUrl);
    status = lastProbe.status;
    // Any status, including 500, means a process accepted the connection.
    if (status !== null) break;
    // The supervisor gave up (a restart loop): waiting longer changes nothing.
    if (supervisorExit !== null) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return { status, lastProbe, supervisorExit, pid: sup.pid };
}

/** Stops only the app's supervisor (and with it the app); the forwards stay. */
export function stopApp(): void {
  spawnSync("pkill", ["-TERM", "-f", `${SUPERVISOR_MARK}$`]);
  spawnSync("sleep", ["0.5"]);
}

/** The last `lines` lines of a file, or "" when it cannot be read. */
export function tailOfFile(path: string, lines: number): string {
  try {
    return readFileSync(path, "utf8").split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

/**
 * The end of the app's log with every value of the sandbox's secrets replaced,
 * or null when there is no log. Values shorter than 6 characters are left:
 * replacing "true" or "3000" everywhere would hide the log, not a secret.
 */
export function appLogFor(path: string, sandboxEnv: string, lines: number): string | null {
  if (!existsSync(path)) return null;
  const text = tailOfFile(path, lines);
  let started: string[] = [];
  try {
    const parsed = JSON.parse(readFileSync(join(dirname(path), REDACT_FILE), "utf8")) as unknown;
    if (Array.isArray(parsed)) started = parsed.filter((v): v is string => typeof v === "string");
  } catch {
    // no list from sandbox start
  }
  return redactValues(text, [...Object.values(parseDotenv(sandboxEnv)), ...started]);
}

/**
 * Every secret value live in this sandbox: the blob's own values (so a name
 * no variable happens to use is still caught), plus the resolved value of
 * each secret-backed or `test_mode` variable. Passed to {@link redactValues}
 * so a process the runner starts on the agent's behalf — the recipe's own
 * commands, a restart, a trial — can never hand the agent a value back,
 * whatever name it was given under.
 *
 * @param m - the sandbox manifest.
 * @param env - the sandbox's resolved environment (secret values already filled in).
 * @param secretBlob - FACTORY_SANDBOX_ENV, when known.
 */
export function secretValuesOf(m: SandboxManifest, env: Readonly<Record<string, string>>, secretBlob?: string): string[] {
  return [
    ...Object.values(secretBlob === undefined ? {} : parseDotenv(secretBlob)),
    ...m.env
      .filter((v) => v.secret !== undefined || v.kind === "test_mode")
      .map((v) => env[v.name])
      .filter((v): v is string => v !== undefined),
  ];
}

/** The secret values the sandbox started with, read from the list `bsf sandbox start` wrote beside the app's log. */
export function startedSecretValues(logDir: string): string[] {
  try {
    const parsed = JSON.parse(readFileSync(join(logDir, REDACT_FILE), "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

const SUPERVISOR_MARK = "bsf-app-supervisor";
const FORWARD_MARK = "bsf-port-forward";

/**
 * Forward the app's port through the recording pass-through.
 *
 * listen: the port the agent reaches.
 * to: the app's own port on the runner.
 * logFile: the request log, on the runner.
 * mirror: a copy refreshed every few seconds where the agent can read it.
 */
/** Restore the browser address when an in-run repair starts an app that failed its first boot. */
export async function exposeRecoveredSandbox(infoFile: string, original: URL, logDir: string, browserAppPort: number): Promise<void> {
  if (!existsSync(infoFile)) return;
  const text = readFileSync(infoFile, "utf8");
  const info = JSON.parse(text) as Record<string, unknown>;
  if (typeof info["url"] === "string" || !PORT_POOL.includes(browserAppPort)) return;
  const originalPort = Number(original.port || (original.protocol === "https:" ? 443 : 80));
  let requests: string | null = null;
  if (browserAppPort !== originalPort) {
    const log = join(logDir, "requests.jsonl");
    requests = join(dirname(infoFile), "requests.jsonl");
    writeFileSync(log, "");
    forwardHttp(browserAppPort, originalPort, log, requests);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !(await portOpen(browserAppPort))) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  delete info["error"];
  delete info["log_tail"];
  const url = `${original.protocol}//host.docker.internal:${browserAppPort}${original.pathname}${original.search}`;
  writeFileSync(infoFile, `${JSON.stringify({ ...info, url, request_log: requests }, null, 2)}\n`);
}

function forwardHttp(listen: number, to: number, logFile: string, mirror: string): void {
  try { mkdirSync(dirname(mirror), { recursive: true }); } catch { /* the mirror is a convenience */ }
  spawn(process.execPath, ["--input-type=module", "-e", HTTP_FORWARD_SOURCE, String(listen), String(to), logFile, mirror, FORWARD_MARK], { detached: true, stdio: "ignore" }).unref();
}

/**
 * Forward a port as a raw TCP pipe.
 *
 * listen: the port the agent reaches.
 * to: the port on the runner.
 */
function forward(listen: number, to: number): void {
  spawn(process.execPath, ["--input-type=module", "-e", FORWARD_SOURCE, String(listen), String(to), FORWARD_MARK], { detached: true, stdio: "ignore" }).unref();
}

/** Stops the app and the forwards `serveOnHost` started. The supervisor takes its app down with it. */
export function stopServing(): void {
  spawnSync("pkill", ["-TERM", "-f", `${SUPERVISOR_MARK}$`]);
  spawnSync("pkill", ["-TERM", "-f", `${FORWARD_MARK}$`]);
  // Give the old listeners a moment to let go of their ports.
  spawnSync("sleep", ["0.5"]);
}

function excludeFromGit(workspace: string, path: string): void {
  const exclude = join(workspace, ".git/info/exclude");
  if (!existsSync(join(workspace, ".git"))) return;
  mkdirSync(join(workspace, ".git/info"), { recursive: true });
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!current.split("\n").includes(path)) appendFileSync(exclude, `${path}\n`);
}

const FORWARD_SOURCE = `import net from "node:net";
const [listen, to] = process.argv.slice(1).map(Number);
net.createServer((c) => { const u = net.connect(to, "127.0.0.1"); c.pipe(u).pipe(c); u.on("error", () => c.destroy()); c.on("error", () => u.destroy()); }).listen(listen, "0.0.0.0");`;

