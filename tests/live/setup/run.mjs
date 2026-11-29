/**
 * run.mjs — a full live software-factory setup on a production-shaped app.
 *
 * Purpose:
 *     This is the end-to-end proof that setup works. It resets a private
 *     GitHub repository (the harness) to Ledgerly, an invoicing app with a
 *     Postgres database and seed, sign-in, a browser-side public key,
 *     server secrets, a real test suite, lint, and its own CI. It installs
 *     the factory from this checkout, runs the real settings screen on a
 *     synthetic `.env`, records the decisions, then dispatches
 *     `factory-setup.yml`. Every step after that is a real GitHub Actions
 *     run with a real Claude Code writer. Nothing here stubs the writer.
 *     At the end it checks the setup pull request, merges it, and checks
 *     that the factory is operating on the merged branch.
 *
 * Key terms:
 *     - Harness: the private repository setup runs in. Default
 *       ChampPhil/bsf-live-setup-harness. Override with BSF_HARNESS_REPO.
 *     - Ledgerly: tests/../../fixtures/ledgerly, the synthetic app.
 *     - Synthetic inputs: inputs/ledgerly.env is the developer's `.env`
 *       (every value is made up). DECISIONS below is what the person says
 *       about the names the screen could not settle.
 *     - Decoys: files the scan must not trust: a gitignored `artifacts/`
 *       dump that names a setting no real code reads, and a screenshot.
 *     - Step evidence: one pass/fail line per setup step. The run passes
 *       only when every line passes.
 *
 * Non-obvious behavior:
 *     - The reset commit says `[skip ci]` so the factory's push trigger and
 *       the app's CI do not start by themselves. The driver then starts the
 *       app's CI and `factory-setup.yml` on purpose, in the order a person
 *       would.
 *     - The harness is reset with ordinary commits. This driver never
 *       uninstalls: uninstall deletes the factory's own Actions secrets
 *       (FACTORY_SANDBOX_ENV and the App private keys), which this harness
 *       needs. It leaves ANTHROPIC_API_KEY, which may predate the factory.
 *     - The env screen replaces the harness's FACTORY_SANDBOX_ENV with the
 *       synthetic one. That is the point of the step.
 *
 * Required on the harness, names only (values are never printed):
 *     - secret ANTHROPIC_API_KEY
 *     - secret FACTORY_APP_PRIVATE_KEY
 *     - variable FACTORY_APP_CLIENT_ID
 *
 * Exports:
 *     None. `node tests/live/setup/run.mjs` is the entry point. Not part of
 *     `npm test`. Exit 0 only when every step's evidence passed.
 */

import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FACTORY = join(HERE, "..", "..", "..");
const LEDGERLY = join(FACTORY, "fixtures", "ledgerly");
const INPUT_ENV = join(HERE, "inputs", "ledgerly.env");
const REPO = process.env.BSF_HARNESS_REPO ?? "ChampPhil/bsf-live-setup-harness";
const SECRETS = ["ANTHROPIC_API_KEY", "FACTORY_APP_PRIVATE_KEY"];
const VARS = ["FACTORY_APP_CLIENT_ID"];
const WINDOWS = process.platform === "win32";

/**
 * `--budget-refusal`: before the chain starts, hold most of the month's
 * budget so the parallel writers are refused, and prove setup rides that out.
 */
const REFUSAL = process.argv.includes("--budget-refusal");

/**
 * `--refusal-only` (with `--budget-refusal`): stop once the journeys and rules
 * writers have saved. The rest of the chain is not what this checks, so it is
 * cancelled and any hold it had is released.
 */
const REFUSAL_ONLY = REFUSAL && process.argv.includes("--refusal-only");

/** How many runs of one writer workflow a chain may take. Refusals use some. */
const WRITER_TRIES = REFUSAL ? 5 : 3;

/** What the person answers on the settings screen. Names only, never values. */
const DECISIONS = {
  fake: ["RESEND_API_KEY", "STRIPE_WEBHOOK_SECRET"],
  ignore: ["SENTRY_DSN"],
};

/** Secret-looking values in the synthetic env. None may reach a pull request. */
const SECRET_NAMES = ["NEXTAUTH_SECRET", "STRIPE_SECRET_KEY", "RESEND_API_KEY"];

/** Pass/fail lines, one per thing this run proves. */
const evidence = [];

/**
 * Record one piece of evidence and print it.
 *
 * step: which setup step it belongs to.
 * ok: whether the thing held.
 * detail: one line of what was seen. Never a secret value.
 */
function check(step, ok, detail) {
  evidence.push({ step, ok, detail });
  process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${step}: ${detail}\n`);
}

/**
 * Block the thread for a while. Polling loops use it.
 *
 * ms: how long to wait.
 */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Run a command and keep its text.
 *
 * cmd: the executable.
 * args: arguments.
 * opts.cwd: working directory.
 * opts.env: extra environment variables.
 * opts.input: text for stdin.
 * opts.shell: run through a shell (Windows .cmd launchers and npm).
 * opts.allowFail: when true, a non-zero exit is returned instead of thrown.
 * Returns the exit code and the combined output.
 */
function run(cmd, args, opts = {}) {
  const done = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    env: { ...process.env, ...(opts.env ?? {}) },
    input: opts.input,
    shell: opts.shell ?? false,
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${done.stdout ?? ""}${done.stderr ?? ""}`;
  const code = done.status ?? 1;
  if (code !== 0 && !opts.allowFail) {
    throw new Error(`${cmd} ${args.join(" ")} failed (${code}):\n${out}`);
  }
  return { code, out };
}

