/** Local setup commands and the status of their GitHub checks. */
import { GitHub } from "../lib/github.js";
import {
  removeLocalSetupState,
  runSetupComplete,
  runSetupConfirmEnv,
  runSetupLocalStatus,
  runSetupNext,
  runSetupRecordBoot,
} from "./setup-state.js";

const USAGE = [
  "usage:",
  "  bsf setup next [--root DIR]",
  "  bsf setup complete STEP [--note TEXT] [--auto-merge on|off] [--local-hook on|off] [--root DIR]",
  "  bsf setup confirm-env [--note TEXT] [--root DIR]",
  "  bsf setup record-boot --status pass|fail [--stage 1|2] [--error TEXT] [--run-id ID] [--root DIR]",
  "  bsf setup local-status [--root DIR]",
  "  bsf setup reset [--root DIR]",
  "  bsf setup boot [--until STAGE] [--stage auto|boot|walkthrough]   (from your machine: dispatch, wait, download, record)",
  "  bsf setup status [--repo OWNER/NAME] [--json] [--local]",
].join("\n");

/**
 * Run one `bsf setup` subcommand.
 *
 * second: the subcommand, as listed at the top of this file.
 * args: the flags for that subcommand.
 * rest: optional positional arguments after `second` (e.g. step name for `complete`).
 * Returns 0 on success, 1 when a step was started again or blocked, 2 when setup has
 * stopped or the command line is wrong.
 */
export async function setupCommand(
  second: string | undefined,
  args: Record<string, string | boolean>,
  rest: readonly string[] = [],
): Promise<number> {
  const text = (name: string): string => {
    const value = args[name];
    return typeof value === "string" ? value : "";
  };
  const root = text("root") === "" ? process.cwd() : text("root");

  if (second === "next") {
    const result = runSetupNext(root);
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    return result.code;
  }
  if (second === "complete") {
    const stepName = text("step") !== "" ? text("step") : (rest[0] ?? "");
    if (stepName === "") return usage();
    const result = runSetupComplete(root, stepName, {
      ...(text("note") !== "" ? { note: text("note") } : {}),
      ...(text("auto-merge") !== "" ? { autoMerge: text("auto-merge") } : {}),
      ...(text("local-hook") !== "" ? { localHook: text("local-hook") } : {}),
    });
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    return result.code;
  }
  if (second === "confirm-env") {
    const result = runSetupConfirmEnv(root, text("note") !== "" ? text("note") : undefined);
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    return result.code;
  }
  if (second === "record-boot") {
    const stageRaw = text("stage");
    const result = runSetupRecordBoot(root, {
      status: text("status"),
      ...(stageRaw !== "" ? { stage: Number(stageRaw) } : {}),
      ...(text("error") !== "" ? { error: text("error") } : {}),
      ...(text("run-id") !== "" ? { runId: text("run-id") } : {}),
    });
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    return result.code;
  }
  if (second === "local-status" || (second === "status" && args["local"] === true)) {
    const result = runSetupLocalStatus(root);
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    return result.code;
  }
  if (second === "reset") {
    removeLocalSetupState(root);
    process.stdout.write("Reset local setup state (.factory/setup-state.json removed).\n");
    return 0;
  }

  if (second === "status") return statusCommand(text("repo"), args["json"] === true);
  if (second === "boot") {
    const stage = text("stage") === "" ? "auto" : text("stage");
    if (stage !== "auto" && stage !== "boot" && stage !== "walkthrough") return usage();
    const until = text("until");
    const { UNTIL_STAGES, untilProblem } = await import("./sandbox.js");
    if (until !== "" && !(UNTIL_STAGES as readonly string[]).includes(until)) {
      process.stderr.write(`${untilProblem(until)}
`);
      return 2;
    }
    const { realBootWorld, runLocalBoot } = await import("./setup-boot.js");
    return runLocalBoot(root, { stage, ...(until === "" ? {} : { until }) }, realBootWorld(root));
  }

  return usage();
}

/**
 * Print how the command is used.
 *
 * Returns 2, the exit code for a wrong command line.
 */
function usage(): number {
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

/**
 * `bsf setup status`: read the record and what can be seen right now.
 *
 * repo: `owner/name`, or empty to use `GITHUB_REPOSITORY`.
 * json: true to print JSON.
 * Returns 0, or 2 when no repository was named.
 */
async function statusCommand(repo: string, json: boolean): Promise<number> {
  const name = repo !== "" ? repo : process.env["GITHUB_REPOSITORY"] ?? "";
  if (name === "") {
    process.stderr.write("Say which repository: bsf setup status --repo OWNER/NAME\n");
    return 2;
  }
  const gh = new GitHub({ repo: name });
  /**
   * The names in one list GitHub keeps for the repository.
   *
   * path: `actions/secrets` or `actions/variables`.
   * Returns the names, or null when this login may not read the list.
   */
  const names = async (path: "actions/secrets" | "actions/variables"): Promise<readonly string[] | null> => {
    try {
      const got = await gh.get<{ secrets?: { name: string }[]; variables?: { name: string }[] }>(`repos/${name}/${path}?per_page=100`);
      return (got.secrets ?? got.variables ?? []).map((row) => row.name);
    } catch {
      return null;
    }
  };
  const [secrets, variables] = [await names("actions/secrets"), await names("actions/variables")];
  const missing: string[] = [];
  if (variables !== null && !variables.includes("FACTORY_APP_CLIENT_ID")) missing.push("the factory's GitHub App (the variable FACTORY_APP_CLIENT_ID)");
  if (secrets !== null && !secrets.includes("FACTORY_APP_PRIVATE_KEY")) missing.push("the GitHub App's private key (the secret FACTORY_APP_PRIVATE_KEY)");
  if (secrets !== null && !secrets.includes("ANTHROPIC_API_KEY")) missing.push("the model key (the secret ANTHROPIC_API_KEY)");
  if (secrets !== null && !secrets.includes("FACTORY_SANDBOX_ENV")) missing.push("the development environment (the secret FACTORY_SANDBOX_ENV)");

  const running: { name: string; url: string }[] = [];
  for (const status of ["in_progress", "queued"]) {
    try {
      const got = await gh.get<{ workflow_runs?: { name: string; html_url: string }[] }>(`repos/${name}/actions/runs?status=${status}&per_page=50`);
      for (const run of got.workflow_runs ?? []) {
        if (run.name === "factory-setup-check") running.push({ name: `${run.name} (${status === "queued" ? "queued" : "running"})`, url: run.html_url });
      }
    } catch { /* this login may not list runs */ }
  }
  const installed = await gh.setupFinished();
  const state = { installed, missing, running };
  if (json) {
    process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
  } else {
    process.stdout.write(installed ? "Setup is installed on the default branch.\n" : "Setup has not merged into the default branch.\n");
    for (const name of missing) process.stdout.write(`Still needed: ${name}\n`);
    for (const run of running) process.stdout.write(`${run.name}: ${run.url}\n`);
  }
  return 0;
}
