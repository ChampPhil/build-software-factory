import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Baselines, Coverage, Policy } from "../lib/types.js";
import { GUARDRAILS_PATH, checkGuardrails, loadGuardrails, toolRulesOf, type GuardrailList } from "../lib/guardrails.js";
import {
  scanProse, budgetVerdict, budgetBytes, alwaysLoaded, proseBaseSizes, prosePayload,
  type BudgetVerdict,
} from "./repo-prose.js";
import {
  checkRatchet, checkWeakening, checkCoverage, countsFromBaselines, zeroFloorWithTests,
  type RuleCounts, type RatchetResult, type WeakeningFinding,
} from "./gates.js";
import {
  runEslint,
  runRuff,
  eslintSuppressions,
  parseEslintSuppressions,
  readCoverage,
  diffCoverage, uncoveredChanged,
  countSkips,
  type Finding,
  type ToolRunResult,
  runClippy,
  runGoVet,
  runRubocop,
  runSemgrep,
  runSarifCheck,
} from "../lib/tools.js";
import type { SandboxManifest, StaticCheck } from "./sandbox.js";
import { comparisonRefs } from "../lib/default-branch.js";

/**
 * Gate 1 (static) and Gate 2 (coverage), wired to the repo's own tools.
 *
 * The gates run the tools themselves, in a job with no agent in it, so an
 * agent saying "the tests pass" never counts for anything. Results are keyed
 * by commit and written to disk, so the same commit is never checked twice.
 */

export interface StaticGateInput {
  readonly root: string;
  readonly policy: Policy;
  /** Baselines from the default branch — the "before" side of the ratchet. */
  readonly baselineBefore: Baselines;
  /** Baselines as the PR leaves them, for the weakening check. */
  readonly baselineAfter: Baselines;
  readonly coverageBefore: Coverage;
  readonly coverageAfter: Coverage;
  readonly changedFiles: readonly string[];
  /** Checkers declared in this checkout's sandbox manifest (the PR head), and the env to run them in. */
  readonly declared?: { readonly checks: readonly StaticCheck[]; readonly env?: Record<string, string> };
  /**
   * The ref the prose cap compares against. When omitted, the pull request
   * base, then main. A file that is the same size there is not a failure.
   */
  readonly proseBase?: string;
  /** The guardrail list at the base and in this change. */
  readonly guardrailsBefore?: GuardrailList;
  readonly guardrailsAfter?: GuardrailList;
  /** Optional explicit before-state ESLint suppression counts (tests / caller override). */
  readonly nativeSuppressionsBefore?: Readonly<Record<string, number>>;
}

export interface StaticGateResult {
  readonly conclusion: "success" | "failure" | "neutral";
  readonly ratchet: RatchetResult;
  /** Where the guardrail list and the checkers' own rules disagree, in plain words. Empty when they agree. */
  readonly guardrailProblems: readonly string[];
  readonly weakening: readonly WeakeningFinding[];
  /** Always-loaded prose this change grew past its budget. */
  readonly prose: BudgetVerdict;
  readonly findings: readonly Finding[];
  readonly toolsRun: readonly string[];
  readonly toolsUnavailable: readonly { readonly tool: string; readonly detail: string }[];
  readonly summary: string;
}

/**
 * Which rules the ratchet is responsible for.
 *
 * A rule with a baseline is in cleanup: its count may not rise. A rule with no
 * baseline was installed clean, so any violation at all fails. Both are the
 * ratchet; they differ only in where the line sits.
 */
export function measuredCounts(results: readonly ToolRunResult[]): RuleCounts {
  const merged: Record<string, Record<string, number>> = {};
  for (const r of results) {
    for (const [rule, byFile] of Object.entries(r.counts)) {
      const target = (merged[rule] ??= {});
      for (const [file, n] of Object.entries(byFile)) {
        target[file] = (target[file] ?? 0) + n;
      }
    }
  }
  return merged;
}

/**
 * A rule the repo turned on with no baseline must be at zero. Expressing that
 * as a baseline of zero lets one comparison cover both cases.
 */
export function withZeroBaselines(baselines: Baselines, measured: RuleCounts): RuleCounts {
  const before = countsFromBaselines(baselines);
  const out: Record<string, Record<string, number>> = {};
  for (const [rule, byFile] of Object.entries(before)) out[rule] = { ...byFile };
  for (const rule of Object.keys(measured)) {
    if (out[rule] === undefined) out[rule] = {};
  }
  return out;
}

