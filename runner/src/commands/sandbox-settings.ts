import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { serverOf } from "../lib/ways.js";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { sandboxControlAuthorized, sandboxControlHeaders, sandboxControlTokenFile } from "../lib/sandbox-control.js";
import { readPortsRecord } from "../lib/ports.js";
import { sandboxPreviewControl } from "./sandbox-preview.js";
import { appPortEdit, applyAppEdits, applyServiceEdits, commandEdits, serviceEdits, type CommandEdits, type ServiceEdits } from "./sandbox-recipe-edits.js";
import { runManifestCommand, type RunReport } from "./sandbox-run.js";
import { appLogFor, assertTestCredentials, exposeRecoveredSandbox, httpProbe, launchApp, redactValues, hostAppCommand, parseDotenv, replaceSandboxServices, REDACT_FILE, secretValuesOf, startedSecretValues, stopApp, shellBase, stripHostSecrets, type SandboxManifest } from "./sandbox.js";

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
  "__proto__", "constructor", "prototype", "PATH", "HOME", "SHELL", "USER", "NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES",
  "BASH_ENV", "ENV", "IFS", "PYTHONPATH", "PYTHONSTARTUP", "RUBYOPT", "PERL5OPT", "JAVA_TOOL_OPTIONS", "NODE_EXTRA_CA_CERTS",
]);

export type SettingsCheck = { readonly ok: true; readonly settings: Record<string, string> } | { readonly ok: false; readonly problems: readonly string[] };

/** Every name this sandbox already keeps secret: its own declared secret and test_mode variables, and FACTORY_SANDBOX_ENV's own keys. */
function secretNamesOf(m: SandboxManifest, secretBlob?: string): Set<string> {
  const secretNames = new Set<string>(Object.keys(secretBlob === undefined ? {} : parseDotenv(secretBlob)));
  for (const v of m.env) {
    if (v.secret !== undefined || v.kind === "test_mode") secretNames.add(v.name);
    if (v.secret !== undefined) secretNames.add(v.secret);
  }
  return secretNames;
}

/**
 * Whether a name is one a setting or an edit may take. Refuses the factory's
 * and the runner's own namespaces and what loads code before anything else
 * runs: setting either would change the runner, not the sandbox.
 */
export function nameProblem(key: string): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return "a name may only use letters, digits and underscores, and cannot start with a digit";
  if (FORBIDDEN_NAMES.has(key) || FORBIDDEN_NAMES.has(key.toUpperCase()) || FORBIDDEN_PREFIXES.some((p) => key.toUpperCase().startsWith(p))) return `${key} belongs to the factory or the runner and cannot be set`;
  return null;
}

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
  const secretNames = secretNamesOf(m, secretBlob);
  if (pairs.length > MAX_SETTINGS) problems.push(`at most ${MAX_SETTINGS} settings at a time; ${pairs.length} were given`);
  for (const pair of pairs.slice(0, MAX_SETTINGS)) {
    if (typeof pair !== "string") {
      problems.push("a setting must be written KEY=VALUE");
      continue;
    }
    const at = pair.indexOf("=");
    const key = at < 0 ? pair : pair.slice(0, at);
    const value = at < 0 ? "" : pair.slice(at + 1);
    if (at < 0) {
      problems.push("a setting must be written KEY=VALUE");
      continue;
    }
    const bad = nameProblem(key);
    if (secretNames.has(key)) problems.push(`${key} is a secret of this sandbox; secrets come only from the sandbox's own secret, never from a request`);
    else if (bad !== null) problems.push(bad);
    else if (value.length > MAX_VALUE || /[\0\r\n]/.test(value)) problems.push(`the value for ${key} is too long or has a line break`);
    else if (Object.hasOwn(settings, key)) problems.push(`${key} is given twice`);
    else settings[key] = value;
  }
  try {
    assertTestCredentials(settings);
  } catch (error) {
    problems.push((error as Error).message);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings };
}

/** Why an in-run sandbox edit was made: only this run needs it, or every run does. */
export type EditLabel = "for_this_check" | "sandbox_is_wrong";

