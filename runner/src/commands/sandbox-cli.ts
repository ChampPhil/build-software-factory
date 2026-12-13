/**
 * sandbox-cli.ts — the command lines for the sandbox subcommands added for
 * fewer and shorter boots: the walkthrough gate and its draft and template,
 * the firewall's refused hosts, and a trial's phase table.
 *
 * Kept out of `cli.ts` so each command reads its flags in one place and can
 * be called from a test with plain arguments.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FIREWALL_AUDIT_LOG, formatEgress, readDeniedHostsFile, type EgressReport } from "./egress.js";
import { finishLineJourneys } from "./env-state.js";
import { loadGuardrails } from "../lib/guardrails.js";
import { openNetworkAt } from "../lib/settings.js";
import { readJourneysFile } from "./journeys.js";
import { formatPhases, MANIFEST_PATH, waysOf, type TrialReport } from "./sandbox.js";
import {
  checkWalkthroughFile,
  formatWalkthroughResult,
  readRequestLog,
  walkthroughTemplate,
  expectedRuntimeChecks,
  type WalkthroughEvidence,
} from "./walkthrough.js";

/** The parsed flags of a command line. */
type Args = Record<string, string | boolean>;

/** Where the agent's container reads the mirrored request log. */
export const AGENT_REQUEST_LOG = "/tmp/gh-aw/agent/bsf/requests.jsonl";

/**
 * A string flag, or the fallback.
 *
 * args: the flags.
 * name: the flag.
 * fallback: the value when the flag is absent.
 */
function flag(args: Args, name: string, fallback: string): string {
  const v = args[name];
  return typeof v === "string" && v !== "" ? v : fallback;
}

/**
 * The manifest's `egress` list and declared `not_exercised` items, or empty lists when it cannot be read.
 *
 * path: the manifest file.
 */
export function manifestEvidence(path: string): { egress: string[]; egressRefused: string[]; notExercised: string[]; screenshotRequired: boolean; hasAddress: boolean } {
  try {
    const m = JSON.parse(readFileSync(path, "utf8")) as {
      egress?: unknown;
      egress_refused?: { host?: unknown }[];
      capabilities?: { not_exercised?: { what?: unknown }[] };
    };
    const ways = waysOf(m as Parameters<typeof waysOf>[0]);
    return {
      // A record that names no way is read as a website would be.
      screenshotRequired: ways.length === 0 || ways.some((w) => w.needsScreenshot),
      hasAddress: ways.length === 0 || ways.some((w) => w.address !== null),
      egress: Array.isArray(m.egress) ? m.egress.filter((h): h is string => typeof h === "string") : [],
      egressRefused: (Array.isArray(m.egress_refused) ? m.egress_refused : []).map((r) => r.host).filter((h): h is string => typeof h === "string"),
      notExercised: (m.capabilities?.not_exercised ?? []).map((n) => n.what).filter((w): w is string => typeof w === "string"),
    };
  } catch {
    return { egress: [], egressRefused: [], notExercised: [], screenshotRequired: true, hasAddress: true };
  }
}

/**
 * `bsf sandbox walkthrough-check`: the Stage 2 gate, its `--draft` for the agent, and its `--template`.
 *
 * The gate and the draft run the same code. The gate reads the request log on
 * the runner, which the agent cannot write; the draft reads the copy mirrored
 * into the agent's folder. Both read the firewall's log when it is there.
 *
 * args: `--file`, `--dir`, `--requests`, `--firewall`, `--manifest`, `--draft`, `--template`.
 * write: where output lines go.
 * Returns the exit code.
 */