/**
 * A rule the PR introduces — absent from the default branch's baselines and
 * recorded in the PR's — arrives with the violations already in the code. In
 * files the PR does not touch those are not new: the default branch has them
 * too, and the rule only now sees them. So there the PR's recorded counts are
 * the line. In any file the PR changes the line stays at zero, so a PR cannot
 * add a violation and record it in the same breath.
 */
export function withIntroducedBaselines(
  before: RuleCounts,
  baselineBefore: Baselines,
  baselineAfter: Baselines,
  changedFiles: readonly string[],
): RuleCounts {
  const had = countsFromBaselines(baselineBefore);
  const recorded = countsFromBaselines(baselineAfter);
  const changed = new Set(changedFiles);
  const out: Record<string, Record<string, number>> = {};
  for (const [rule, byFile] of Object.entries(before)) out[rule] = { ...byFile };
  for (const [rule, byFile] of Object.entries(recorded)) {
    if (had[rule] !== undefined) continue;
    const line = (out[rule] ??= {});
    for (const [file, n] of Object.entries(byFile)) {
      if (!changed.has(file)) line[file] = n;
    }
  }
  return out;
}

function gemfileHas(root: string, gem: string): boolean {
  try {
    return new RegExp(`gem\\s+["']${gem}["']`).test(readFileSync(join(root, "Gemfile"), "utf8"));
  } catch {
    return false;
  }
}

const SUBPKG_SKIP = new Set([
  "node_modules", ".git", ".factory", "dist", "build", "out", "vendor", "target",
  ".next", "coverage", "__pycache__", ".venv", "venv", "fixtures", "examples", "docs",
]);

/**
 * Discover monorepo subpackage directories (up to depth 2) matching a predicate.
 *
 * Allows `runStaticTools()` to run ESLint, Ruff, Clippy, or Go vet in repositories
 * whose apps live under `frontend/`, `backend/`, `apps/*`, or `packages/*` instead
 * of the repository root.
 *
 * @param root - Repository root directory.
 * @param match - Predicate returning true when a candidate directory hosts the tool.
 * @returns Absolute paths of matching subpackage directories in deterministic order.
 */
function findSubpackageRoots(root: string, match: (dir: string) => boolean): readonly string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 2) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory() || SUBPKG_SKIP.has(ent.name) || ent.name.startsWith(".")) continue;
      const full = join(dir, ent.name);
      if (match(full)) {
        found.push(full);
        continue;
      }
      walk(full, depth + 1);
    }
  };
  walk(root, 1);
  return found;
}

/**
 * Re-root a `ToolRunResult` from a subpackage directory back to repository-root paths.
 *
 * @param root - Repository root directory.
 * @param subRoot - Subpackage directory where the linter ran.
 * @param result - Raw tool result with paths relative to `subRoot`.
 * @returns Tool result with normalized POSIX paths relative to `root`.
 */
function prefixToolResult(root: string, subRoot: string, result: ToolRunResult): ToolRunResult {
  const prefix = relative(root, subRoot).replace(/\\/g, "/");
  if (prefix === "" || prefix === ".") return result;
  const joinRel = (file: string): string => `${prefix}/${file.replace(/^\.\//, "")}`;
  const counts: Record<string, Record<string, number>> = {};
  for (const [rule, byFile] of Object.entries(result.counts)) {
    const target: Record<string, number> = {};
    counts[rule] = target;
    for (const [file, n] of Object.entries(byFile)) {
      const joined = joinRel(file);
      target[joined] = (target[joined] ?? 0) + n;
    }
  }
  const findings = result.findings.map((f) => ({ ...f, file: joinRel(f.file) }));
  return { ...result, counts, findings };
}

/**
 * Read `eslint-suppressions.json` at the comparison base ref so weakening checks
 * compare base suppressions against PR suppressions instead of self-comparing.
 *
 * @param root - Repository checkout root.
 * @param baseRef - Optional git ref to read the base suppression file from.
 * @returns Suppression counts at base, or current counts when `root` is not a git repo.
 */
