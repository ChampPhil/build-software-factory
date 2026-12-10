import { spawn } from "node:child_process";
import { serverOf } from "../lib/ways.js";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { readPortsRecord } from "../lib/ports.js";
import { runManifestCommand, type RunReport } from "./sandbox-run.js";
import { appLogFor, launchApp, hostAppCommand, parseDotenv, stopApp, type SandboxManifest } from "./sandbox.js";

/**
 * `bsf sandbox restart --set KEY=VALUE`: start the app again with extra
 * settings, for one check.
 *
 * A feature behind a setting can only be tested in the position the app
 * started in. This lets a verifier or builder start it again with another
 * position (a cap of 1, a flag on) and look at that path too.
 *
 * Every value is treated as a secret, because the factory cannot tell what a
 * person will put in one: it is never printed, never written to a log, the
 * evidence or the info file. Only the names are. It cannot set a name the
 * sandbox keeps secret, and it cannot reach the factory's own settings.
 *
 * Where it runs. The app runs on the runner, outside the agent's container.
 * So the agent's command sends the request to a small control server on the
 * runner (`bsf sandbox control`, started beside the app), which restarts the
 * app there. Run on the runner itself, `--local` does the same without it.
 */

/** The port the control server listens on; the host-access roles let the agent reach it. */
export const CONTROL_PORT = 8795;

const MAX_SETTINGS = 20;
const MAX_VALUE = 4096;

/** Names a setting may never take: the factory's own, the runner's, and what loads code before the app starts. */
const FORBIDDEN_PREFIXES = ["FACTORY_", "GITHUB_", "GH_", "RUNNER_", "ACTIONS_", "BSF_", "INPUT_"];
const FORBIDDEN_NAMES = new Set([
  "PATH", "HOME", "SHELL", "USER", "NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES",
  "BASH_ENV", "ENV", "IFS", "PYTHONPATH", "PYTHONSTARTUP", "RUBYOPT", "PERL5OPT", "JAVA_TOOL_OPTIONS", "NODE_EXTRA_CA_CERTS",
]);

export type SettingsCheck = { readonly ok: true; readonly settings: Record<string, string> } | { readonly ok: false; readonly problems: readonly string[] };

/**
 * Check requested `KEY=VALUE` settings. Messages name keys, never values.
 *
 * @param m - the sandbox manifest; its secret and test-mode names are refused
 * @param pairs - the requested settings, as `KEY=VALUE` text
 * @param secretBlob - FACTORY_SANDBOX_ENV; the names in it are refused
 */
export function checkSettings(m: SandboxManifest, pairs: readonly unknown[], secretBlob?: string): SettingsCheck {
  const problems: string[] = [];
  const settings: Record<string, string> = {};
  const secretNames = new Set<string>(Object.keys(secretBlob === undefined ? {} : parseDotenv(secretBlob)));
  for (const v of m.env) {
    if (v.secret !== undefined || v.kind === "test_mode") secretNames.add(v.name);
    if (v.secret !== undefined) secretNames.add(v.secret);
  }
  if (pairs.length > MAX_SETTINGS) problems.push(`at most ${MAX_SETTINGS} settings at a time; ${pairs.length} were given`);
  for (const pair of pairs.slice(0, MAX_SETTINGS)) {
    if (typeof pair !== "string") {
      problems.push("a setting must be written KEY=VALUE");
      continue;
    }
    const at = pair.indexOf("=");
    const key = at < 0 ? pair : pair.slice(0, at);
    const value = at < 0 ? "" : pair.slice(at + 1);
    if (at < 0 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      problems.push(at < 0 ? "a setting must be written KEY=VALUE" : "a setting's name may only use letters, digits and underscores, and cannot start with a digit");
      continue;
    }
    if (secretNames.has(key)) problems.push(`${key} is a secret of this sandbox; secrets come only from the sandbox's own secret, never from a request`);
    else if (FORBIDDEN_NAMES.has(key) || FORBIDDEN_PREFIXES.some((p) => key.startsWith(p))) problems.push(`${key} belongs to the factory or the runner and cannot be set`);
    else if (value.length > MAX_VALUE || /[\0\r\n]/.test(value)) problems.push(`the value for ${key} is too long or has a line break`);
    else if (key in settings) problems.push(`${key} is given twice`);
    else settings[key] = value;
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings };
}

/** What a restart did. Never carries a value. */
export interface RestartReport {
  readonly ok: boolean;
  readonly message: string;
  /** The names set, not their values. */
  readonly names: readonly string[];
}

/**
 * Stop the app and start it again with extra settings, waiting for it to answer.
 * With no settings the app starts as it did at first.
 */