export function walkthroughCheckCommand(args: Args, write: (line: string, err: boolean) => void): number {
  const file = flag(args, "file", "/tmp/gh-aw/agent/bsf/walkthrough/report.json");
  const dir = flag(args, "dir", dirname(file));
  if (args["template"] === true) {
    if (existsSync(file)) {
      write(`${file} already exists; it was left as it is`, false);
      return 0;
    }
    const journeys = finishLineJourneys(readJourneysFile(process.cwd()) ?? "");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(walkthroughTemplate(journeys, expectedRuntimeChecks(loadGuardrails(process.cwd()))), null, 2)}\n`);
    write(`wrote a report skeleton with ${journeys.length} journey(s) to ${file}; fill in every FILL IN, then run walkthrough-check --draft`, false);
    return 0;
  }
  const draft = args["draft"] === true;
  const runnerLog = join(process.env["RUNNER_TEMP"] ?? tmpdir(), "bsf-app", "requests.jsonl");
  const requestsPath = flag(args, "requests", draft ? AGENT_REQUEST_LOG : runnerLog);
  const firewallPath = flag(args, "firewall", FIREWALL_AUDIT_LOG);
  const manifest = manifestEvidence(flag(args, "manifest", MANIFEST_PATH));
  const requests = readRequestLog(requestsPath);
  const egress: EgressReport | null = readDeniedHostsFile(firewallPath);
  // With an open network the browser runs on the runner, outside the agent's
  // firewall, so the firewall log holds only the agent's own commands: nothing
  // the app needs, and nothing a person has to account for.
  const open = openNetworkAt();
  const evidence: WalkthroughEvidence = {
    requests,
    ...(open ? {} : { egress, egressAllowed: manifest.egress, egressRefused: manifest.egressRefused }),
    notExercised: manifest.notExercised,
    runtimeChecks: expectedRuntimeChecks(loadGuardrails(process.cwd())),
    expectedJourneys: finishLineJourneys(readJourneysFile(process.cwd()) ?? ""),
    screenshotRequired: manifest.screenshotRequired,
    hasAddress: manifest.hasAddress,
  };
  if (!manifest.hasAddress) write("this product has no address, so no request log or firewall log is read", false);
  else write(requests === null ? `no request log at ${requestsPath}: the app's responses were not recorded` : `request log: ${requests.length} response(s) from ${requestsPath}`, false);
  if (!manifest.hasAddress) { /* said above */ }
  else if (open) write("open network: the browser ran on the runner, so the agent firewall's log is not the app's and is not read", false);
  else if (egress !== null) for (const line of formatEgress(egress, manifest.egress)) write(line, false);
  else write(`no firewall log at ${firewallPath}`, false);
  if (!draft) {
    // Keep the evidence beside the report, so the artifact carries it.
    try {
      mkdirSync(dir, { recursive: true });
      if (requests !== null) copyFileSync(requestsPath, join(dir, "requests.jsonl"));
      if (egress !== null) writeFileSync(join(dir, "egress.json"), `${JSON.stringify(egress, null, 2)}\n`);
    } catch {
      /* the gate's verdict does not depend on the copy */
    }
  }
  const result = checkWalkthroughFile(file, dir, evidence);
  const formatted = formatWalkthroughResult(result);
  if (result.ok) {
    write(draft ? `draft is clean: ${formatted}` : formatted, false);
    return 0;
  }
  write(draft ? `draft is not clean yet — fix these, then run --draft again:\n${formatted}` : formatted, true);
  return 1;
}

/**
 * `bsf sandbox egress --logs DIR [--out PATH] [--manifest PATH]`: the hosts the firewall refused.
 *
 * args: the flags.
 * write: where output lines go.
 * Returns the exit code: 0 whether or not hosts were refused, 1 when there is no log.
 */
export function egressCommand(args: Args, write: (line: string, err: boolean) => void): number {
  const logs = flag(args, "logs", dirname(FIREWALL_AUDIT_LOG));
  const path = logs.endsWith(".jsonl") ? logs : join(logs, "audit.jsonl");
  const report = readDeniedHostsFile(path);
  if (report === null) {
    write(`no firewall log at ${path}`, true);
    return 1;
  }
  const out = flag(args, "out", "egress.json");
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  for (const line of formatEgress(report, manifestEvidence(flag(args, "manifest", MANIFEST_PATH)).egress)) write(line, false);
  write(`written to ${out}`, false);
  return 0;
}

/**
 * Print a trial's phase table from its `trial.json`.
 *
 * path: the trial report.
 * write: where output lines go.
 * Returns the exit code.
 */
export function trialPhasesCommand(path: string, write: (line: string, err: boolean) => void): number {
  if (!existsSync(path)) {
    write(`no trial report at ${path}`, true);
    return 1;
  }
  const t = JSON.parse(readFileSync(path, "utf8")) as TrialReport;
  write(t.summary, false);
  for (const line of formatPhases(t)) write(line, false);
  if ((t.unstable ?? []).length > 0) write(`passed only on the second attempt: ${(t.unstable ?? []).join(", ")}`, false);
  if ((t.healed ?? []).length > 0) write(`restored from the cache, then run for real after a failure: ${(t.healed ?? []).join(", ")}`, false);
  return 0;
}

export function bootDetail(trial: TrialReport): string {
  const lines: string[] = [trial.summary.trim() === "" ? "the boot did not meet the finish line" : trial.summary.trim()];
  lines.push(`The recipe claimed "${trial.claimed}" and the boot reached "${trial.reached}".`);
  for (const step of trial.steps.filter((s) => !s.ok)) {
    lines.push("", `The ${step.step} step failed${step.exit === null ? "" : ` (exit ${step.exit})`}: ${step.command ?? ""}`.trimEnd());
    const tail = step.tail.trim();
    if (tail !== "") lines.push(tail.split("\n").slice(-30).join("\n"));
  }
  if (trial.sign_in !== undefined && !trial.sign_in.ok) lines.push("", `Sign-in did not produce a session: ${trial.sign_in.detail}`);
  for (const probe of (trial.probes ?? []).filter((p) => !p.ok)) {
    const where = probe.path.trim() === "" ? "(no path was requested)" : probe.path;
    lines.push("", `The check "${probe.dependency}" on ${where} did not pass: ${probe.detail}`);
  }
  return lines.join("\n");
}