function baseEslintSuppressions(root: string, baseRef?: string): Readonly<Record<string, number>> {
  const candidates = comparisonRefs(root, baseRef);
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], { cwd: root, stdio: "ignore" });
  } catch {
    // Non-git temp fixtures fall back to current suppressions.
    return eslintSuppressions(root);
  }
  for (const ref of candidates) {
    try {
      execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: root, stdio: "ignore" });
    } catch {
      continue;
    }
    try {
      const raw = execFileSync("git", ["show", `${ref}:eslint-suppressions.json`], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return parseEslintSuppressions(raw);
    } catch {
      // File did not exist at base ref: base had 0 suppressions.
      return {};
    }
  }
  return eslintSuppressions(root);
}

/** Every static checker that applies to this repo, run once: what the gate judges and what setup baselines. */
export async function runStaticTools(
  root: string,
  declared: { readonly checks: readonly StaticCheck[]; readonly env?: Record<string, string> } = { checks: [] },
): Promise<{ results: ToolRunResult[]; unavailable: { tool: string; detail: string; configured: boolean }[] }> {
  const results: ToolRunResult[] = [];
  // `configured`: the repo or the factory asked for this tool, so its absence
  // fails the gate. Only ruff can be found without being asked for (any
  // pyproject.toml), so only ruff is checked for its own configuration.
  const unavailable: { tool: string; detail: string; configured: boolean }[] = [];
  // The checkers setup declared for this repo, each writing SARIF: how a
  // language with no checker built in here (Java's PMD, C#'s analyzers) is
  // gated at all.
  for (const check of declared.checks) {
    const r = await runSarifCheck(root, check, declared.env);
    if (r.unavailable) unavailable.push({ tool: check.name, detail: r.detail, configured: true });
    else results.push(r);
  }

  const hasEslint = (dir: string): boolean => existsSync(join(dir, "node_modules", "eslint", "bin", "eslint.js"));
  const eslintDirs = hasEslint(root) ? [root] : findSubpackageRoots(root, hasEslint);
  for (const dir of eslintDirs) {
    const r = await runEslint(dir);
    if (r.unavailable) unavailable.push({ tool: "eslint", detail: r.detail, configured: true });
    else results.push(dir === root ? r : prefixToolResult(root, dir, r));
  }

  const hasRuff = (dir: string): boolean =>
    existsSync(join(dir, "pyproject.toml")) || existsSync(join(dir, "ruff.toml"));
  const ruffDirs = hasRuff(root) ? [root] : findSubpackageRoots(root, hasRuff);
  for (const dir of ruffDirs) {
    const r = await runRuff(dir);
    if (r.unavailable) unavailable.push({ tool: "ruff", detail: r.detail, configured: ruffConfigured(dir) });
    else results.push(dir === root ? r : prefixToolResult(root, dir, r));
  }

  // Each language's own linter, where the repo is in that language. Before
  // these, a Rust, Go or Ruby repo ran nothing and the gate said success.
  const native: [string, () => Promise<ToolRunResult>][] = [];
  const cargoDirs = existsSync(join(root, "Cargo.toml"))
    ? [root]
    : findSubpackageRoots(root, (d) => existsSync(join(d, "Cargo.toml")));
  for (const dir of cargoDirs) {
    native.push(["clippy", async () => {
      const r = await runClippy(dir);
      return dir === root ? r : prefixToolResult(root, dir, r);
    }]);
  }
  const goDirs = existsSync(join(root, "go.mod"))
    ? [root]
    : findSubpackageRoots(root, (d) => existsSync(join(d, "go.mod")));
  for (const dir of goDirs) {
    native.push(["go-vet", async () => {
      const r = await runGoVet(dir);
      return dir === root ? r : prefixToolResult(root, dir, r);
    }]);
  }
  if (existsSync(join(root, "Gemfile")) && (existsSync(join(root, ".rubocop.yml")) || gemfileHas(root, "rubocop"))) {
    native.push(["rubocop", () => runRubocop(root)]);
  }
  // The repo's own semgrep rules — where declared practices that a pattern can
  // check end up — run on any language.
  const semgrepDir = join(root, ".factory/guardrails/semgrep");
  if (existsSync(semgrepDir)) native.push(["semgrep", () => runSemgrep(root, semgrepDir)]);
  for (const [tool, run] of native) {
    const r = await run();
    if (r.unavailable) unavailable.push({ tool, detail: r.detail, configured: true });
    else results.push(r);
  }
  return { results, unavailable };
}