/**
 * A free in-run sandbox edit: `set` gives plain `KEY=VALUE` settings, and
 * `secret_as` points a variable at a secret already in this sandbox's own
 * secret, by name — `NAME=SECRET_NAME`. The value never travels in the
 * request: the runner looks `SECRET_NAME` up itself.
 */
export interface EditRequest extends ServiceEdits {
  readonly app_port?: number;
  readonly commands?: CommandEdits;
  readonly label: EditLabel;
  /** One line: what needed this, for the run record and, when the edit is `sandbox_is_wrong`, for the amendment's PR. */
  readonly why: string;
  readonly set?: readonly string[];
  readonly unset?: readonly string[];
  readonly secret_as?: readonly string[];
}

/** An edit, checked. Carries only names: a value is resolved on the runner and never printed. */
export type EditCheck =
  | { readonly ok: true; readonly settings: Record<string, string>; readonly names: readonly string[]; readonly unset: readonly string[]; readonly serviceChange: ServiceEdits; readonly commands: CommandEdits; readonly appPort: number | undefined }
  | { readonly ok: false; readonly problems: readonly string[] };

const MAX_EDITS = MAX_SETTINGS;
const MAX_WHY = 300;

/**
 * Check a free in-run edit: its label and reason, its plain settings, and
 * its secret-by-name settings, resolved against FACTORY_SANDBOX_ENV. Never
 * reads or returns a value for a name it refuses.
 *
 * @param m - the sandbox manifest.
 * @param req - the requested edit.
 * @param secretBlob - FACTORY_SANDBOX_ENV, the only place a secret value may come from.
 */
