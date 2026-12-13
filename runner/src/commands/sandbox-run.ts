import { spawn } from "node:child_process";
import { sandboxControlHeaders } from "../lib/sandbox-control.js";
import { request } from "node:http";
import { redactValues, shellBase, startedSecretValues, parseDotenv, type SandboxManifest } from "./sandbox.js";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `bsf sandbox run <test|build|coverage|check NAME>`: run one of the
 * manifest's own commands on the runner, beside the app.
 *
 * Why it runs there. The agent's container is firewalled, and a repo's tests
 * often need hosts the container cannot reach. The app already runs on the
 * runner with the network open, so these commands run there too, and the
 * container needs no list of hosts at all. The agent asks for a command by
 * name; the runner looks up the text in the sandbox manifest, which it read
 * when the sandbox started, so a change to the manifest made later by the
 * agent changes nothing. It never runs a command the agent sends.
 *
 * What the agent reads back is redacted: every secret value the sandbox holds
 * is replaced before the output leaves the runner. That hides the exact
 * values. It does not stop a test from sending a secret over the network,
 * which is the same exposure the app on the runner has.
 */

/** What can be asked for: the manifest's test, build and coverage commands, and each static check by its name. */
export type RunRequest = { readonly name: "test" | "build" | "coverage" } | { readonly name: "check"; readonly check: string };

export interface RunReport {
  readonly ok: boolean;
  /** The command's exit code, or null when it did not run or did not finish. */
  readonly exitCode: number | null;
  /** A plain sentence. */
  readonly message: string;
  /** The end of the command's output, with secrets replaced. */
  readonly output: string;
}

/** The longest output sent back. The end is what says why a command failed. */
const MAX_OUTPUT = 200_000;
/** How long one command may run. */
const MAX_RUN_MS = 30 * 60 * 1000;

/** The command text for a request, from the manifest. Null with the plain reason when there is none. */
export function commandFor(m: SandboxManifest, req: unknown): { readonly command: string; readonly label: string } | { readonly problem: string } {
  const name = typeof req === "object" && req !== null ? (req as { name?: unknown }).name : undefined;
  if (name === "test" || name === "build" || name === "coverage") {
    const text = m.commands[name];
    if (text === null || text === undefined || text.trim() === "") return { problem: `this sandbox has no ${name} command` };
    return { command: text, label: name };
  }
  if (name === "check") {
    const wanted = (req as { check?: unknown }).check;
    const found = (m.static_checks ?? []).find((c) => c.name === wanted);
    if (found === undefined) {
      const known = (m.static_checks ?? []).map((c) => c.name);
      return { problem: `no static check is named ${typeof wanted === "string" ? wanted : "that"}${known.length === 0 ? "; this sandbox has none" : `; the ones it has: ${known.join(", ")}`}` };
    }
    return { command: found.command, label: `check ${found.name}` };
  }
  return { problem: "ask for one of: test, build, coverage, or check NAME" };
}

/**
 * Run one request on the runner and say what happened.
 *
 * @param opts.env - the sandbox's full environment, kept in memory by the control server
 * @param opts.secretBlob - FACTORY_SANDBOX_ENV; its values are redacted from the output
 */
export async function runManifestCommand(opts: {
  readonly manifest: SandboxManifest;
  readonly workspace: string;
  readonly env: Readonly<Record<string, string>>;
  readonly request: unknown;
  readonly secretBlob?: string;
  /** For a test: how long a command may run. */
  readonly timeoutMs?: number;
}): Promise<RunReport> {
  const found = commandFor(opts.manifest, opts.request);
  if ("problem" in found) return { ok: false, exitCode: null, message: `nothing was run: ${found.problem}`, output: "" };
  const secrets = [
    ...Object.values(opts.secretBlob === undefined ? {} : parseDotenv(opts.secretBlob)),
    ...opts.manifest.env
      .filter((v) => v.secret !== undefined || v.kind === "test_mode")
      .map((v) => opts.env[v.name])
      .filter((v): v is string => v !== undefined),
    ...startedSecretValues(join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-app")),
  ];
  return await new Promise<RunReport>((resolve) => {
    const chunks: string[] = [];
    let size = 0;
    const keep = (b: Buffer) => {
      chunks.push(b.toString("utf8"));
      size += b.length;
      // Keep the end: drop the oldest text once past the limit.
      while (size > MAX_OUTPUT * 2 && chunks.length > 1) size -= Buffer.byteLength(chunks.shift() as string);
    };
    const child = spawn("bash", ["-c", found.command], { cwd: opts.workspace, env: { ...shellBase(), ...opts.env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const finish = (exitCode: number | null, message: string) => {
      clearTimeout(timer);
      const text = redactValues(chunks.join(""), secrets);
      resolve({ ok: exitCode === 0, exitCode, message, output: text.length > MAX_OUTPUT ? text.slice(-MAX_OUTPUT) : text });
    };
    const timer = setTimeout(() => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      finish(null, `the ${found.label} command did not finish in ${Math.round((opts.timeoutMs ?? MAX_RUN_MS) / 60000)} minutes and was stopped`);
    }, opts.timeoutMs ?? MAX_RUN_MS);
    child.on("error", () => finish(null, `the ${found.label} command could not be started on the runner`));
    child.on("close", (code) => finish(code, code === 0 ? `the ${found.label} command passed` : `the ${found.label} command failed with exit code ${code ?? "none"}`));
  });
}

/** Ask the control server to run a command. Returns its report, or a plain reason it could not be asked. */
export function askRun(url: string, req: RunRequest, timeoutMs = MAX_RUN_MS + 60_000): Promise<RunReport> {
  return new Promise((resolve) => {
    const failed = (why: string) => resolve({ ok: false, exitCode: null, message: why, output: "" });
    const payload = JSON.stringify(req);
    const headers = sandboxControlHeaders(url, payload);
    if (headers === null) return failed("This role does not have access to the sandbox controller.");
    const r = request(`${url}/run`, { method: "POST", headers, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as RunReport;
          resolve({ ok: parsed.ok === true, exitCode: typeof parsed.exitCode === "number" ? parsed.exitCode : null, message: String(parsed.message), output: typeof parsed.output === "string" ? parsed.output : "" });
        } catch {
          failed("the runner's answer could not be read");
        }
      });
    });
    r.on("timeout", () => {
      r.destroy();
      failed("the runner did not answer in time");
    });
    r.on("error", () => failed("the runner's controller could not be reached. This role may not be given one, or the app was not started with --serve."));
    r.end(payload);
  });
}