/** Whether a directory asks for ruff: its own config file, or a [tool.ruff] table. */
export function ruffConfigured(dir: string): boolean {
  if (existsSync(join(dir, "ruff.toml")) || existsSync(join(dir, ".ruff.toml"))) return true;
  try {
    return readFileSync(join(dir, "pyproject.toml"), "utf8").includes("[tool.ruff");
  } catch {
    return false;
  }
}

/**
 * Baselines for every rule the repo's checkers report today, per file. Setup
 * records them so the ratchet has a starting point and gardening has work;
 * a rule already baselined keeps its entry, since gardening may have lowered
 * it and re-recording would undo that.
 */
export function baselinesFrom(existing: Baselines, measured: RuleCounts, now: string): Baselines {
  const rules: Record<string, Baselines["rules"][string]> = { ...existing.rules };
  for (const [rule, byFile] of Object.entries(measured)) {
    if (rules[rule] !== undefined) continue;
    const by_file = Object.fromEntries(Object.entries(byFile).filter(([, n]) => n > 0));
    const count = Object.values(by_file).reduce((a, b) => a + b, 0);
    rules[rule] = { count, by_file, recorded_at: now };
  }
  return { ...existing, rules };
}

export async function runStaticGate(input: StaticGateInput): Promise<StaticGateResult> {
  const { root } = input;
  const { results, unavailable } = await runStaticTools(root, input.declared);

  const measured = measuredCounts(results);
  const before = withIntroducedBaselines(
    withZeroBaselines(input.baselineBefore, measured),
    input.baselineBefore,
    input.baselineAfter,
    input.changedFiles,
  );
  const ratchet = checkRatchet(before, measured);

  const guardrailProblems = guardrailListProblems(root);

  const weakening = checkWeakening(
    {
      before: {
        baselines: input.baselineBefore,
        coverage: input.coverageBefore,
        rules: Object.keys(countsFromBaselines(input.baselineBefore)),
        nativeSuppressions: input.nativeSuppressionsBefore ?? baseEslintSuppressions(root, input.proseBase),
      },
      after: {
        baselines: input.baselineAfter,
        coverage: input.coverageAfter,
        rules: Object.keys(countsFromBaselines(input.baselineAfter)),
        nativeSuppressions: eslintSuppressions(root),
      },
      ...(input.guardrailsBefore === undefined || input.guardrailsAfter === undefined ? {} : { guardrails: { before: input.guardrailsBefore, after: input.guardrailsAfter } }),
    },
    input.policy,
  );

  // The repo's own always-loaded prose. Size is the cost, because these files
  // are in every run. The check fails only when this change made one larger
  // and left it over the cap. A file the owners already wrote, which this
  // change did not grow, is not a failure.
  const scan = scanProse(root, input.policy);
  const paths = alwaysLoaded(scan).map((d) => d.path);
  const prior = proseBaseSizes(root, paths, input.proseBase);
  const current: Record<string, number> = {};
  for (const p of paths) current[p] = prosePayload(root, p);
  const prose = budgetVerdict(scan, budgetBytes(input.policy), prior, current);

  // A tool that could not run is not a pass, and neither is no tool at all:
  // both are neutral, so "nothing was checked" never shows as a green tick.
  const nothingRan = results.length === 0;
  // A tool the repo or the factory configured, that could not run, fails the
  // gate: its rules were not checked, and a green tick would say they were.
  const missingConfigured = unavailable.filter((u) => u.configured);
  const conclusion: StaticGateResult["conclusion"] =
    ratchet.ok && weakening.length === 0 && guardrailProblems.length === 0 && prose.ok && missingConfigured.length === 0 ? (nothingRan ? "neutral" : "success") : "failure";

  return {
    conclusion,
    ratchet,
    guardrailProblems,
    weakening,
    prose,
    findings: results.flatMap((r) => r.findings),
    toolsRun: results.map((r) => r.tool),
    toolsUnavailable: unavailable,
    summary:
      nothingRan && unavailable.length === 0
        ? "Not applicable: no static checker here applies to this repo's languages, so nothing was checked. " +
          "Declared practices that a pattern can check are written as semgrep rules under .factory/guardrails/semgrep, " +
          "which run on any language.\n\n" + summarizeStatic({ ratchet, weakening, guardrailProblems, prose, results, unavailable })
        : summarizeStatic({ ratchet, weakening, guardrailProblems, prose, results, unavailable }),
  };
}