export async function restartApp(opts: {
  readonly manifest: SandboxManifest;
  readonly workspace: string;
  /** The sandbox's full environment, as it started. */
  readonly env: Readonly<Record<string, string>>;
  readonly settings: Readonly<Record<string, string>>;
  readonly infoFile?: string;
  readonly secretBlob?: string;
  /** For a test: how the app is stopped and started. */
  readonly launch?: typeof launchApp;
  readonly stop?: () => void;
}): Promise<RestartReport> {
  const m = opts.manifest;
  const names = Object.keys(opts.settings).sort();
  const checked = checkSettings(m, names.map((k) => `${k}=${opts.settings[k]}`), opts.secretBlob);
  if (!checked.ok) return { ok: false, message: `not restarted: ${checked.problems.join("; ")}`, names: [] };
  const server = serverOf(m);
  if (server === null) {
    return { ok: false, message: "not restarted: this sandbox has no app to run, so there is nothing to start again", names: [] };
  }
  const logDir = join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-app");
  mkdirSync(logDir, { recursive: true });
  (opts.stop ?? stopApp)();
  const out = openSync(join(logDir, "app.log"), "a");
  const launched = await (opts.launch ?? launchApp)({
    command: hostAppCommand(m.commands.build, server.command),
    workspace: opts.workspace,
    first: null,
    env: { ...opts.env, ...opts.settings },
    out,
    appUrl: server.address,
    patient: m.commands.build !== null,
  });
  const shown = names.length === 0 ? "its first settings" : `${names.length} setting(s) set: ${names.join(", ")}`;
  if (launched.status === null) {
    return { ok: false, message: `the app did not answer after it was started again with ${shown}; its log is in the app log`, names };
  }
  if (opts.infoFile !== undefined && existsSync(opts.infoFile)) {
    try {
      const info = JSON.parse(readFileSync(opts.infoFile, "utf8")) as Record<string, unknown>;
      writeFileSync(opts.infoFile, `${JSON.stringify({ ...info, settings_set: names }, null, 2)}\n`);
    } catch {
      // the info file is a convenience
    }
  }
  return { ok: true, message: `the app answers again with ${shown}; the values are not recorded anywhere`, names };
}

/**
 * The control server, run on the runner by `bsf sandbox control`. It takes
 * one request, POST /restart with {"set": ["KEY=VALUE", ...]}, and answers
 * with a short plain message. It holds the sandbox's environment in memory
 * only, passed on stdin by the process that started the app.
 */
export function controlHandler(ctx: {
  readonly manifest: SandboxManifest;
  readonly workspace: string;
  readonly env: Record<string, string>;
  readonly infoFile: string;
  readonly secretBlob?: string;
  readonly restart?: typeof restartApp;
}): (body: unknown) => Promise<{ readonly status: number; readonly body: RestartReport }> {
  let busy = false;
  return async (body) => {
    const set = typeof body === "object" && body !== null && Array.isArray((body as { set?: unknown }).set) ? (body as { set: unknown[] }).set : null;
    if (set === null) return { status: 400, body: { ok: false, message: "the request must be {\"set\": [\"KEY=VALUE\"]}", names: [] } };
    const checked = checkSettings(ctx.manifest, set, ctx.secretBlob);
    if (!checked.ok) return { status: 400, body: { ok: false, message: `not restarted: ${checked.problems.join("; ")}`, names: [] } };
    if (busy) return { status: 409, body: { ok: false, message: "a restart is already running; wait for it to finish", names: [] } };
    busy = true;
    try {
      const report = await (ctx.restart ?? restartApp)({
        manifest: ctx.manifest, workspace: ctx.workspace, env: ctx.env, settings: checked.settings, infoFile: ctx.infoFile,
        ...(ctx.secretBlob === undefined ? {} : { secretBlob: ctx.secretBlob }),
      });
      return { status: report.ok ? 200 : 502, body: report };
    } finally {
      busy = false;
    }
  };
}

/**
 * The runner's side of `bsf sandbox run`: one command at a time, named in the
 * manifest, never one the agent sends.
 */
export function runHandler(ctx: {
  readonly manifest: SandboxManifest;
  readonly workspace: string;
  readonly env: Record<string, string>;
  readonly secretBlob?: string;
  readonly run?: typeof runManifestCommand;
}): (body: unknown) => Promise<{ readonly status: number; readonly body: RunReport }> {
  let busy = false;
  return async (body) => {
    if (busy) return { status: 409, body: { ok: false, exitCode: null, message: "another command is running on the runner; wait for it to finish", output: "" } };
    busy = true;
    try {
      const report = await (ctx.run ?? runManifestCommand)({
        manifest: ctx.manifest, workspace: ctx.workspace, env: ctx.env, request: body,
        ...(ctx.secretBlob === undefined ? {} : { secretBlob: ctx.secretBlob }),
      });
      return { status: report.exitCode === null && !report.ok ? (report.message.startsWith("nothing was run") ? 400 : 502) : 200, body: report };
    } finally {
      busy = false;
    }
  };
}

/**
 * The runner's side of `bsf sandbox app-log`: the end of the app's log with
 * every secret value replaced. The log is on the runner, in a folder the
 * agent's container cannot open, so the agent asks for it here.
 */
