/**
 * run.mjs — dispatch a real factory setup on the live harness.
 *
 * Purpose:
 *     This is the inner end-to-end loop. It puts a tiny realistic app on a
 *     private GitHub repository, installs the factory there once, and
 *     dispatches the real factory-setup workflows. Those workflows run
 *     Claude Code. Nothing here stubs the writer or uploads a fake round.
 *
 *     `npm test` does not run this file. When a required secret or variable
 *     is missing, this process exits non-zero and names it. A skipped run
 *     is not a pass.
 *
 * Key terms:
 *     - Harness: the private repository the setup runs in. Default
 *       ChampPhil/bsf-live-setup-harness. Override with BSF_HARNESS_REPO.
 *     - Fixture: tests/live/setup/fixture, the synthetic status board.
 *     - Round: the folder one writer run uploads (setup-round-8 for the
 *       journey list, setup-round-9 for the rules, setup-round-1 for the
 *       recipe). Finish downloads that artifact. An empty round is
 *       no-output: finish must retry once, then stop. This driver treats
 *       a missing retry as a factory bug.
 *     - Chain: journeys and rules, then the recipe finish starts, then the
 *       boot finish starts. The driver dispatches the first pair and then
 *       watches the runs the factory itself starts.
 *
 * Required on the harness, names only (values are never printed):
 *     - secret ANTHROPIC_API_KEY
 *     - secret FACTORY_APP_PRIVATE_KEY
 *     - secret FACTORY_SANDBOX_ENV
 *     - variable FACTORY_APP_CLIENT_ID
 *
 * Exports:
 *     None. `node tests/live/setup/run.mjs` is the entry point.
 */

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FACTORY = join(HERE, "..", "..", "..");
const FIXTURE = join(HERE, "fixture");
const REPO = process.env.BSF_HARNESS_REPO ?? "ChampPhil/bsf-live-setup-harness";
const SECRETS = ["ANTHROPIC_API_KEY", "FACTORY_APP_PRIVATE_KEY", "FACTORY_SANDBOX_ENV"];
const VARS = ["FACTORY_APP_CLIENT_ID"];

/**
 * Run a command and keep its text.
 *
 * cmd: the executable.
 * args: arguments.
 * opts.cwd: working directory.
 * opts.allowFail: when true, a non-zero exit is returned instead of thrown.
 * Returns the exit code and the combined output.
 */
function run(cmd, args, opts = {}) {
  const done = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out = `${done.stdout ?? ""}${done.stderr ?? ""}`;
  const code = done.status ?? 1;
  if (code !== 0 && !opts.allowFail) {
    throw new Error(`${cmd} ${args.join(" ")} failed (${code}):\n${out}`);
  }
  return { code, out };
}

/**
 * gh, with the repo flag already the harness.
 *
 * args: arguments after `gh`.
 * opts: passed to run.
 * Returns the exit code and the text.
 */
function gh(args, opts = {}) {
  return run("gh", args, opts);
}

/**
 * Names that are not set on the harness.
 *
 * Returns secret and variable names that `gh` does not list. Values are not read.
 */
function missingCredentials() {
  const secrets = new Set(
    gh(["secret", "list", "--repo", REPO], { allowFail: true }).out
      .split(/\r?\n/)
      .map((line) => line.split("\t")[0]?.trim())
      .filter((name) => name),
  );
  const variables = new Set(
    gh(["variable", "list", "--repo", REPO], { allowFail: true }).out
      .split(/\r?\n/)
      .map((line) => line.split("\t")[0]?.trim())
      .filter((name) => name),
  );
  return [
    ...SECRETS.filter((name) => !secrets.has(name)).map((name) => `secret ${name}`),
    ...VARS.filter((name) => !variables.has(name)).map((name) => `variable ${name}`),
  ];
}

/**
 * Create the harness repository when it does not exist, and clone it.
 *
 * dest: an empty directory to clone into.
 * Returns the checkout path.
 */
function cloneHarness(dest) {
  const seen = gh(["repo", "view", REPO, "--json", "name"], { allowFail: true });
  if (seen.code !== 0) {
    gh(["repo", "create", REPO, "--private", "--description", "Live setup harness for the build software factory. Synthetic app."]);
  }
  const cloned = gh(["repo", "clone", REPO, dest], { allowFail: true });
  if (cloned.code !== 0) {
    mkdirSync(dest, { recursive: true });
    run("git", ["init"], { cwd: dest });
    run("git", ["remote", "add", "origin", `https://github.com/${REPO}.git`], { cwd: dest });
  }
  return dest;
}

/**
 * Copy the fixture and the factory into the checkout, then push when it changed.
 *
 * checkout: the harness clone.
 * The decoy files are copied into gitignored paths and are not committed, so
 * a GitHub checkout does not contain them. The scan's regression for those
 * files is the in-process test, which builds a real git tree.
 */