/**
 * Problems with the guardrail list and the checkers' rules, in plain words.
 *
 * A repo with no list and no checker rules has nothing to disagree, so it has
 * no problems; a checker rule with no list, or a list with no file, does.
 */
export function guardrailListProblems(root: string): readonly string[] {
  if (!existsSync(join(root, GUARDRAILS_PATH)) && toolRulesOf(root).rules.size === 0) return [];
  try {
    return checkGuardrails(root, loadGuardrails(root));
  } catch (e) {
    return [`${GUARDRAILS_PATH} cannot be read: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`];
  }
}

function summarizeStatic(args: {
  ratchet: RatchetResult;
  weakening: readonly WeakeningFinding[];
  guardrailProblems?: readonly string[];
  prose?: BudgetVerdict;
  results: readonly ToolRunResult[];
  unavailable: readonly { tool: string; detail: string }[];
}): string {
  const lines: string[] = [];

  if (args.prose !== undefined && !args.prose.ok) {
    lines.push("## A conventions file grew past its budget", "");
    lines.push(
      "These are read on every build and every gardening run. This change made one larger " +
        "and left it over the cap. Consolidate that growth: merge lines that overlap, drop what " +
        "no longer holds, or move the section this change added into a file read on demand. " +
        "A file that was already over the cap, and that this change did not grow, is not a failure.",
      "",
    );
    for (const o of args.prose.over) {
      lines.push(`- \`${o.path}\` — grew from ${o.before} to ${o.now} bytes and is over the ${o.budget}-byte cap`);
    }
    lines.push("");
  }

  if (args.weakening.length > 0) {
    lines.push("## A guardrail got weaker", "");
    lines.push("This needs a trusted human's approval, whatever the auto-merge toggles say.", "");
    for (const w of args.weakening) lines.push(`- **${w.kind}** — ${w.detail}`);
    lines.push("");
  }

  if (args.guardrailProblems !== undefined && args.guardrailProblems.length > 0) {
    lines.push("## The guardrail list and the checkers disagree", "");
    lines.push(
      "The list of guardrails says what the code must keep, and the checkers hold it to that. " +
        "Each line below is a place where the two do not match. Fix the list or the checker so they agree.",
      "",
    );
    for (const p of args.guardrailProblems.slice(0, 50)) lines.push(`- ${p}`);
    if (args.guardrailProblems.length > 50) lines.push(`- ...and ${args.guardrailProblems.length - 50} more`);
    lines.push("");
  }

  if (!args.ratchet.ok) {
    lines.push("## New violations", "");
    lines.push(
      "Counts are kept per file, so fixing one violation somewhere does not pay for a new one elsewhere.",
      "",
    );
    for (const r of args.ratchet.rises.slice(0, 50)) {
      lines.push(`- \`${r.file}\` — **${r.rule}** rose from ${r.before} to ${r.after}`);
    }
    if (args.ratchet.rises.length > 50) {
      lines.push(`- …and ${args.ratchet.rises.length - 50} more`);
    }
    lines.push("");
  }

  if (args.ratchet.ok && args.weakening.length === 0 && (args.guardrailProblems ?? []).length === 0) {
    lines.push("No rule's count rose in any file, no guardrail got weaker, and the guardrail list matches the checkers.", "");
    if (args.ratchet.lowered.length > 0) {
      lines.push("Counts that fell:", "");
      for (const l of args.ratchet.lowered) lines.push(`- **${l.rule}** down by ${l.by}`);
      lines.push("");
    }
  }

  if (args.unavailable.length > 0) {
    lines.push("## Tools that could not run", "");
    for (const u of args.unavailable) lines.push(`- **${u.tool}** — ${u.detail.split("\n")[0] ?? ""}`);
    lines.push("", "A tool that cannot run is not a pass. Fix the toolchain.", "");
  }

  lines.push(`Ran: ${args.results.map((r) => r.tool).join(", ") || "nothing"}`);
  return lines.join("\n");
}

/* ----------------------------------------------------------- coverage gate */

export interface CoverageGateResult {
  readonly conclusion: "success" | "failure" | "neutral";
  readonly diff_pct: number | null;
  readonly total_pct: number | null;
  readonly skips: number;
  readonly failures: readonly string[];
  readonly next: Coverage | null;
  readonly summary: string;
}