export function checkEdit(m: SandboxManifest, req: unknown, secretBlob?: string): EditCheck {
  const problems: string[] = [];
  const r = typeof req === "object" && req !== null ? (req as Record<string, unknown>) : {};
  const label = r["label"];
  if (label !== "for_this_check" && label !== "sandbox_is_wrong") problems.push('label must be "for_this_check" or "sandbox_is_wrong"');
  const why = r["why"];
  if (typeof why !== "string" || why.trim() === "") problems.push("why is required: one line saying what needed this");
  else if (why.length > MAX_WHY) problems.push(`why is longer than ${MAX_WHY} characters; say it in one line`);
  const set = Array.isArray(r["set"]) ? (r["set"] as unknown[]) : [];
  const secretAs = Array.isArray(r["secret_as"]) ? (r["secret_as"] as unknown[]) : [];
  const unset = Array.isArray(r["unset"]) ? (r["unset"] as unknown[]) : [];
  const secrets = secretBlob === undefined ? {} : parseDotenv(secretBlob);
  const credentialValues = Object.values(secrets);
  let serviceChange: ServiceEdits = {};
  let commands: CommandEdits = {};
  let appPort: number | undefined;
  try {
    commands = commandEdits(r["commands"]);
    appPort = appPortEdit(r["app_port"]);
    if (commands.run !== undefined || appPort !== undefined) applyAppEdits(m, commands, appPort);
    for (const text of Object.values(commands)) {
      if (text !== null && redactValues(text, credentialValues) !== text) {
        throw new Error("Keep stored test credential values out of command recipes.");
      }
    }
    serviceChange = serviceEdits(m, r["services"], r["remove_services"]);
    for (const service of serviceChange.services ?? []) {
      assertTestCredentials(service.env ?? {});
      const text = JSON.stringify(service);
      if (redactValues(text, credentialValues) !== text || Object.values(service.env ?? {}).some((value) => credentialValues.includes(value))) {
        throw new Error("Keep stored test credential values out of service recipes.");
      }
    }
  } catch (error) {
    problems.push((error as Error).message);
  }
  const count = set.length + secretAs.length + unset.length + Object.keys(commands).length + (appPort === undefined ? 0 : 1) + (serviceChange.services?.length ?? 0) + (serviceChange.remove_services?.length ?? 0);
  if (label === "sandbox_is_wrong" && set.length > 0) problems.push("Keep literal values in this run. Shared edits can remove a setting or refer to a stored test credential by name.");
  if (count === 0) problems.push("an edit must set, remove or use a stored secret for at least one name, or change a service, command, or port");
  if (count > MAX_EDITS) problems.push(`at most ${MAX_EDITS} names at a time; ${count} were given`);
  const checkedSet = checkSettings(m, set, secretBlob);
  if (!checkedSet.ok) problems.push(...checkedSet.problems);
  const secretNames = secretNamesOf(m, secretBlob);
  const resolved: Record<string, string> = checkedSet.ok ? { ...checkedSet.settings } : {};
  const names: string[] = checkedSet.ok ? Object.keys(checkedSet.settings) : [];
  for (const raw of secretAs.slice(0, MAX_EDITS)) {
    if (typeof raw !== "string") {
      problems.push("secret_as must be written NAME=SECRET_NAME");
      continue;
    }
    const at = raw.indexOf("=");
    if (at < 0) {
      problems.push("secret_as must be written NAME=SECRET_NAME");
      continue;
    }
    const name = raw.slice(0, at);
    const secretName = raw.slice(at + 1);
    const bad = nameProblem(name);
    if (bad !== null) problems.push(bad);
    else if (Object.hasOwn(resolved, name)) problems.push(`${name} is given twice`);
    else if (nameProblem(secretName) !== null) problems.push("the reference uses a reserved or invalid secret name");
    else if (!Object.hasOwn(secrets, secretName)) {
      problems.push(secretNames.has(secretName) ? `${secretName} is a variable's name, not a secret's; name the secret itself` : `there is no secret named ${secretName} in this sandbox's secret`);
    } else {
      resolved[name] = secrets[secretName] as string;
      names.push(name);
    }
  }
  const remove: string[] = [];
  for (const key of unset.slice(0, MAX_EDITS)) {
    if (typeof key !== "string") {
      problems.push("a name to remove must be a string");
      continue;
    }
    const bad = nameProblem(key);
    if (bad !== null) problems.push(bad);
    else if (names.includes(key)) problems.push(`${key} is given twice`);
    else {
      names.push(key);
      remove.push(key);
    }
  }
  try {
    assertTestCredentials({ ...secrets, ...resolved });
  } catch (error) {
    problems.push((error as Error).message);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings: resolved, names, unset: remove, serviceChange, commands, appPort };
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
  readonly unset?: readonly string[];
  readonly settingsAlreadyChecked?: boolean;
  readonly logDir?: string;
  readonly infoFile?: string;
  readonly secretBlob?: string;
  /** For a test: how the app is stopped and started. */
  readonly launch?: typeof launchApp;
  readonly stop?: () => void;
}): Promise<RestartReport> {
  const m = opts.manifest;
  const names = [...Object.keys(opts.settings), ...(opts.unset ?? [])].sort();
  if (opts.settingsAlreadyChecked !== true) {
    const checked = checkSettings(m, names.map((k) => `${k}=${opts.settings[k]}`), opts.secretBlob);
    if (!checked.ok) return { ok: false, message: `not restarted: ${checked.problems.join("; ")}`, names: [] };
  }
  const nextEnv = { ...opts.env, ...opts.settings };
  for (const key of opts.unset ?? []) delete nextEnv[key];
  const server = serverOf(m);
  if (server === null) {
    return { ok: false, message: "not restarted: this sandbox has no app to run, so there is nothing to start again", names: [] };
  }
  const logDir = opts.logDir ?? join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-app");
  mkdirSync(logDir, { recursive: true });
  // A failed launch can still log the requested values. Keep them on the
  // runner's redaction list before starting the process.
  const secrets = [...new Set([...startedSecretValues(logDir), ...Object.values(opts.settings)])];
  writeFileSync(join(logDir, REDACT_FILE), JSON.stringify(secrets), { mode: 0o600 });
  const out = openSync(join(logDir, "app.log"), "a");
  const stop = opts.stop ?? stopApp;
  const launch = (env: Readonly<Record<string, string>>) => (opts.launch ?? launchApp)({
    command: hostAppCommand(m.commands.build, server.command),
    workspace: opts.workspace,
    first: null,
    env,
    out,
    appUrl: server.address,
    patient: m.commands.build !== null,
  });
  const shown = names.length === 0 ? "its first settings" : `${names.length} setting(s) set: ${names.join(", ")}`;
  try {
    stop();
    const launched = await launch(nextEnv);
    if (launched.status === null) {
      stop();
      const restored = await launch(opts.env);
      const recovery = restored.status === null ? "The previous settings also failed to start." : "The previous settings are running again.";
      return { ok: false, message: `the app did not answer with ${shown}. ${recovery} See the app log for details.`, names };
    }
  } finally {
    closeSync(out);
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

/** Where this run's free sandbox edits are recorded: names and labels only, beside the app's log. */
export const EDITS_FILE = "edits.json";

/** One free in-run sandbox edit, as recorded for the run record. Never carries a value. */
export interface SharedRecipeEdit extends ServiceEdits {
  readonly app_port?: number;
  readonly commands?: CommandEdits;
  readonly why: string;
  readonly unset: readonly string[];
  readonly secret_as: readonly string[];
}

export interface RecordedEdit {
  readonly recipe?: SharedRecipeEdit;
  readonly at: string;
  readonly label: EditLabel;
  readonly why: string;
  readonly names: readonly string[];
}

/** Append one edit to this run's edit log. */
export function recordEdit(logDir: string, edit: RecordedEdit): void {
  const file = join(logDir, EDITS_FILE);
  let list: RecordedEdit[] = [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (Array.isArray(parsed)) list = parsed as RecordedEdit[];
  } catch {
    // none recorded yet
  }
  list.push(edit);
  mkdirSync(logDir, { recursive: true });
  writeFileSync(file, JSON.stringify(list));
}

/** This run's edits, in the order they were made. Empty when none were, or the file cannot be read. */
export function readEdits(logDir: string): readonly RecordedEdit[] {
  try {
    const parsed = JSON.parse(readFileSync(join(logDir, EDITS_FILE), "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as RecordedEdit[]) : [];
  } catch {
    return [];
  }
}

/** Apply edits to this runner, and record successful shared edits for a fresh trial. */
export function editHandler(ctx: {
  readonly manifest: SandboxManifest;
  readonly workspace: string;
  readonly env: Record<string, string>;
  readonly commands?: CommandEdits;
  readonly preview?: ReturnType<typeof sandboxPreviewControl>;
  readonly browserAppPort?: number;
  readonly infoFile: string;
  readonly logDir: string;
  readonly secretBlob?: string;
  readonly restart?: typeof restartApp;
  readonly replaceServices?: typeof replaceSandboxServices;
  readonly now?: () => string;
}): (body: unknown) => Promise<{ readonly status: number; readonly body: RestartReport }> {
  let busy = false;
  let services = ctx.manifest.services;
  let appPort: number | undefined;
  const preview = ctx.preview ?? sandboxPreviewControl();
  const replace = ctx.replaceServices ?? replaceSandboxServices;
  const restart = ctx.restart ?? restartApp;
  return async (body) => {
    const checked = checkEdit({ ...ctx.manifest, services }, body, ctx.secretBlob);
    if (!checked.ok) return { status: 400, body: { ok: false, message: `not edited: ${checked.problems.join("; ")}`, names: [] } };
    if (busy) return { status: 409, body: { ok: false, message: "an edit is already running; wait for it to finish", names: [] } };
    busy = true;
    try {
      const commandNames = Object.keys(checked.commands);
      if (checked.appPort !== undefined) commandNames.push("app port");
      const nextPort = checked.appPort ?? appPort;
      if (commandNames.length > 0 && ctx.commands === undefined) {
        return { status: 400, body: { ok: false, message: "This controller cannot replace sandbox commands.", names: [] } };
      }
      const nextServices = applyServiceEdits(services, checked.serviceChange);
      const serviceNames = [
        ...(checked.serviceChange.services ?? []).map((service) => service.name),
        ...(checked.serviceChange.remove_services ?? []),
      ];
      const hidden = [...Object.values(parseDotenv(ctx.secretBlob ?? "")), ...startedSecretValues(ctx.logDir), ...Object.values(checked.settings)];
      if (nextServices !== services) {
        try {
          await replace(services, nextServices);
        } catch (error) {
          const message = redactValues((error as Error).message, [
            ...hidden, ...nextServices.flatMap((service) => Object.values(service.env ?? {})),
          ]);
          return { status: 502, body: { ok: false, message, names: serviceNames } };
        }
      }
      const app = {
        manifest: ctx.manifest, workspace: ctx.workspace, env: ctx.env, infoFile: ctx.infoFile,
        settingsAlreadyChecked: true, logDir: ctx.logDir,
        ...(ctx.secretBlob === undefined ? {} : { secretBlob: ctx.secretBlob }),
      };
      let report: RestartReport = {
        ok: true,
        message: "The sandbox was updated for this run.",
        names: [...checked.names, ...serviceNames, ...commandNames],
      };
      const original = serverOf(ctx.manifest);
      const restartPreview = original !== null && (
        checked.commands.run !== undefined || checked.commands.build !== undefined || checked.appPort !== undefined ||
        (preview.active && (checked.names.length > 0 || serviceNames.length > 0))
      );
      if (restartPreview) {
        try {
          const candidate = applyAppEdits(ctx.manifest, { ...ctx.commands, ...checked.commands }, nextPort);
          const edited = serverOf(candidate);
          if (edited === null) throw new Error("The changed recipe did not name an app to start.");
          const probe = new URL(edited.address);
          const publicUrl = new URL(original.address);
          const portOf = (url: URL) => Number(url.port || (url.protocol === "https:" ? 443 : 80));
          const nextEnv = { ...ctx.env, ...checked.settings };
          for (const key of checked.unset) delete nextEnv[key];
          const credentials = secretValuesOf(ctx.manifest, nextEnv, ctx.secretBlob);
          const env = Object.fromEntries(Object.entries(stripHostSecrets(candidate, nextEnv))
            .filter(([, value]) => !credentials.includes(value)));
          await preview.replace({
            workspace: ctx.workspace, env, services: nextServices, build: candidate.commands.build, run: edited.command,
            port: portOf(probe), probe, logDir: ctx.logDir,
          }, portOf(publicUrl));
          if (ctx.browserAppPort !== undefined) await exposeRecoveredSandbox(ctx.infoFile, publicUrl, ctx.logDir, ctx.browserAppPort);
        } catch (error) {
          if (nextServices !== services) await replace(nextServices, services);
          if (!preview.active) {
            if ((await httpProbe(original.address, 1000)).status === null) await restart({ ...app, settings: {} });
          }
          return { status: 502, body: { ok: false, message: redactValues((error as Error).message, hidden), names: report.names } };
        }
      } else if (checked.names.length > 0 && original !== null) {
        try {
          report = await restart({ ...app, settings: checked.settings, unset: checked.unset });
        } catch (error) {
          report = { ok: false, message: redactValues((error as Error).message, hidden), names: checked.names };
        }
        if (!report.ok && nextServices !== services) {
          await replace(nextServices, services);
          const restored = await restart({ ...app, settings: {} });
          return { status: 502, body: { ...report, message: restored.ok ? "The edit failed. The previous sandbox is running again." : "The edit failed, and the previous app did not start." } };
        }
      }
      const r = body as { label: EditLabel; why: string };
      if (report.ok) {
        services = nextServices;
        appPort = nextPort;
        if (ctx.commands !== undefined) Object.assign(ctx.commands, checked.commands);
        Object.assign(ctx.env, checked.settings);
        for (const key of checked.unset) delete ctx.env[key];
        const why = redactValues(r.why, hidden);
        const shared = body as { secret_as?: readonly string[] };
        const recipe = r.label === "sandbox_is_wrong" ? { why, unset: checked.unset, secret_as: shared.secret_as ?? [], ...checked.serviceChange, ...(Object.keys(checked.commands).length > 0 ? { commands: checked.commands } : {}), ...(checked.appPort === undefined ? {} : { app_port: checked.appPort }) } : undefined;
        recordEdit(ctx.logDir, { at: (ctx.now ?? (() => new Date().toISOString()))(), label: r.label, why, names: [...checked.names, ...serviceNames, ...commandNames], ...(recipe === undefined ? {} : { recipe }) });
      }
      return { status: report.ok ? 200 : 502, body: report };
    } finally {
      busy = false;
    }
  };
}

export function runHandler(ctx: {
  readonly manifest: SandboxManifest;
  readonly commands?: CommandEdits;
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
        ...(ctx.commands === undefined ? {} : { commands: ctx.commands }),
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
    const headers = sandboxControlHeaders(url, payload);
    if (headers === null) return resolve(null);
    const req = request(`${url}/app-log`, { method: "POST", headers, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve(res.statusCode === 200 ? Buffer.concat(chunks).toString("utf8") : null));
    });
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.on("error", () => resolve(null));
    req.end(payload);
  });
}

/** Listen for restart, edit, run and app-log requests until the process ends. */
export function serveControl(
  port: number,
  token: string,
  handle: ReturnType<typeof controlHandler>,
  run?: ReturnType<typeof runHandler>,
  appLog?: ReturnType<typeof appLogHandler>,
  edit?: ReturnType<typeof editHandler>,
): ReturnType<typeof createServer> {
  let active = false;
  const server = createServer((req, res) => {
    const send = (status: number, body: RestartReport | RunReport) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!sandboxControlAuthorized(token, req.headers.authorization)) {
      return send(401, { ok: false, message: "This request does not have access to the sandbox controller.", names: [] });
    }
    const isRun = req.url === "/run" && run !== undefined;
    const isLog = req.url === "/app-log" && appLog !== undefined;
    const isEdit = req.url === "/edit" && edit !== undefined;
    if (req.method !== "POST" || (req.url !== "/restart" && !isRun && !isLog && !isEdit)) {
      return send(404, { ok: false, message: "only POST /restart, POST /edit, POST /run and POST /app-log are served", names: [] });
    }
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
      // Running a check against the app and changing its recipe must never
      // overlap. A check may otherwise measure a mix of two sandboxes.
      const failed = (message: string): RestartReport | RunReport => isRun
        ? { ok: false, exitCode: null, message, output: "" }
        : { ok: false, message, names: [] };
      if (active) {
        send(409, failed("The sandbox is busy. Wait for the running command or edit to finish."));
        return;
      }
      active = true;
      const action: (request: unknown) => Promise<{ status: number; body: RestartReport | RunReport }> =
        isRun ? run : isEdit ? edit : handle;
      const failure = isRun ? "The command failed to run."
        : isEdit ? "The edit failed on the runner."
          : "The restart failed on the runner.";
      void Promise.resolve().then(() => action(body)).then(
        (reply) => {
          active = false;
          send(reply.status, reply.body);
        },
        () => {
          active = false;
          send(500, failed(failure));
        },
      );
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
  readonly browserAppPort?: number;
}): void {
  const cli = process.argv[1];
  if (cli === undefined) return;
  const token = randomBytes(32).toString("hex");
  const tokenFile = sandboxControlTokenFile(opts.infoFile);
  const pendingFile = `${tokenFile}.${randomBytes(12).toString("hex")}`;
  writeFileSync(pendingFile, token, { mode: 0o600, flag: "wx" });
  renameSync(pendingFile, tokenFile);
  const log = openSync(join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-control.log"), "a");
  const child = spawn(process.execPath, [cli, "sandbox", "control", "--port", String(opts.port ?? CONTROL_PORT), "--workspace", opts.workspace, "--info-file", opts.infoFile], {
    cwd: opts.workspace,
    detached: true,
    env: shellBase(),
    stdio: ["pipe", log, log],
  });
  closeSync(log);
  child.stdin?.end(JSON.stringify({ env: opts.env, token, browserAppPort: opts.browserAppPort, secretBlob: process.env["FACTORY_SANDBOX_ENV"] }));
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
    const headers = sandboxControlHeaders(url, payload);
    if (headers === null) return failed("This role does not have access to the sandbox controller.");
    const req = request(`${url}/restart`, { method: "POST", headers, timeout: timeoutMs }, (res) => {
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

/** Send a free in-run sandbox edit to the control server. Returns its report, or a plain reason it could not be asked. */
export function askEdit(url: string, edit: EditRequest, timeoutMs = 600_000): Promise<RestartReport> {
  return new Promise((resolve) => {
    const failed = (why: string) => resolve({ ok: false, message: why, names: [] });
    const payload = JSON.stringify(edit);
    const headers = sandboxControlHeaders(url, payload);
    if (headers === null) return failed("This role does not have access to the sandbox controller.");
    const req = request(`${url}/edit`, { method: "POST", headers, timeout: timeoutMs }, (res) => {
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