function pushTree(checkout) {
  // The decoy directory stays out of the harness commit. It is planted
  // afterwards into paths the fixture gitignore already names.
  for (const name of ["package.json", "build.mjs", "README.md", ".gitignore", ".env.example"]) {
    cpSync(join(FIXTURE, name), join(checkout, name));
  }
  cpSync(join(FIXTURE, "src"), join(checkout, "src"), { recursive: true });
  cpSync(join(FIXTURE, "test"), join(checkout, "test"), { recursive: true });
  mkdirSync(join(checkout, "artifacts"), { recursive: true });
  cpSync(join(FIXTURE, "decoy", "dump.ts.txt"), join(checkout, "artifacts", "dump.ts"));
  cpSync(join(FIXTURE, "decoy", "shot.png"), join(checkout, "shot.png"));
  run("node", [join(FACTORY, "skill", "scripts", "install-factory.mjs"), "--into", checkout]);
  run("node", ["--test", "test/home.test.mjs"], { cwd: checkout });
  run("node", ["build.mjs"], { cwd: checkout });
  run("git", ["checkout", "-B", "main"], { cwd: checkout });
  run("git", ["add", "-A"], { cwd: checkout });
  const dirty = run("git", ["diff", "--cached", "--quiet"], { cwd: checkout, allowFail: true });
  if (dirty.code !== 0) {
    run("git", ["commit", "-m", "Install the factory on the live setup harness"], { cwd: checkout });
    run("git", ["push", "-u", "origin", "main"], { cwd: checkout });
  }
}

/**
 * The newest run of one workflow.
 *
 * workflow: the file name, such as factory-setup-journeys.yml.
 * Returns the run id, status, and conclusion, or null when there is no run.
 */
function latestRun(workflow) {
  const listed = gh([
    "run", "list", "--repo", REPO, "--workflow", workflow, "--limit", "1",
    "--json", "databaseId,status,conclusion,createdAt",
  ]);
  const runs = JSON.parse(listed.out);
  return runs[0] ?? null;
}

/**
 * Dispatch a workflow and return the new run id.
 *
 * workflow: the file name.
 * Returns the database id of the run this dispatch started.
 */
function dispatch(workflow) {
  const before = latestRun(workflow);
  gh(["workflow", "run", workflow, "--repo", REPO, "--ref", "main"]);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const run = latestRun(workflow);
    if (run !== null && (before === null || run.databaseId !== before.databaseId)) return run.databaseId;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  }
  throw new Error(`no new run of ${workflow} appeared`);
}

/**
 * Watch a run until it finishes.
 *
 * id: the run id.
 * Returns the conclusion word GitHub uses (success, failure, cancelled).
 */
function watch(id) {
  const done = gh(["run", "watch", String(id), "--repo", REPO, "--exit-status"], { allowFail: true });
  const viewed = gh(["run", "view", String(id), "--repo", REPO, "--json", "conclusion,url"]);
  const view = JSON.parse(viewed.out);
  if (done.code !== 0) {
    process.stderr.write(`run ${id} did not succeed: ${view.url ?? ""}\n${done.out.slice(-4000)}\n`);
  }
  return view.conclusion ?? "unknown";
}

/**
 * Runs of one workflow created after a moment.
 *
 * workflow: the file name.
 * after: ISO timestamp. Runs created before this are ignored.
 * Returns the newest matching run, or null.
 */
function runAfter(workflow, after) {
  const listed = gh([
    "run", "list", "--repo", REPO, "--workflow", workflow, "--limit", "5",
    "--json", "databaseId,status,conclusion,createdAt",
  ]);
  const runs = JSON.parse(listed.out);
  const stamp = Date.parse(after);
  const fresh = runs.filter((run) => Date.parse(run.createdAt) >= stamp - 5000);
  fresh.sort((a, b) => b.databaseId - a.databaseId);
  return fresh[0] ?? null;
}

/**
 * Wait until a workflow has a run that started around `after`, then watch it.
 *
 * workflow: the file name.
 * after: ISO timestamp just before the previous step finished.
 * Returns the conclusion.
 */
function watchStarted(workflow, after) {
  const deadline = Date.now() + 3 * 60_000;
  let run = null;
  while (Date.now() < deadline) {
    run = runAfter(workflow, after);
    if (run !== null) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  }
  if (run === null) throw new Error(`${workflow} did not start`);
  if (run.status === "completed") return run.conclusion ?? "unknown";
  return watch(run.databaseId);
}

function main() {
  const checkout = mkdtempSync(join(tmpdir(), "bsf-harness-"));
  try {
    cloneHarness(checkout);
    pushTree(checkout);
    const missing = missingCredentials();
    if (missing.length > 0) {
      process.stderr.write(
        `Live setup cannot run. The harness ${REPO} is missing:\n${missing.map((name) => `- ${name}`).join("\n")}\n` +
        "Set them on the repository. Do not paste the values into chat.\n",
      );
      process.exitCode = 1;
      return;
    }
    const started = new Date().toISOString();
    const journeys = dispatch("factory-setup-journeys.yml");
    const rules = dispatch("factory-setup-rules.yml");
    const journeysConclusion = watch(journeys);
    const rulesConclusion = watch(rules);
    if (journeysConclusion !== "success" || rulesConclusion !== "success") {
      process.stderr.write(
        `The writer chain did not save both steps (journeys ${journeysConclusion}, rules ${rulesConclusion}).\n` +
        "If the writer left no files, finish must record no-output, retry once, and stop on the same miss. A green writer job with no artifact is a factory bug.\n",
      );
      process.exitCode = 1;
      return;
    }
    const recipe = watchStarted("factory-setup-recipe.yml", started);
    if (recipe !== "success") {
      process.stderr.write(`The recipe step ended ${recipe}.\n`);
      process.exitCode = 1;
      return;
    }
    const boot = watchStarted("factory-setup-boot.yml", started);
    if (boot !== "success") {
      process.stderr.write(`The boot step ended ${boot}.\n`);
      process.exitCode = 1;
      return;
    }
    const status = run("node", [join(FACTORY, "runner", "dist", "cli.js"), "setup", "status", "--repo", REPO], { allowFail: true });
    process.stdout.write(status.out);
    if (status.code !== 0) process.exitCode = status.code;
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
}

main();