/**
 * gh with the given arguments.
 *
 * args: arguments after `gh`.
 * opts: passed to run.
 * Returns the exit code and the text.
 */
function gh(args, opts = {}) {
  return run("gh", args, opts);
}

/**
 * A read-only gh call that tolerates GitHub's short-lived API errors.
 *
 * GitHub answers 404 for a run it has only just created, and sometimes 5xx
 * under load. Reading is safe to repeat; never use this for a command that
 * changes something.
 *
 * args: arguments after `gh`.
 * Returns the text of the first successful call; throws after six misses.
 */
function ghRead(args) {
  let last = "";
  for (let attempt = 0; attempt < 6; attempt++) {
    const done = run("gh", args, { allowFail: true });
    if (done.code === 0) return done.out;
    last = done.out;
    sleep(5000);
  }
  throw new Error(`gh ${args.join(" ")} kept failing:\n${last}`);
}

/**
 * The runner launcher a person's agent would call: the skill's own copy.
 *
 * args: bsf arguments.
 * opts: cwd and env, passed to run.
 * Returns the exit code and the text.
 */
function bsf(args, opts = {}) {
  const launcher = join(FACTORY, "skill", "runner", WINDOWS ? "bsf.cmd" : "bsf");
  return run(launcher, args, { ...opts, shell: WINDOWS });
}

/**
 * Names GitHub lists for the harness, never values.
 *
 * kind: "secret" or "variable".
 * Returns the set of names.
 */
function listedNames(kind) {
  const listed = gh([kind, "list", "--repo", REPO], { allowFail: true });
  return new Set(
    listed.out
      .split(/\r?\n/)
      .map((line) => line.split("\t")[0]?.trim())
      .filter((name) => name),
  );
}

/**
 * Credentials the harness lacks.
 *
 * Returns "secret NAME" and "variable NAME" strings; empty when all exist.
 */
function missingCredentials() {
  const secrets = listedNames("secret");
  const variables = listedNames("variable");
  return [
    ...SECRETS.filter((name) => !secrets.has(name)).map((name) => `secret ${name}`),
    ...VARS.filter((name) => !variables.has(name)).map((name) => `variable ${name}`),
  ];
}

/**
 * Clone the harness, creating the repository when it does not exist.
 *
 * dest: an empty directory to clone into.
 * Returns the checkout path.
 */
function cloneHarness(dest) {
  const seen = gh(["repo", "view", REPO, "--json", "name"], { allowFail: true });
  if (seen.code !== 0) {
    gh(["repo", "create", REPO, "--private", "--description", "Live setup harness for the build software factory. Synthetic app."]);
  }
  gh(["repo", "clone", REPO, dest]);
  run("git", ["config", "user.name", "bsf live harness"], { cwd: dest });
  run("git", ["config", "user.email", "bsf-live-harness@users.noreply.github.com"], { cwd: dest });
  return dest;
}

/**
 * Replace the harness's tree with Ledgerly and a fresh factory install.
 *
 * checkout: the harness clone.
 * Everything but .git is removed first so no frozen sandbox, journeys, or
 * guardrails from an earlier run survive. Dependencies and build output are
 * not copied; the lockfile is.
 * Returns nothing. The change is committed and pushed with [skip ci].
 */
function resetTree(checkout) {
  for (const name of readdirSync(checkout)) {
    if (name === ".git") continue;
    rmSync(join(checkout, name), { recursive: true, force: true });
  }
  const skip = new Set(["node_modules", ".next", "coverage", "next-env.d.ts", "tsconfig.tsbuildinfo", ".env"]);
  cpSync(LEDGERLY, checkout, {
    recursive: true,
    filter: (src) => !skip.has(src.split(/[\\/]/).pop() ?? ""),
  });
  run("node", [join(FACTORY, "skill", "scripts", "install-factory.mjs"), "--into", checkout]);
  // The harness spends real money on every run. The installed $35 ceiling was
  // too low for repeated live runs, so the harness alone is raised to $70
  // (the owner's choice). Each parallel writer holds $12.15 of worst case on
  // top of what is spent, so the headroom matters more than the spend.
  const definition = join(checkout, ".factory/definition/factory.yaml");
  writeFileSync(definition, readFileSync(definition, "utf8").replace(/^(\s*monthly_usd:\s*)\d+\b/m, (_all, lead) => `${lead}70`));
  run("git", ["checkout", "main"], { cwd: checkout, allowFail: true });
  run("git", ["add", "-A"], { cwd: checkout });
  const dirty = run("git", ["diff", "--cached", "--quiet"], { cwd: checkout, allowFail: true });
  if (dirty.code !== 0) {
    run("git", ["commit", "-m", "Reset the live harness to Ledgerly with a fresh factory install [skip ci]"], { cwd: checkout });
    run("git", ["push", "origin", "main"], { cwd: checkout });
  }
}

