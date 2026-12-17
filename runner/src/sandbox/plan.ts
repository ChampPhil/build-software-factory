import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { minimatch } from "minimatch";
import { loadSandboxRecipe } from "./supervisor.js";
import { loadFactoryConfig } from "../state/store.js";

/** What a job needs to know before it starts: where to run, what to cache, and how long it may take. */
export interface SandboxPlan {
  /** A JSON value for `runs-on`: a string or a list of labels. */
  readonly runsOn: string;
  /** Folders to keep between runs, one per line. Empty when the recipe keeps none. */
  readonly cachePaths: readonly string[];
  /** Changes when the recipe or any file the caches are built from changes. */
  readonly cacheKey: string;
  /** How long one work job may run. */
  readonly timeoutMinutes: number;
}

/** GitHub stops a job on its own hosted machines after six hours whatever it is told. */
export const MAX_JOB_MINUTES = 360;
/** Time for checkout, installing the coding tool, the test machine's setup and the hand-off. */
const SETUP_MARGIN_MINUTES = 20;
const DEFAULT_MINUTES = 90;

/**
 * How long a work job may run: every attempt may spend a full step budget on the builder and again
 * on the verifier, and there may be as many attempts as the settings allow, plus time to get started.
 * A fixed number in the workflow could not follow the settings, and a run it cut short lost its work.
 */
export function jobMinutes(limits: { readonly step_time_budget_sec: number; readonly max_attempts: number }): number {
  const seconds = 2 * limits.step_time_budget_sec * limits.max_attempts;
  return Math.min(MAX_JOB_MINUTES, Math.ceil(seconds / 60) + SETUP_MARGIN_MINUTES);
}

function trackedFiles(repoDir: string): string[] {
  try {
    return execFileSync("git", ["ls-files", "-z"], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 })
      .split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Reads the default branch's recipe and settings. It never fails: a repository with no recipe yet,
 * or one that cannot be read, gets the plain defaults, so the job that asked still starts.
 */
export function planSandbox(repoDir: string): SandboxPlan {
  let runsOn = JSON.stringify("ubuntu-latest");
  let cachePaths: string[] = [];
  let cacheKey = "none";
  try {
    const recipe = loadSandboxRecipe(repoDir);
    runsOn = JSON.stringify(recipe.runs_on);
    cachePaths = recipe.caches.filter((p) => !/[\r\n]/.test(p));
    if (cachePaths.length > 0) {
      const hash = createHash("sha256");
      hash.update(readFileSync(join(repoDir, ".factory", "sandbox", "sandbox.json")));
      const matched = trackedFiles(repoDir).filter((f) => recipe.cache_inputs.some((p) => minimatch(f, p, { dot: true }) || f === p)).sort();
      for (const f of matched) {
        const file = join(repoDir, f);
        if (existsSync(file)) hash.update(`\n${f}\n`).update(readFileSync(file));
      }
      cacheKey = hash.digest("hex").slice(0, 32);
    }
  } catch {
    runsOn = JSON.stringify("ubuntu-latest");
    cachePaths = [];
    cacheKey = "none";
  }
  let timeoutMinutes = DEFAULT_MINUTES;
  try {
    const config = loadFactoryConfig(repoDir);
    timeoutMinutes = jobMinutes(config.limits);
    if (2 * config.limits.step_time_budget_sec * config.limits.max_attempts / 60 + SETUP_MARGIN_MINUTES > MAX_JOB_MINUTES) {
      process.stderr.write(`The settings allow more than ${MAX_JOB_MINUTES / 60} hours of work per item, which is the most GitHub gives one job. A run that long would be cut off by GitHub, not stopped by the factory. Lower the time per step or the number of attempts.\n`);
    }
  } catch { /* settings that cannot be read are reported where they are used */ }
  return { runsOn, cachePaths, cacheKey, timeoutMinutes };
}

/** The plan as lines for a workflow step's output file. A multi-line value needs a delimiter. */
export function planOutput(plan: SandboxPlan): string {
  const delimiter = `bsf_${randomBytes(8).toString("hex")}`;
  return [
    `runs_on=${plan.runsOn}`,
    `cache_key=${plan.cacheKey}`,
    `timeout_minutes=${plan.timeoutMinutes}`,
    `cache_paths<<${delimiter}`,
    ...plan.cachePaths,
    delimiter,
    "",
  ].join("\n");
}
