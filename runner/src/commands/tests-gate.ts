import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitHub } from "../lib/github.js";

const exec = promisify(execFile);

/**
 * `bsf gates tests` — Gate 2's test half.
 *
 * The command that grades a pull request comes from the default branch, never
 * from the pull request (see `bothWays`). Nothing here guesses from a
 * command's text whether it ran everything: a change to how tests run is
 * read by the verifier as a diff.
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
  /** The command could not start at all (not found, not runnable), as opposed to starting and failing. */
  readonly cannotRun?: boolean;
  /** The tests failed the first time and passed the second, on the same commit. The pass stands; this says so. */
  readonly flaky?: boolean;
};

interface CheckRun {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

export async function runTestsGate(opts: TestsGateOptions): Promise<TestsGateResult> {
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

/**
 * Run the tests; if they fail, run them once more on the same commit.
 *
 * A test that fails once and passes on the next run says nothing about the
 * change, and a whole retry of the change (a new build, new checks, many
 * minutes) is a poor answer to it. So a pass on the second run stands, and the
 * result says plainly that the first run failed and what it printed. A
 * failure that repeats is the change's to answer for, as before. A command
 * that could not start at all is not run again: running it again cannot help.
 */
async function runCommand(opts: TestsGateOptions): Promise<TestsGateResult> {
  const first = await runCommandOnce(opts);
  if (first.conclusion !== "failure" || first.cannotRun === true) return first;
  const second = await runCommandOnce(opts);
  if (second.conclusion !== "success") return first;
  const command = opts.command as string;
  return {
    conclusion: "success",
    source: "ran_tests",
    flaky: true,
    summary: `\`${command}\` passed on the second run. It failed the first time on this same commit, so a test may fail now and then without the change being at fault.`,
    detail: `What the first run printed, at its end:\n${first.detail ?? ""}`,
  };
}

async function runCommandOnce(opts: TestsGateOptions): Promise<TestsGateResult> {
  const command = opts.command as string;
  try {
    // Through a shell, as the manifest's other commands are: a test command
    // is often `npm ci && npm test` or carries a variable, and splitting it
    // on spaces ran the first word with the rest as its arguments.
    // One stream, in the order the command wrote it. Read as two blocks (all of the
    // normal output, then all of the error output) the end of the text is whatever
    // wrote to the error stream last, which is often a build's warnings and not the
    // test results that came before them.
    const { stdout, stderr } = await exec("bash", ["-c", `exec 2>&1\n${command}`], {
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
      // 126 and 127 are the shell saying it could not start the command.
      ...(e.code === 126 || e.code === 127 ? { cannotRun: true } : {}),
      // The tail, not the head: a test runner's failures are at the end, and
      // this text is what goes back to the builder for the next attempt.
      detail: tail(`${e.stdout ?? ""}${e.stderr ?? ""}`),
    };
  }
}

/** The last of the output, bounded so a check summary stays postable. */
export function tail(text: string, lines = 80, maxChars = 60_000): string {
  const kept = collapseRepeats(text.split("\n")).slice(-lines).join("\n");
  return kept.length <= maxChars ? kept : kept.slice(kept.length - maxChars);
}

/** A line printed again and again, one after the other, becomes the line once and how many times it came. */
export function collapseRepeats(lines: readonly string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    while (j + 1 < lines.length && lines[j + 1] === lines[i]) j++;
    const n = j - i + 1;
    if (n > 2 && lines[i]!.trim() !== "") out.push(`${lines[i]!} (this line came ${n} times in a row)`);
    else out.push(...lines.slice(i, j + 1));
    i = j + 1;
  }
  return out;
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

export interface WaysCommands {
  readonly test: string | null;
  readonly build: string | null;
  readonly coverage: string | null;
}

/** The commands that run a repo's tests, as one shell line: the build first, then the coverage run or the test run. */
export function testChain(c: WaysCommands): string | null {
  const run = c.coverage ?? c.test;
  if (run === null) return null;
  return c.build === null ? run : `${c.build} && ${run}`;
}

/** Whether two ways of running tests are not the same commands. */
export function waysDiffer(a: WaysCommands, b: WaysCommands): boolean {
  return a.test !== b.test || a.build !== b.build || a.coverage !== b.coverage;
}

/**
 * Which ways of running tests a pull request is judged by.
 *
 * @param old - the default branch's way: whether it can be used at all, and its commands
 * @param now - the pull request's way: whether it has a test command, and its commands
 * @param separate - whether the two come from different copies (false outside Actions, where the checkout is the only copy)
 * @returns onlyNewWay when the default branch has nothing usable and the pull
 *   request's own way is all there is; alsoNewWay when the pull request changes
 *   how tests run, so the new way runs as well as the old one
 */
export function pickWays(
  old: { readonly usable: boolean; readonly cmds: WaysCommands },
  now: { readonly runs: boolean; readonly cmds: WaysCommands },
  separate: boolean,
): { readonly onlyNewWay: boolean; readonly alsoNewWay: boolean } {
  const onlyNewWay = separate && !old.usable && now.runs;
  const alsoNewWay = separate && !onlyNewWay && now.runs && waysDiffer(old.cmds, now.cmds);
  return { onlyNewWay, alsoNewWay };
}

/**
 * One verdict from running a pull request's tests the old way and the new way.
 *
 * Purpose:
 *   The old way is the default branch's command. The new way is the one the
 *   pull request brings. When a pull request changes how tests run, both run,
 *   so the effect of the change shows. Whether the new way dropped tests is
 *   for the verifier to say from the diff.
 *
 * Rules:
 *   - The old way could not start at all (a repair exists for exactly that):
 *     it is recorded, not failed, and the new way decides.
 *   - Otherwise both must pass.
 *
 * @param old - the result of the default branch's command, or null when the default branch has no way that can run
 * @param now - the result of the pull request's command
 */
export function bothWays(old: TestsGateResult | null, now: TestsGateResult): TestsGateResult {
  if (old === null || old.cannotRun === true) {
    const why = old === null ? "The default branch has no way to run the tests." : `The old way could not run: ${old.summary}`;
    return {
      ...now,
      summary: `${why} That is recorded, not failed. The new way: ${now.summary}`,
      ...(now.detail === undefined ? {} : { detail: now.detail }),
    };
  }
  const detail = `Old way (the default branch's command): ${old.summary}
${old.detail ?? ""}

New way (this pull request's command): ${now.summary}
${now.detail ?? ""}`;
  if (old.conclusion === "failure") {
    return { ...old, summary: `This pull request changes how tests run. The old way failed: ${old.summary}`, detail };
  }
  if (now.conclusion === "failure") {
    return { ...now, summary: `This pull request changes how tests run. The old way passed but the new way failed: ${now.summary}`, detail };
  }
  return {
    conclusion: old.conclusion === "neutral" ? now.conclusion : "success",
    source: old.source,
    ...(old.flaky === true || now.flaky === true ? { flaky: true } : {}),
    summary: `This pull request changes how tests run. Both ways passed. ${now.summary}`,
    detail,
  };
}