/**
 * Put this checkout's factory on the harness without touching its setup state.
 *
 * checkout: the harness clone.
 * Re-runs the installer (factory-owned files take the new version; the
 * user's definition and context files are kept) and pushes the result to
 * main with [skip ci]. The setup state lives on its own branch and is not
 * touched, so the steps already saved stay saved.
 * Returns true when anything changed.
 */
function upgradeFactory(checkout) {
  run("git", ["checkout", "main"], { cwd: checkout, allowFail: true });
  run("node", [join(FACTORY, "skill", "scripts", "install-factory.mjs"), "--into", checkout]);
  run("git", ["add", "-A"], { cwd: checkout });
  const dirty = run("git", ["diff", "--cached", "--quiet"], { cwd: checkout, allowFail: true });
  if (dirty.code === 0) return false;
  run("git", ["commit", "-m", "Upgrade the harness's factory to this checkout [skip ci]"], { cwd: checkout });
  run("git", ["push", "origin", "main"], { cwd: checkout });
  return true;
}

/**
 * Make the checkout look like a developer's machine.
 *
 * checkout: the harness clone.
 * Installs dependencies (so the scan must skip node_modules), writes the
 * synthetic `.env`, and plants the decoys in gitignored paths.
 */
function plantLocalState(checkout) {
  run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: checkout, shell: true });
  cpSync(INPUT_ENV, join(checkout, ".env"));
  mkdirSync(join(checkout, "artifacts"), { recursive: true });
  writeFileSync(
    join(checkout, "artifacts", "dump.ts"),
    "// A pasted debug dump. No real code reads this name.\nexport const leaked = process.env.DUMP_ONLY_DECOY_NAME;\n",
  );
  writeFileSync(join(checkout, "tmp-shot.png"), Buffer.from("89504e470d0a1a0a", "hex"));
}

/**
 * Dispatch a workflow on main and return the run it started.
 *
 * workflow: the file name.
 * Returns the database id of the new run.
 */
function dispatch(workflow) {
  const before = latestRun(workflow);
  gh(["workflow", "run", workflow, "--repo", REPO, "--ref", "main"]);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const row = latestRun(workflow);
    if (row !== null && (before === null || row.databaseId !== before.databaseId)) return row.databaseId;
    sleep(2000);
  }
  throw new Error(`no new run of ${workflow} appeared`);
}

/**
 * Parse the JSON a `gh` command printed.
 *
 * text: the command's output. `gh pr view` and `gh pr checks` print a plain
 *   "hint:" paragraph before or after the JSON, which breaks a bare parse.
 * Returns the parsed value, read from the first line that starts the JSON.
 */
function jsonOf(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*[[{]/.test(l));
  if (start < 0) throw new Error(`no JSON in gh output: ${text.slice(0, 200)}`);
  const body = lines.slice(start).join("\n");
  for (let end = lines.length; end > start; end--) {
    try {
      return JSON.parse(lines.slice(start, end).join("\n"));
    } catch { /* drop one more trailing line and try again */ }
  }
  return JSON.parse(body);
}

/**
 * The newest run of one workflow.
 *
 * workflow: the file name.
 * Returns the run id, status, conclusion and time, or null when none exists.
 */
function latestRun(workflow) {
  const listed = ghRead([
    "run", "list", "--repo", REPO, "--workflow", workflow, "--limit", "1",
    "--json", "databaseId,status,conclusion,createdAt",
  ]);
  return JSON.parse(listed)[0] ?? null;
}

/**
 * Wait for one run to end.
 *
 * id: the run id.
 * minutes: how long to wait before giving up.
 * Returns the conclusion word GitHub uses, or "timeout".
 */
function waitRun(id, minutes = 30) {
  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    const view = JSON.parse(ghRead(["run", "view", String(id), "--repo", REPO, "--json", "status,conclusion"]));
    if (view.status === "completed") return view.conclusion ?? "unknown";
    sleep(15_000);
  }
  return "timeout";
}

/**
 * Wait until a finish job has saved its step, following the factory's retries.
 *
 * workflow: the file name.
 * after: ISO timestamp. Runs created before this are ignored.
 * finishName: text the finish job's name contains.
 * tries: how many runs of this workflow to follow. Three matches the
 *     factory's stop-after-three rule.
 * Returns how many runs it took (1 is first try), or 0 when none saved.
 * A run whose finish job failed or was skipped is a miss; the next run of
 * the same workflow is the factory's own retry.
 */