export function appLogHandler(ctx: { readonly secretBlob?: string; readonly logFile?: string }): (body: unknown) => { readonly status: number; readonly text: string | null } {
  return (body) => {
    const asked = typeof body === "object" && body !== null ? Number((body as { lines?: unknown }).lines) : NaN;
    const lines = Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), 5000) : 300;
    const file = ctx.logFile ?? join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-app", "app.log");
    const text = appLogFor(file, ctx.secretBlob ?? "", lines);
    return { status: text === null ? 404 : 200, text };
  };
}

/** Ask the control server for the app's log. Null when it cannot be reached or there is no log. */
export function askAppLog(url: string, lines: number, timeoutMs = 30_000): Promise<string | null> {
  return new Promise((resolve) => {
    const payload = JSON.stringify({ lines });
    const req = request(`${url}/app-log`, { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve(res.statusCode === 200 ? Buffer.concat(chunks).toString("utf8") : null));
    });
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.on("error", () => resolve(null));
    req.end(payload);
  });
}

/** Listen for restart, run and app-log requests until the process ends. */
export function serveControl(port: number, handle: ReturnType<typeof controlHandler>, run?: ReturnType<typeof runHandler>, appLog?: ReturnType<typeof appLogHandler>): ReturnType<typeof createServer> {
  const server = createServer((req, res) => {
    const send = (status: number, body: RestartReport | RunReport) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const isRun = req.url === "/run" && run !== undefined;
    const isLog = req.url === "/app-log" && appLog !== undefined;
    if (req.method !== "POST" || (req.url !== "/restart" && !isRun && !isLog)) return send(404, { ok: false, message: "only POST /restart, POST /run and POST /app-log are served", names: [] });
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= 128 * 1024) chunks.push(c);
    });
    req.on("end", () => {
      if (size > 128 * 1024) return send(413, { ok: false, message: "the request is too large", names: [] });
      let body: unknown = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(400, { ok: false, message: "the request is not JSON", names: [] });
      }
      if (isLog) {
        const r = appLog(body);
        res.writeHead(r.status, { "content-type": "text/plain; charset=utf-8" });
        res.end(r.text ?? "");
        return;
      }
      if (isRun) {
        run(body).then((r) => send(r.status, r.body), () => send(500, { ok: false, exitCode: null, message: "the command could not be run on the runner", output: "" }));
        return;
      }
      handle(body).then((r) => send(r.status, r.body), () => send(500, { ok: false, message: "the restart failed on the runner", names: [] }));
    });
  });
  server.listen(port, "0.0.0.0");
  return server;
}

/**
 * Start the control server as its own process, handing it the sandbox's
 * environment on stdin (never on a command line or in a file).
 */
export function spawnControl(opts: {
  readonly workspace: string;
  readonly infoFile: string;
  readonly env: Readonly<Record<string, string>>;
  readonly port?: number;
}): void {
  const cli = process.argv[1];
  if (cli === undefined) return;
  const log = openSync(join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-control.log"), "a");
  const child = spawn(process.execPath, [cli, "sandbox", "control", "--port", String(opts.port ?? CONTROL_PORT), "--workspace", opts.workspace, "--info-file", opts.infoFile], {
    cwd: opts.workspace,
    detached: true,
    stdio: ["pipe", log, log],
  });
  child.stdin?.end(JSON.stringify(opts.env));
  child.unref();
}

/**
 * Where the agent's command finds the control server: the address in its
 * environment file, or the port the sandbox's info file records. The default
 * is only for a sandbox that wrote neither.
 */
export const controlUrl = (infoFile = "/tmp/gh-aw/agent/bsf/app.json"): string => {
  const given = process.env["BSF_CONTROL_URL"];
  if (given !== undefined && given !== "") return given;
  try {
    const chosen = readPortsRecord(readFileSync(infoFile, "utf8"));
    if (chosen !== null) return `http://host.docker.internal:${chosen.control}`;
  } catch {
    // no info file: the default below
  }
  return `http://host.docker.internal:${CONTROL_PORT}`;
};

/** Send a restart request to the control server. Returns its report, or a plain reason it could not be asked. */
export function askControl(url: string, set: readonly string[], timeoutMs = 600_000): Promise<RestartReport> {
  return new Promise((resolve) => {
    const failed = (why: string) => resolve({ ok: false, message: why, names: [] });
    const payload = JSON.stringify({ set });
    const req = request(`${url}/restart`, { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as RestartReport;
          resolve({ ok: parsed.ok === true, message: String(parsed.message), names: Array.isArray(parsed.names) ? parsed.names : [] });
        } catch {
          failed("the runner's answer could not be read");
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      failed("the runner did not answer in time");
    });
    req.on("error", () => failed("the app's controller on the runner could not be reached. This role may not be given one, or the app was not started with --serve."));
    req.end(payload);
  });
}