export async function runCoverageGate(args: {
  readonly root: string;
  readonly current: Coverage;
  readonly changedFiles: readonly string[];
  /** Where setup declared the report, from this checkout's sandbox manifest. */
  readonly report?: SandboxManifest["coverage_report"];
  /** The lines the change adds, per file, for line-level diff coverage. */
  readonly changedLines?: Readonly<Record<string, ReadonlySet<number>>>;
  /** The PR's pipeline, from the ledger, or "setup" for the setup PR. Gardening, hardening and setup change no behaviour on purpose. */
  readonly pipeline?: string;
  /** True when the manifest has a test command or the checkout has a test directory. */
  readonly repoHasTests?: boolean;
}): Promise<CoverageGateResult> {
  const coverage = readCoverage(args.root, args.report);
  const skips = await countSkips(args.root);
  // The setup PR is the change that sets the floor. When the boot could not
  // measure coverage the floor stays 0 and the PR says so; failing the setup
  // PR for that would ask it to fix what only a later change can (a catch-22).
  // Every later change is still held to the hole.
  const floorHole = args.pipeline === "setup" ? null : zeroFloorWithTests(args.current.floor_pct, args.repoHasTests === true);
  if (floorHole !== null) {
    return {
      conclusion: "failure",
      diff_pct: null,
      total_pct: coverage?.total_pct ?? null,
      skips,
      failures: [floorHole],
      next: null,
      summary: floorHole,
    };
  }

  if (coverage === null && args.report !== undefined) {
    // Setup declared where the report goes and the trial saw it written. Its
    // absence now means the coverage run did not finish, which is not a pass.
    return {
      conclusion: "failure",
      diff_pct: null,
      total_pct: null,
      skips,
      failures: [`no ${args.report.format} report at ${args.report.path}`],
      next: null,
      summary:
        `The sandbox's coverage command writes a ${args.report.format} report at \`${args.report.path}\`, and there is none, ` +
        "so coverage could not be measured. The tests gate shows whether the run finished.",
    };
  }
  if (coverage === null) {
    // No report at all. On a repo with no tests this is the expected state at
    // setup, so it is reported rather than failed — the floor is 0% and
    // gardening is what adds tests.
    return {
      conclusion: args.current.floor_pct === 0 ? "neutral" : "failure",
      diff_pct: null,
      total_pct: null,
      skips,
      failures:
        args.current.floor_pct === 0
          ? []
          : [`no coverage report found, but the floor is ${args.current.floor_pct}%`],
      next: null,
      summary:
        args.current.floor_pct === 0
          ? "No coverage report, and no floor to meet yet. Gardening adds tests per feature folder."
          : `No coverage report was produced, so the ${args.current.floor_pct}% floor cannot be checked.`,
    };
  }

  const diff = diffCoverage(coverage, args.changedFiles, args.changedLines);
  // The pipeline already encodes the intent: a gardening or hardening PR
  // changes no behaviour, so there is no new behaviour for tests to cover.
  // The total floor and the skip cap still apply.
  // The setup PR is the same kind of change: the standard rules' lint fixes
  // touch source files on purpose, so it is held to the floor it just set and
  // not to diff coverage on those lines.
  const behaviourPreserving = args.pipeline === "gardening" || args.pipeline === "hardening" || args.pipeline === "setup";
  const verdict = checkCoverage(args.current, {
    // Nothing measurable in the changed files is not zero coverage: it means
    // the change touched nothing the report covers, such as a config file.
    diff_pct: behaviourPreserving ? 100 : (diff ?? 100),
    total_pct: coverage.total_pct,
    skips,
    uncovered: uncoveredChanged(coverage, args.changedFiles, args.changedLines),
  });

  const lines: string[] = [];
  lines.push(
    `| | measured | required |`,
    `| --- | --- | --- |`,
    `| diff coverage | ${diff === null ? "nothing measurable" : `${diff}%`} | ${behaviourPreserving ? "not required" : `${args.current.diff_min_pct}%`} |`,
    `| total coverage | ${coverage.total_pct}% | ${args.current.floor_pct}% floor |`,
    `| skipped tests | ${skips} | ${args.current.skips.cap} cap |`,
    "",
  );
  if (behaviourPreserving) {
    lines.push("Diff coverage is not required for a behaviour-preserving change; total coverage must not fall below the floor.", "");
  }
  if (diff === null) {
    lines.push(
      "None of the changed files appear in the coverage report, so there is no diff coverage to measure. That is different from measuring zero.",
      "",
    );
  }
  for (const f of verdict.failures) lines.push(`- ${f}`);
  if (verdict.ok && verdict.next.high_pct > args.current.high_pct) {
    lines.push("", `Total coverage rose, so the high mark moves to ${verdict.next.high_pct}% and the floor to ${verdict.next.floor_pct}%.`);
  }

  return {
    conclusion: verdict.ok ? "success" : "failure",
    diff_pct: diff,
    total_pct: coverage.total_pct,
    skips,
    failures: verdict.failures,
    next: verdict.next,
    summary: lines.join("\n"),
  };
}