function savedFinish(workflow, after, finishName, tries = 3) {
  const seen = new Set();
  let since = after;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const deadline = Date.now() + 60 * 60_000;
    let row = null;
    while (Date.now() < deadline) {
      const listed = ghRead([
        "run", "list", "--repo", REPO, "--workflow", workflow, "--limit", "8",
        "--json", "databaseId,status,conclusion,createdAt",
      ]);
      const stamp = Date.parse(since);
      const fresh = JSON.parse(listed)
        .filter((r) => !seen.has(r.databaseId) && Date.parse(r.createdAt) >= stamp - 5000)
        .sort((a, b) => a.databaseId - b.databaseId);
      if (fresh.length > 0) {
        row = fresh[0];
        break;
      }
      // A stopped setup starts no retry. Waiting an hour for one hid a stop
      // for 25 minutes once, so say it as soon as it is true.
      const status = setupStatus();
      if (/Step: stopped/.test(status)) {
        process.stderr.write(`setup stopped while waiting for ${workflow}:\n${status.split(/\r?\n/).slice(0, 4).join("\n")}\n`);
        return 0;
      }
      sleep(20_000);
    }
    if (row === null) return 0;
    seen.add(row.databaseId);
    if (row.status !== "completed") waitRun(row.databaseId, 60);
    const view = JSON.parse(ghRead(["run", "view", String(row.databaseId), "--repo", REPO, "--json", "jobs"]));
    const job = (view.jobs ?? []).find((j) => String(j.name).includes(finishName));
    if (job?.conclusion === "success") return attempt;
    since = row.createdAt;
    process.stderr.write(`${workflow} run ${row.databaseId}: finish ${job?.conclusion ?? "missing"}. Waiting for the retry.\n`);
  }
  return 0;
}

/**
 * Read a file from a branch of the harness.
 *
 * path: the file path.
 * ref: the branch or sha.
 * Returns the text, or null when the file is not there.
 */
function readRemote(path, ref) {
  const got = gh(["api", `repos/${REPO}/contents/${path}?ref=${encodeURIComponent(ref)}`, "--jq", ".content"], { allowFail: true });
  if (got.code !== 0) return null;
  return Buffer.from(got.out.replace(/\s/g, ""), "base64").toString("utf8");
}

/**
 * The setup record, read with the skill's own runner.
 *
 * Returns the text `bsf setup status` printed.
 */
function setupStatus() {
  return bsf(["setup", "status", "--repo", REPO], { allowFail: true }).out;
}

/**
 * Step 1: the repository is Ledgerly, and its own CI is green.
 *
 * Returns nothing; evidence is recorded.
 */
function proveFixtureCi() {
  const id = dispatch("ci.yml");
  const conclusion = waitRun(id, 25);
  check("fixture", conclusion === "success", `Ledgerly's own CI (Postgres, seed, build, sign-in smoke) ended ${conclusion}`);
}

/**
 * Step 2: the settings screen, run the way the skill runs it.
 *
 * checkout: the harness clone with the synthetic .env.
 * Returns nothing; evidence is recorded.
 */
function proveEnvScreen(checkout) {
  const before = Date.now();
  const screen = () =>
    run("node", [join(FACTORY, "skill", "scripts", "env-screen.mjs"), "--development", "--repo", REPO, "--root", checkout], { allowFail: true });
  const first = screen();
  const text = first.out;
  check("env screen", /Scanning the repo for settings/.test(text), "printed the scanning line immediately");
  check("env screen", first.code === 2, `exit ${first.code} (2 means names are waiting)`);
  check("env screen", /STRIPE_WEBHOOK_SECRET/.test(text) && /SENTRY_DSN/.test(text), "named the two settings the env file lacks");
  check("env screen", !/DUMP_ONLY_DECOY_NAME/.test(text), "ignored the gitignored artifacts/ decoy");
  check("env screen", !/synthetic/i.test(text), "printed no value from the env file");
  const saved = gh(["secret", "list", "--repo", REPO, "--json", "name,updatedAt"]).out;
  const secret = JSON.parse(saved).find((s) => s.name === "FACTORY_SANDBOX_ENV");
  check("env screen", secret !== undefined && Date.parse(secret.updatedAt) >= before - 60_000, "saved the env file as FACTORY_SANDBOX_ENV");
  const applied = bsf(["env", "apply"], {
    cwd: checkout,
    env: { DECISIONS: JSON.stringify(DECISIONS), GITHUB_REPOSITORY: REPO, RESUME: "false" },
    allowFail: true,
  });
  check("env decisions", applied.code === 0, `env apply exit ${applied.code}: ${applied.out.trim().split(/\r?\n/).pop() ?? ""}`);
  const second = screen();
  check("env decisions", second.code === 0, `screen again after the decisions: exit ${second.code}`);
}

/**
 * Step 3: the long job, driven through factory-setup.yml like a person's agent does.
 *
 * Returns the ISO time the run was dispatched, or null when it could not be.
 */
