import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitHub } from "../lib/github.js";

const exec = promisify(execFile);

/**
 * `bsf gates tests` — Gate 2's test half.
 *
 * Where the repo already has a CI check that runs its tests on the factory's
 * branches, this reads that check's result for the same commit rather than
 * running the suite again: the team's CI is the authority on whether the
 * team's tests pass, and running them twice doubles the minutes for no extra
 * information. If that check has not reported within the wait, the gate runs
 * the tests itself — a check that never arrives must not read as a pass
 * (doc 06).
 */

export interface TestsGateOptions {
  readonly gh: GitHub;
  readonly commit: string;
  /** The repo's own test check, from factory.yaml's `existing_ci.test_check`. */
  readonly existingCheck: string | null;
  /** The command to run when there is no check to read, or it never arrives. */
  readonly command: string | null;
  readonly root: string;
  /**
   * The environment to run the command in: the sandbox's closed environment.
   * Absent only in tests; the CLI always passes it.
   */
  readonly env?: Record<string, string>;
  /**
   * Starts what running the tests needs, when it was not started up front
   * because the repo's own check was expected to answer. Returns the
   * environment to run them in.
   */
  readonly prepare?: () => Promise<Record<string, string> | undefined>;
  readonly waitMs?: number;
  readonly pollMs?: number;
  /** Injected in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export type TestsGateResult = {
  readonly conclusion: "success" | "failure" | "neutral";
  readonly source: "existing_check" | "ran_tests" | "no_tests";
  readonly summary: string;
  readonly detail?: string;
};

interface CheckRun {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

/**
 * Whether a sandbox test command throws tests away and can still exit 0.
 *
 * A product verification that ran `pytest -k`, `--deselect`, a
 * `PYTEST_ADDOPTS` that deselects, or `--ignore` on a test directory did not
 * run the suite. That is a failed sandbox, not a pass.
 *
 * @param command - the manifest test or coverage command
 * @param env - the closed environment, where PYTEST_ADDOPTS may hide a deselect
 */
export function testCommandDropsTests(
  command: string,
  env?: Readonly<Record<string, string>>,
): string | null {
  const addopts = env?.["PYTEST_ADDOPTS"] ?? "";
  const blob = `${command}\n${addopts}`;
  if (/--deselect(?:\s|=|$)/.test(blob)) {
    return "the sandbox test command deselects tests (`--deselect`), so a green run would not be the suite";
  }
  const subset = subsetSelected(command);
  if (subset !== null) {
    return `the sandbox test command selects a ${subset.runner} subset (${subset.what}), so a green run would not be the suite`;
  }
  if (addopts !== "") {
    const fromEnv = subsetSelected(`pytest ${addopts}`);
    if (fromEnv !== null) {
      return `PYTEST_ADDOPTS selects a ${fromEnv.runner} subset (${fromEnv.what}), so a green run would not be the suite`;
    }
  }
  if (/\bPYTEST_ADDOPTS\b=.*(?:--deselect|(?:^|\s)-k(?:\s|=))/.test(command)) {
    return "PYTEST_ADDOPTS in the test command deselects tests, so a green run would not be the suite";
  }
  const ignored = ignoredTestDirs(blob);
  if (ignored.length > 0) {
    return `the sandbox test command ignores test paths (${ignored.join(", ")}), so a green run would not be the suite`;
  }
  return null;
}

/**
 * How one runner is told to run only part of the suite.
 *
 * `detect` finds the runner in one shell segment; selectors are looked for only
 * in the text after it, so `python -m coverage run -m pytest` is not read as a
 * `-m` marker selection. A flag ending in `=` (`-Dtest=`, `N=`) needs a value.
 */
interface SubsetSelector {
  readonly runner: string;
  readonly detect: RegExp;
  readonly flags: readonly string[];
  /** A bare argument that names a path, pattern or `file:line` to run. */
  readonly positional?: {
    readonly label: string;
    /** Subcommand words that are not a filter (`vitest run`). */
    readonly skip?: readonly string[];
    /** Flags whose next argument is their value, not a filter. */
    readonly valueFlags: readonly string[];
    /** When set, only arguments matching this count as a filter. */
    readonly accept?: RegExp;
  };
}

const JS_VALUE_FLAGS = [
  "-c", "--config", "--reporter", "--reporters", "--maxWorkers", "-w", "--shard", "--rootDir",
  "--roots", "--projects", "--project", "--root", "-r", "--outputFile", "--testEnvironment",
  "--environment", "--testTimeout", "--pool", "--coverageDirectory", "--coverageReporters",
  "--coverageProvider", "--coverage.provider", "--setupFiles", "--env", "--logHeapUsage",
];

/**
 * The runners the sandbox safeguard knows, one row each. Every flag was checked
 * against that runner's own documentation (FeedbackV3Implementation.md 16.7).
 * Not here on purpose: the JUnit Console Launcher and rake `TEST=`, which were
 * not verified.
 */
const SUBSET_SELECTORS: readonly SubsetSelector[] = [
  {
    runner: "pytest",
    detect: /\b(?:pytest|py\.test)\b/,
    // `--ignore` and `--ignore-glob` are judged by `ignoredTestDirs`, which
    // only counts a path that is a test path (ignoring node_modules is fine).
    flags: ["-k", "-m", "--deselect"],
  },
  {
    runner: "jest",
    detect: /\bjest\b/,
    flags: ["-t", "--testNamePattern", "--testPathPatterns", "--onlyChanged", "-o"],
    positional: { label: "path filter", valueFlags: JS_VALUE_FLAGS },
  },
  {
    runner: "vitest",
    detect: /\bvitest\b/,
    flags: ["-t", "--testNamePattern", "--changed"],
    positional: { label: "filter", skip: ["run", "watch", "dev"], valueFlags: JS_VALUE_FLAGS },
  },
  { runner: "go test", detect: /\bgo\s+test\b/, flags: ["-run", "--run", "-skip", "--skip", "-short", "--short"] },
  {
    runner: "cargo test",
    detect: /\bcargo\s+(?:\+\S+\s+)?test\b/,
    flags: ["--skip", "--exact"],
    positional: {
      label: "name filter",
      valueFlags: [
        "-p", "--package", "--exclude", "--features", "-F", "--target", "--manifest-path", "--test",
        "--bin", "--example", "--bench", "-j", "--jobs", "--profile", "--target-dir", "--color",
        "--message-format", "--config", "-Z", "--test-threads", "--format", "--logfile",
        "--report-time", "--shuffle-seed", "--ensure-time",
      ],
    },
  },
  { runner: "rspec", detect: /\brspec\b/, flags: ["-e", "--example", "--tag", "--only-failures"] },
  {
    runner: "maven",
    detect: /(?:^|[\s/])mvnw?(?:\.cmd)?(?=\s|$)/,
    flags: ["-Dtest=", "-Dgroups=", "-DexcludedGroups="],
  },
  { runner: "gradle", detect: /(?:^|[\s/])gradlew?(?:\.bat)?(?=\s|$)/, flags: ["--tests"] },
  { runner: "dotnet test", detect: /\bdotnet\s+test\b/, flags: ["--filter"] },
  { runner: "phpunit", detect: /\bphpunit\b/, flags: ["--filter", "--group", "--exclude-group"] },
  { runner: "mocha", detect: /\bmocha\b/, flags: ["--grep", "-g", "--fgrep", "-f", "--invert", "-i"] },
  {
    runner: "minitest",
    detect: /\b(?:rails|rake)\s+test\b|\bruby\b(?=.*_test\.rb)/,
    flags: ["-n", "--name", "-e", "--exclude", "N=", "X="],
  },
  {
    runner: "mix test",
    detect: /\bmix\s+test\b/,
    flags: ["--only", "--exclude"],
    positional: { label: "file:line", valueFlags: ["--seed", "--max-failures", "--timeout", "--formatter"], accept: /:\d+$/ },
  },
];

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The first selector flag in `tail`, or null. */
function selectorFlagIn(tail: string, flags: readonly string[]): string | null {
  for (const flag of flags) {
    const re = flag.endsWith("=")
      ? new RegExp(`(?:^|\\s)${escapeRe(flag)}\\S`)
      : new RegExp(`(?:^|\\s)${escapeRe(flag)}(?:\\s|=|$)`);
    if (re.test(tail)) return flag;
  }
  return null;
}

/** The first bare argument in `tail` that selects what to run, or null. */
function positionalIn(tail: string, p: NonNullable<SubsetSelector["positional"]>): string | null {
  const tokens = tail.split(/\s+/).filter((t) => t !== "");
  for (let i = 0; i < tokens.length; i++) {
    const token = (tokens[i] ?? "").replace(/^['"]|['"]$/g, "");
    if (token === "" || /[<>]/.test(token)) continue;
    if (token.startsWith("-")) {
      if (!token.includes("=") && p.valueFlags.includes(token)) i++;
      continue;
    }
    if (p.skip?.includes(token)) continue;
    if (p.accept !== undefined && !p.accept.test(token)) continue;
    return token;
  }
  return null;
}

/**
 * Whether a test command runs only part of the suite, per the selector table.
 *
 * @param command - the manifest test or coverage command, possibly several
 *   shell segments joined with `&&`, `;` or `|`
 * @returns the runner and what selected the subset, or null for a full suite
 */
export function subsetSelected(command: string): { runner: string; what: string } | null {
  for (const segment of command.split(/&&|\|\||[;|\n]/)) {
    for (const sel of SUBSET_SELECTORS) {
      const m = sel.detect.exec(segment);
      if (m === null) continue;
      const tail = segment.slice(m.index + m[0].length);
      const flag = selectorFlagIn(tail, sel.flags);
      if (flag !== null) return { runner: sel.runner, what: `\`${flag.replace(/=$/, "")}\`` };
      if (sel.positional !== undefined) {
        const arg = positionalIn(tail, sel.positional);
        if (arg !== null) return { runner: sel.runner, what: `${sel.positional.label} \`${arg}\`` };
      }
    }
  }
  return null;
}

/**
 * `--ignore` and `--ignore-glob` arguments that point at a test directory or a test file.
 *
 * Ignoring `node_modules` is how a runner stays out of dependencies. Ignoring
 * `tests` is how a command exits 0 without running the suite.
 *
 * @param command - the test command plus any PYTEST_ADDOPTS text
 */
function ignoredTestDirs(command: string): string[] {
  const out: string[] = [];
  const re = /--ignore(?:-glob)?(?:=|\s+)(['"]?)(\S+)\1/g;
  for (const m of command.matchAll(re)) {
    const path = (m[2] ?? "").replace(/\\/g, "/").replace(/^['"]|['"]$/g, "");
    if (path !== "" && isTestPath(path)) out.push(path);
  }
  return out;
}

/**
 * Whether a path a command was told to skip is a test directory or a test file.
 *
 * Matches `test`, `tests`, `__tests__`, `spec`, `test_*`, `*_test.*`, and
 * `*.test.*` / `*.spec.*`. A dependency directory does not match.
 *
 * @param path - one `--ignore` or `--ignore-glob` argument
 */
function isTestPath(path: string): boolean {
  return (
    /(?:^|\/)(?:tests?|__tests__|specs?)(?:\/|$)/i.test(path) ||
    /(?:^|\/)test_[^/]*$/.test(path) ||
    /(?:^|\/)[^/]*_test\.[^/]+$/.test(path) ||
    /(?:^|\/)[^/]*\.(?:test|spec)\.[^/]+$/.test(path)
  );
}

/**
 * Whether the manifest's test command or its coverage command drops tests.
 *
 * The coverage command replaces the test command when it is set, so a
 * deselect hiding on either one is a failed sandbox before either runs.
 *
 * @param commands - the manifest's test and coverage commands
 * @param env - the closed environment, where PYTEST_ADDOPTS may hide a deselect
 */
export function manifestDropsTests(
  commands: { readonly test?: string | null; readonly coverage?: string | null },
  env?: Readonly<Record<string, string>>,
): string | null {
  for (const command of [commands.test, commands.coverage]) {
    if (command == null || command.trim() === "") continue;
    const dropped = testCommandDropsTests(command, env);
    if (dropped !== null) return dropped;
  }
  return null;
}

export async function runTestsGate(opts: TestsGateOptions): Promise<TestsGateResult> {
  if (opts.command !== null && opts.command.trim() !== "") {
    const dropped = testCommandDropsTests(opts.command, opts.env);
    if (dropped !== null) {
      return {
        conclusion: "failure",
        source: "ran_tests",
        summary: dropped,
        detail: "The manifest's test command was not run. A command that deselects tests is a failed sandbox for product verification.",
      };
    }
  }
  if (opts.existingCheck !== null && opts.existingCheck !== "") {
    const read = await readExistingCheck(opts);
    if (read !== null) return read;
    // Fall through deliberately: the check did not report in time, so the
    // gate finds out for itself rather than assuming either answer.
  }

  if (opts.command === null || opts.command.trim() === "") {
    // A repo with no tests is a documented state, not a failure: the coverage
    // floor starts at 0 and gardening is seeded to add tests. It is neutral
    // rather than success, so nobody reads it as "the tests passed".
    return {
      conclusion: "neutral",
      source: "no_tests",
      summary: "This repo has no test command, so there was nothing to run.",
      detail:
        "Setup records this, sets the coverage floor to 0% and seeds gardening to add tests. " +
        "Until then diff coverage is the only coverage check with teeth.",
    };
  }

  if (opts.prepare !== undefined) {
    const env = await opts.prepare();
    return runCommand({ ...opts, ...(env === undefined ? {} : { env }) });
  }
  return runCommand(opts);
}

async function readExistingCheck(opts: TestsGateOptions): Promise<TestsGateResult | null> {
  const waitMs = opts.waitMs ?? 15 * 60 * 1000;
  const pollMs = opts.pollMs ?? 15_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + waitMs;

  for (;;) {
    let runs: readonly CheckRun[];
    try {
      const res = await opts.gh.get<{ readonly check_runs: readonly CheckRun[] }>(
        `repos/${opts.gh.repo}/commits/${opts.commit}/check-runs?per_page=100`,
      );
      runs = res.check_runs;
    } catch {
      return null;
    }

    const match = runs.find((c) => c.name === opts.existingCheck);
    if (match !== undefined && match.status === "completed") {
      const ok = match.conclusion === "success";
      return {
        conclusion: ok ? "success" : "failure",
        source: "existing_check",
        summary: ok
          ? `${opts.existingCheck} passed on ${opts.commit.slice(0, 8)}.`
          : `${opts.existingCheck} concluded ${match.conclusion ?? "nothing"} on ${opts.commit.slice(0, 8)}.`,
        detail: "Read from the repo's own test check rather than run again.",
      };
    }

    if (Date.now() >= deadline) return null;
    await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }
}

async function runCommand(opts: TestsGateOptions): Promise<TestsGateResult> {
  const command = opts.command as string;
  try {
    // Through a shell, as the manifest's other commands are: a test command
    // is often `npm ci && npm test` or carries a variable, and splitting it
    // on spaces ran the first word with the rest as its arguments.
    const { stdout, stderr } = await exec("bash", ["-c", command], {
      cwd: opts.root,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...(opts.env ?? process.env), CI: "true", NO_COLOR: "1" },
    });
    return {
      conclusion: "success",
      source: "ran_tests",
      summary: `\`${command}\` passed.`,
      detail: tail(String(stdout) + String(stderr)),
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return {
      conclusion: "failure",
      source: "ran_tests",
      summary: `\`${command}\` failed with exit ${e.code ?? "unknown"}.`,
      // The tail, not the head: a test runner's failures are at the end, and
      // this text is what goes back to the builder for the next attempt.
      detail: tail(`${e.stdout ?? ""}${e.stderr ?? ""}`),
    };
  }
}

/** The last of the output, bounded so a check summary stays postable. */
export function tail(text: string, lines = 80, maxChars = 60_000): string {
  const kept = text.split("\n").slice(-lines).join("\n");
  return kept.length <= maxChars ? kept : kept.slice(kept.length - maxChars);
}

/**
 * What the tests gate says when this checkout has no sandbox manifest.
 *
 * Purpose:
 *   Setup writes `.factory/sandbox/manifest.json` when it has learned how to
 *   run the repo's tests. Until that file is on the default branch, a pull
 *   request that exists only to let setup continue (a credit cap, a prose
 *   trim) would fail this gate for the very file the skipped run was going
 *   to write. That is a circle: the pull request cannot merge until setup
 *   finishes, and setup cannot finish until the pull request merges.
 *
 *   Once the manifest is on the default branch, a checkout without one is a
 *   real gap and the gate fails, the same as before. A product pull request
 *   is already paused until that file exists, so a pass here does not let
 *   product work through untested.
 *
 * setupFinished: true when the default branch already has the manifest.
 */
export function missingManifestTests(setupFinished: boolean): {
  readonly conclusion: "neutral" | "failure";
  readonly title: string;
  readonly summary: string;
  readonly source: "setup_not_finished" | "unknown";
  readonly exitCode: 0 | 1;
} {
  if (!setupFinished) {
    const summary =
      "The factory does not know how to run this repo's tests yet: there is no .factory/sandbox/manifest.json " +
      "on the default branch. Setup writes that file once it has run the tests. This pull request is not failed " +
      "for a command setup has not had a chance to write. After that file is on the default branch, a pull request " +
      "with no way to run the tests fails this gate.";
    return {
      conclusion: "neutral",
      title: "Setup has not written the test command yet",
      summary,
      source: "setup_not_finished",
      exitCode: 0,
    };
  }
  const summary =
    "The factory does not know how to run this repo's tests: there is no .factory/sandbox/manifest.json, " +
    "which setup writes once it has run them. Finish setup, or use Ask the factory on the dashboard's Factory page to name the check.";
  return { conclusion: "failure", title: "Tests could not run", summary, source: "unknown", exitCode: 1 };
}