/**
 * Whether this checkout has tests a coverage floor of 0 would silently excuse.
 *
 * The manifest's test command counts, and so does a top-level `tests`, `test`,
 * `__tests__`, or `spec` directory. Suites that live only under `src` are the
 * manifest's job to name; this does not walk the tree.
 *
 * @param root - the checkout the gate is judging
 * @param testCommand - the sandbox manifest's test command, or null when it has none
 */
export function repoHasTests(root: string, testCommand: string | null): boolean {
  if (testCommand !== null && testCommand.trim() !== "") return true;
  return ["tests", "test", "__tests__", "spec"].some((d) => existsSync(join(root, d)));
}

/* --------------------------------------------------- commit-keyed results */

/**
 * The check runs each gate reports. A gate's result is its check run on the
 * commit: GitHub keeps it, branch protection reads it, and it survives the job.
 *
 * This replaced a file under the checkout, which a CI job throws away when it
 * ends, so "never re-run a gate for the same commit" persisted nothing.
 */
export const GATE_CHECKS = {
  static: ["factory/gate-static"],
  formal: ["factory/gate-formal"],
  verification: ["factory/gate-tests", "factory/gate-coverage"],
} as const;

/** The single check branch protection requires; the aggregate of the gates. */
export const GATES_CHECK = "factory/gates";

export interface CheckRunSummary {
  readonly name: string;
  readonly conclusion: string | null;
}

/** Gates that already passed on this commit, from its check runs. */
export function checkedFromCheckRuns(runs: readonly CheckRunSummary[]): readonly ("static" | "formal" | "verification")[] {
  const passed = (name: string): boolean =>
    runs.some((r) => r.name === name && r.conclusion === "success");
  const out: ("static" | "formal" | "verification")[] = [];
  for (const gate of ["static", "formal", "verification"] as const) {
    if (GATE_CHECKS[gate].every(passed)) out.push(gate);
  }
  return out;
}

export type JobResult = "success" | "failure" | "cancelled" | "skipped" | "";

/**
 * The aggregate verdict over the gate jobs, as GitHub reports each job's
 * result to the job that needs it.
 *
 * `skipped` is a pass only when the plan did not call for that gate; a gate
 * that was planned and skipped (because something before it failed) is not.
 * A required check that only ever reported on some PRs would block the rest
 * forever, which is why this one is always reported.
 */
export function summarizeGates(input: {
  readonly planned: { readonly static: boolean; readonly formal: boolean; readonly verification: boolean; readonly agent: boolean };
  readonly results: { readonly static: JobResult; readonly formal: JobResult; readonly verification: JobResult; readonly agent: JobResult };
}): { readonly conclusion: "success" | "failure"; readonly lines: readonly string[] } {
  const lines: string[] = [];
  let ok = true;
  for (const gate of ["static", "formal", "verification", "agent"] as const) {
    const planned = input.planned[gate];
    const result = input.results[gate];
    const passed = result === "success" || (!planned && (result === "skipped" || result === ""));
    if (!passed) ok = false;
    lines.push(`${gate}: ${planned ? "planned" : "not planned"}, ${result === "" ? "did not run" : result}${passed ? "" : " — FAILED"}`);
  }
  return { conclusion: ok ? "success" : "failure", lines };
}

/**
 * What a failed gate prints to its job log: the check's title and the last
 * lines of its text, which is where a failing command's own output ends up.
 */
export function gateFailureTail(title: string, summary: string, lines = 60): string {
  const all = summary.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const tail = all.slice(-lines);
  const cut = all.length > tail.length ? `… (${all.length - tail.length} earlier line(s) are in the check run)\n` : "";
  return `gate failed: ${title}\n${cut}${tail.join("\n")}\n`;
}