function proveChain() {
  const started = new Date().toISOString();
  const kick = dispatch("factory-setup.yml");
  const conclusion = waitRun(kick, 15);
  check("start", conclusion === "success", `factory-setup.yml (ready and start) ended ${conclusion}`);
  // A green factory-setup run can still have decided not to start (a doctor
  // fault, a settings hold). Waiting an hour for a journeys run that is not
  // coming hides that, so say it after four minutes.
  const began = Date.now();
  let first = null;
  while (Date.now() - began < 4 * 60_000 && first === null) {
    const row = latestRun("factory-setup-journeys.yml");
    if (row !== null && Date.parse(row.createdAt) >= Date.parse(started) - 5000) first = row;
    else sleep(10_000);
  }
  if (first === null) {
    const log = gh(["run", "view", String(kick), "--repo", REPO, "--log"], { allowFail: true }).out;
    const why = log.split(/\r?\n/).filter((l) => /broken|degraded|missing:|waiting|settings/i.test(l)).slice(0, 6).join(" | ");
    check("start", false, `no journeys run began within four minutes. The setup run said: ${why || "(nothing matched)"}`);
    return null;
  }
  const steps = [
    ["journeys", "factory-setup-journeys.yml", "Save the journey list", WRITER_TRIES],
    ["rules", "factory-setup-rules.yml", "Save the standard rules", WRITER_TRIES],
    ["recipe", "factory-setup-recipe.yml", "Save the recipe", 3],
  ];
  for (const [name, workflow, finish, tries] of steps) {
    const took = savedFinish(workflow, started, finish, tries);
    check(name, took > 0, took > 0 ? `saved by a real Claude run (run ${took} of ${tries})` : "no run saved this step");
    if (took === 0) return null;
    if (REFUSAL_ONLY && name === "rules") return null;
  }
  let boot = 0;
  let after = started;
  for (let attempt = 1; attempt <= 3 && boot === 0; attempt++) {
    boot = savedFinish("factory-setup-boot.yml", after, "Boot the private copy", 1) > 0 ? attempt : 0;
    after = new Date().toISOString();
  }
  check("boot", boot > 0, boot > 0 ? `the private copy met the finish line (boot ${boot})` : "no boot met the finish line");
  return boot > 0 ? started : null;
}

/**
 * Step 4: the pull request, from status through the secret scan.
 *
 * Returns { number, branch } when a pull request exists, else null.
 */
function provePullRequest() {
  let status = "";
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    status = setupStatus();
    if (/Step: done/.test(status) && /Pull request: #\d+/.test(status)) break;
    sleep(20_000);
  }
  const number = Number(/Pull request: #(\d+)/.exec(status)?.[1] ?? 0);
  check("pull request", number > 0 && /Step: done/.test(status), `setup status ${number > 0 ? `is done with pull request #${number}` : "never reached done"}`);
  if (number === 0) return null;
  const pr = jsonOf(gh(["pr", "view", String(number), "--repo", REPO, "--json", "headRefName,files"]).out);
  const branch = pr.headRefName;
  const files = pr.files.map((f) => f.path);
  process.stdout.write(`      files: ${files.join(", ")}\n`);

  const journeysText = readRemote(".factory/definition/context/journeys.json", branch);
  check("journeys", journeysText !== null, "journeys.json is in the pull request");
  if (journeysText !== null) {
    const parsed = JSON.parse(journeysText);
    const journeys = parsed.journeys ?? [];
    const all = JSON.stringify(journeys).toLowerCase();
    check("journeys", journeys.length >= 4, `${journeys.length} journeys listed`);
    check("journeys", journeys.some((j) => j.signed_in === true), "at least one journey is signed in");
    check("journeys", /sign.?in|log.?in/.test(all), "a sign-in journey exists");
    check("journeys", /invoice/.test(all) && /billing/.test(all), "journeys cover invoices and billing");
  }

  const manifestText = readRemote(".factory/sandbox/manifest.json", branch);
  check("recipe", manifestText !== null, "the recipe (manifest.json) is in the pull request");
  if (manifestText !== null) {
    const manifest = JSON.parse(manifestText);
    const flat = JSON.stringify(manifest).toLowerCase();
    check("recipe", /postgres/.test(flat), "the recipe runs a Postgres service");
    check("recipe", typeof manifest.commands?.seed === "string", "the recipe seeds the database");
    check("recipe", /sign_in|signin/.test(flat), "the recipe mints a signed-in session");
    check("recipe", manifest.tier === "renders" || manifest.tier === "journeys", `tier is ${manifest.tier}`);
  }

  const diff = gh(["pr", "diff", String(number), "--repo", REPO]).out;
  const env = readFileSync(INPUT_ENV, "utf8");
  const leaked = SECRET_NAMES.filter((name) => {
    const value = new RegExp(`^${name}=(.+)$`, "m").exec(env)?.[1];
    return value !== undefined && diff.includes(value);
  });
  check("pull request", leaked.length === 0, leaked.length === 0 ? "no synthetic secret value is in the diff" : `LEAKED: ${leaked.join(", ")}`);
  return { number, branch };
}

/**
 * Step 5: green checks, merge, and an operating factory on main.
 *
 * pr: the pull request from provePullRequest.
 * Returns nothing; evidence is recorded.
 */
function proveMerge(pr) {
  const deadline = Date.now() + 40 * 60_000;
  let verdict = "pending";
  let approved = false;
  while (Date.now() < deadline) {
    const checksOut = gh(["pr", "checks", String(pr.number), "--repo", REPO, "--json", "name,bucket"], { allowFail: true }).out;
    const rows = checksOut.trim() === "" ? [] : jsonOf(checksOut);
    // factory/policy waits for a trusted human by design: it is the one step
    // setup leaves to a person. Once every other check has finished, approve
    // as the repository owner (the PR's author is the factory's App, so the
    // owner is a different, trusted person) and wait for policy to clear.
    const others = rows.filter((r) => r.name !== "factory/policy");
    const policy = rows.find((r) => r.name === "factory/policy");
    if (!approved && policy?.bucket === "pending" && others.length > 0 && !others.some((r) => r.bucket === "pending")) {
      const ok = !others.some((r) => r.bucket === "fail");
      check("policy", ok, ok ? "every check but factory/policy is green and policy is waiting for a trusted human, by design" : `red: ${others.filter((r) => r.bucket === "fail").map((r) => r.name).join(", ")}`);
      if (!ok) { verdict = "red"; break; }
      const review = gh(["pr", "review", String(pr.number), "--repo", REPO, "--approve", "--body", "Approved by the repository owner (the setup PR's one human step)."], { allowFail: true });
      check("policy", review.code === 0, review.code === 0 ? "the owner approved the setup PR" : review.out.trim().slice(0, 300));
      if (review.code !== 0) { verdict = "red: could not approve"; break; }
      approved = true;
    }
    if (rows.length > 0 && !rows.some((r) => r.bucket === "pending")) {
      verdict = rows.some((r) => r.bucket === "fail") ? `red: ${rows.filter((r) => r.bucket === "fail").map((r) => r.name).join(", ")}` : "green";
      break;
    }
    sleep(20_000);
  }
  check("pull request", verdict === "green", `checks ${verdict}`);
  if (verdict !== "green") return;
  const merged = gh(["pr", "merge", String(pr.number), "--repo", REPO, "--squash", "--delete-branch"], { allowFail: true });
  check("merge", merged.code === 0, merged.code === 0 ? "setup pull request merged" : merged.out.trim());
  if (merged.code !== 0) return;

  const fresh = mkdtempSync(join(tmpdir(), "bsf-merged-"));
  try {
    gh(["repo", "clone", REPO, fresh]);
    const doctor = bsf(["doctor", "--repo", REPO, "--root", fresh], { cwd: fresh, allowFail: true });
    check("operational", doctor.code === 0, `bsf doctor on merged main exited ${doctor.code}`);
    check("operational", existsSync(join(fresh, ".factory", "sandbox", "manifest.json")), "the frozen recipe is on main");
    const status = setupStatus();
    check("operational", /Step: done/.test(status), "setup status still says done");
    sleep(60_000);
    const runs = JSON.parse(gh(["run", "list", "--repo", REPO, "--branch", "main", "--limit", "10", "--json", "name,conclusion,status"]).out);
    const red = runs.filter((r) => r.status === "completed" && r.conclusion === "failure").map((r) => r.name);
    check("operational", red.length === 0, red.length === 0 ? "no failed run on main after the merge" : `failed on main: ${red.join(", ")}`);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

/**
 * Run the whole live setup and print the evidence table.
 *
 * Returns nothing. Sets a non-zero exit code on any failed evidence.
 */
/**
 * The environment the runner needs to reach the harness's budget record.
 *
 * Returns GITHUB_REPOSITORY and a token from the signed-in `gh`. The token is
 * only passed to the child process; it is never printed.
 */
function budgetEnv() {
  return { GITHUB_REPOSITORY: REPO, GH_TOKEN: gh(["auth", "token"]).out.trim() };
}

/**
 * Hold most of the month's budget on the harness, so a writer's own hold is refused.
 *
 * checkout: the harness clone; the runner reads its factory.yaml for the limit.
 * Returns the key of the planted hold, or null when the hold was not made.
 * The hold is a pretend step of the setup pipeline, sized by a credit cap of
 * 2900 (about $30). With about $30 already spent and a $70 month, a writer's
 * $12.15 no longer fits. The key is new each time, because a released key is
 * remembered as settled and can never be held again.
 */
function plantBudgetHold(checkout) {
  const key = `refusal-probe-${Date.now()}`;
  const done = bsf(
    ["budget", "reserve", "--key", key, "--pipeline", "setup", "--role", "setup", "--model", "claude-sonnet-5-5", "--cap", "2900"],
    { cwd: checkout, env: budgetEnv(), allowFail: true },
  );
  check("planted hold", done.code === 0 && /reserved/.test(done.out), done.out.trim().split(/\r?\n/).pop() ?? "");
  return done.code === 0 ? key : null;
}

/**
 * Let go of a planted hold without charging anything.
 *
 * checkout: the harness clone.
 * key: the key `plantBudgetHold` returned.
 * Returns the line the runner printed. Safe to call twice.
 */
function releaseBudgetHold(checkout, key) {
  const done = bsf(["budget", "settle", "--key", key, "--not-run"], { cwd: checkout, env: budgetEnv(), allowFail: true });
  return done.out.trim().split(/\r?\n/).pop() ?? "";
}

/**
 * The failures the factory has recorded for the two parallel writers.
 *
 * since: ISO time the probe began. Older failures belong to an earlier run.
 * Returns { journeys, rules, stage }: each a list of the failure codes in a
 * row, and the stage word, read from the setup record on the data ref.
 */
function recordedFailures(since) {
  const text = readRemote("env/setup.json", "refs/factory/data");
  if (text === null) return { journeys: [], rules: [], stage: "none" };
  const record = JSON.parse(text);
  // Only failures from after the probe began count: the record still holds
  // the last run's failures until the new start clears them, and counting
  // those once made the watcher let the hold go at once.
  const stamp = Date.parse(since);
  const codes = (step) => (record.failures?.[step] ?? []).filter((f) => Date.parse(f.at) >= stamp).map((f) => f.code);
  const lastAt = Date.parse(record.last_failure?.at ?? "1970-01-01T00:00:00Z");
  return {
    journeys: codes("journeys"),
    rules: codes("rules"),
    stage: record.stage === "stopped" && lastAt >= stamp ? "stopped" : record.stage ?? "none",
    detail: record.last_failure?.detail ?? "",
  };
}

/**
 * Watch the record from a second process, and let the hold go at the right moment.
 *
 * checkout, key: as above.
 * out: a file the result is written to as JSON.
 * since: ISO time the probe began; failures before it are ignored.
 * The main process is busy following the chain, so this runs beside it. It
 * waits for one writer to have been refused twice in a row (the case that
 * used to stop setup), checks that setup did not stop, then releases the hold
 * quickly: a third refusal in a row is meant to stop setup, and the retry
 * after the second takes about a minute to reach its own hold. Polls every
 * eight seconds for that reason.
 */
function watchRefusals(checkout, key, out, since) {
  const result = { seenTwice: false, stoppedAtTwo: null, journeys: [], rules: [], released: null, note: "" };
  const deadline = Date.now() + 40 * 60_000;
  while (Date.now() < deadline) {
    const now = recordedFailures(since);
    result.journeys = now.journeys;
    result.rules = now.rules;
    if (now.stage === "stopped") {
      result.stoppedAtTwo = now.journeys.length < 3 && now.rules.length < 3;
      result.note = `setup stopped with ${now.journeys.length} journeys and ${now.rules.length} rules failures`;
      break;
    }
    if (now.journeys.length >= 2 || now.rules.length >= 2) {
      result.seenTwice = true;
      result.stoppedAtTwo = false;
      result.detail = now.detail;
      break;
    }
    sleep(8000);
  }
  result.released = releaseBudgetHold(checkout, key);
  writeFileSync(out, JSON.stringify(result));
}

/**
 * Start the watcher as a second process, so the chain can be followed meanwhile.
 *
 * checkout, key: as above.
 * out: the file the watcher writes its result to.
 */
function startRefusalWatcher(checkout, key, out) {
  const since = new Date().toISOString();
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--watch-refusals", checkout, key, out, since], {
    stdio: "ignore",
    env: process.env,
    windowsHide: true,
  });
  child.unref();
}

/**
 * Prove what the watcher saw: the budget was named, setup did not stop, setup recovered.
 *
 * out: the watcher's result file.
 * Returns nothing; evidence is recorded.
 */
function proveRefusals(out) {
  if (!existsSync(out)) {
    check("budget refusal", false, "the watcher wrote no result");
    return;
  }
  const seen = JSON.parse(readFileSync(out, "utf8"));
  const all = [...seen.journeys, ...seen.rules];
  check("budget refusal seen twice", seen.seenTwice, `journeys failures: [${seen.journeys.join(", ")}]; rules failures: [${seen.rules.join(", ")}]`);
  check(
    "refusals are named, not 'no output'",
    all.length > 0 && all.every((code) => code === "budget-refused"),
    `codes recorded while the hold was in place: ${[...new Set(all)].join(", ") || "(none)"}`,
  );
  check("setup did not stop at two refusals", seen.stoppedAtTwo === false, seen.note === "" ? "setup was still running when the hold was released" : seen.note);
  check("the hold was let go", /not run|released|already/i.test(String(seen.released)), String(seen.released));
}

/**
 * Cancel every run still going on the harness and release the holds they took.
 *
 * checkout: the harness clone.
 * Used when a check stops the chain early, so nothing keeps spending or holding.
 */
function stopEverything(checkout) {
  for (const status of ["in_progress", "queued"]) {
    const listed = JSON.parse(ghRead(["run", "list", "--repo", REPO, "--status", status, "--json", "databaseId"]));
    for (const row of listed) gh(["run", "cancel", String(row.databaseId), "--repo", REPO], { allowFail: true });
  }
  sleep(20_000);
  const text = readRemote("budget.json", "refs/factory/data");
  const held = text === null ? [] : (JSON.parse(text).inflight ?? []).map((f) => f.key);
  for (const key of held) releaseBudgetHold(checkout, key);
  process.stdout.write(`stopped the chain; released ${held.length} hold(s)\n`);
}

function main() {
  if (process.argv.includes("--watch-refusals")) {
    const at = process.argv.indexOf("--watch-refusals");
    watchRefusals(process.argv[at + 1], process.argv[at + 2], process.argv[at + 3], process.argv[at + 4]);
    return;
  }
  const missing = missingCredentials();
  if (missing.length > 0) {
    process.stderr.write(
      `Live setup cannot run. The harness ${REPO} is missing:\n${missing.map((name) => `- ${name}`).join("\n")}\n` +
      "Set them on the repository. Do not paste the values into chat.\n",
    );
    process.exitCode = 1;
    return;
  }
  const sha = run("git", ["rev-parse", "--short", "HEAD"], { cwd: FACTORY }).out.trim();
  process.stdout.write(`factory ${sha} -> ${REPO}\n`);
  // `--from boot|pr` re-runs only the late steps of a chain that already
  // saved its earlier ones. Fixing the last step must not cost the whole
  // chain again: it is ~25 minutes and real money each time.
  const fromIndex = process.argv.indexOf("--from");
  if (fromIndex !== -1) {
    const from = process.argv[fromIndex + 1];
    if (from !== "boot" && from !== "pr") {
      process.stderr.write("--from takes boot or pr\n");
      process.exitCode = 1;
      return;
    }
    const checkout = mkdtempSync(join(tmpdir(), "bsf-harness-"));
    try {
      cloneHarness(checkout);
      const upgraded = upgradeFactory(checkout);
      check("upgrade", true, upgraded ? "the harness runs this checkout's factory now; saved setup state is untouched" : "the harness already runs this checkout's factory");
      const started = new Date().toISOString();
      const first = dispatch(`factory-setup-${from}.yml`);
      if (from === "boot") {
        check("boot", savedFinish("factory-setup-boot.yml", started, "Boot the private copy", 1) > 0, "the private copy met the finish line");
      }
      // The boot's finish starts the pull-request step by itself.
      const began = Date.now();
      let prRun = from === "pr" ? first : null;
      while (prRun === null && Date.now() - began < 5 * 60_000) {
        const row = latestRun("factory-setup-pr.yml");
        if (row !== null && Date.parse(row.createdAt) >= Date.parse(started) - 5000) prRun = row.databaseId;
        else sleep(10_000);
      }
      if (prRun === null) check("pull request", false, "no pull-request step began after the boot");
      else {
        const done = waitRun(prRun, 30);
        check("pull request", done === "success", `factory-setup-pr.yml ended ${done}`);
        const pr = provePullRequest();
        if (pr !== null) proveMerge(pr);
      }
    } catch (err) {
      check("driver", false, String(err instanceof Error ? err.message : err).slice(0, 600));
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
    const failedFrom = evidence.filter((e) => !e.ok);
    process.stdout.write(`\n${evidence.length - failedFrom.length} passed, ${failedFrom.length} failed\n`);
    if (failedFrom.length > 0) process.exitCode = 1;
    return;
  }
  // `--resume-pr` picks up a run whose chain already reached a pull request
  // (the driver itself died after that point): it proves the pull request and
  // the merge only, and starts nothing, resets nothing.
  if (process.argv.includes("--resume-pr")) {
    try {
      const pr = provePullRequest();
      if (pr !== null) proveMerge(pr);
    } catch (err) {
      check("driver", false, String(err instanceof Error ? err.message : err).slice(0, 600));
    }
    const failedOnResume = evidence.filter((e) => !e.ok);
    process.stdout.write(`\n${evidence.length - failedOnResume.length} passed, ${failedOnResume.length} failed\n`);
    if (failedOnResume.length > 0) process.exitCode = 1;
    return;
  }
  const checkout = mkdtempSync(join(tmpdir(), "bsf-harness-"));
  try {
    cloneHarness(checkout);
    resetTree(checkout);
    plantLocalState(checkout);
    proveFixtureCi();
    proveEnvScreen(checkout);
    let heldKey = null;
    const watched = join(checkout, "..", `refusals-${Date.now()}.json`);
    if (REFUSAL) {
      heldKey = plantBudgetHold(checkout);
      if (heldKey !== null) startRefusalWatcher(checkout, heldKey, watched);
    }
    try {
      if (proveChain() !== null) {
        const pr = provePullRequest();
        if (pr !== null) proveMerge(pr);
      }
    } finally {
      // Never leave a pretend hold on the harness's budget.
      if (heldKey !== null) {
        releaseBudgetHold(checkout, heldKey);
        proveRefusals(watched);
      }
      if (REFUSAL_ONLY) stopEverything(checkout);
    }
  } catch (err) {
    check("driver", false, String(err instanceof Error ? err.message : err).slice(0, 600));
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
  const failed = evidence.filter((e) => !e.ok);
  process.stdout.write(`\n${evidence.length - failed.length} passed, ${failed.length} failed\n`);
  if (failed.length > 0) process.exitCode = 1;
}

main();
