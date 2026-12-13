import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
import { runProseGate, selectProse, type ProseAI, type ProseGateResult } from "./gates-prose.js";
import {
  parseEslintSuppressions,
  readCoverage,
  diffCoverage, uncoveredChanged,
  countSkips,
  type Finding,
  type ToolRunResult,
  runSemgrep,
  runSarifCheck,
} from "../lib/tools.js";
import type { SandboxManifest, StaticCheck } from "./sandbox.js";
import { comparisonRefs } from "../lib/default-branch.js";
import { runDeclaredGuardrails } from "./guardrails-run.js";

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
  /** Optional explicit before-state counts of declared ignore entries (tests / caller override). */
  readonly nativeSuppressionsBefore?: Readonly<Record<string, number>>;
  /**
   * The models that read the change against the written rules. Undefined
   * when no model key is available: a change the rules cover then counts as
   * a configured check that could not run, same as a tool that is missing.
   */
  readonly prose?: ProseAI;
  readonly proseInVerifier?: boolean;
}

export interface StaticGateResult {
  readonly conclusion: "success" | "failure" | "neutral";
  readonly ratchet: RatchetResult;
  /** Where the guardrail list and the checkers' own rules disagree, in plain words. Empty when they agree. */
  readonly guardrailProblems: readonly string[];
  readonly weakening: readonly WeakeningFinding[];
  /** Always-loaded prose this change grew past its budget. */
  readonly prose: BudgetVerdict;
  /** The written rules (guardrails of kind `prose`) read against this change; null when none cover it. */
  readonly proseRules: ProseGateResult | null;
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

/** Where the repo's own semgrep rules live; they run whenever a semgrep check is declared. */
const SEMGREP_RULES_DIR = ".factory/guardrails/semgrep";

/**
 * Every static check the sandbox record declares, run once: what the gate
 * judges and what setup baselines, plus the command each active static
 * guardrail declares for itself. Nothing is found by looking for a tool's
 * files: a check that is not declared does not run.
 */
export async function runStaticTools(
  root: string,
  declared: { readonly checks: readonly StaticCheck[]; readonly env?: Record<string, string> } = { checks: [] },
): Promise<{ results: ToolRunResult[]; unavailable: { tool: string; detail: string; configured: boolean }[] }> {
  const results: ToolRunResult[] = [];
  // `configured`: the sandbox record asked for this check, so its absence fails the gate.
  const unavailable: { tool: string; detail: string; configured: boolean }[] = [];
  for (const check of declared.checks) {
    const r = await runSarifCheck(root, check, declared.env);
    if (r.unavailable) unavailable.push({ tool: check.name, detail: r.detail, configured: true });
    else results.push(r);
  }
  // The repo's own semgrep rules, where declared practices that a pattern can
  // check end up, run whenever semgrep is one of the declared checks.
  const semgrepDir = join(root, SEMGREP_RULES_DIR);
  const semgrepDeclared = declared.checks.some((c) => c.reader === "semgrep");
  const ownRulesRun = declared.checks.some((c) => c.reader === "semgrep" && c.command.includes(SEMGREP_RULES_DIR));
  if (semgrepDeclared && !ownRulesRun && existsSync(semgrepDir)) {
    const r = await runSemgrep(root, semgrepDir);
    if (r.unavailable) unavailable.push({ tool: "semgrep", detail: r.detail, configured: true });
    else results.push(r);
  }
  // A static guardrail that names its own command is run by that command, so a rule added after setup is enforced and not only written down.
  const own = await runDeclaredGuardrails(root);
  results.push(...own.results);
  for (const u of own.unavailable) unavailable.push({ ...u, configured: true });
  return { results, unavailable };
}

/**
 * The files the declared checks say are theirs: each check's config files and
 * its ignore file. The policy protects these like any guardrail, so a change
 * cannot loosen a checker by editing the file that tells it what to skip.
 */
export function declaredConfigPaths(checks: readonly StaticCheck[]): readonly string[] {
  const out = new Set<string>();
  for (const c of checks) {
    for (const f of c.config ?? []) out.add(f);
    if (c.ignores?.file !== undefined) out.add(c.ignores.file);
  }
  return [...out].sort();
}

/** The policy with the declared checks' files added to its guardrail paths. The policy itself is not changed. */
export function withDeclaredConfigs(policy: Policy, checks: readonly StaticCheck[]): Policy {
  const extra = declaredConfigPaths(checks).filter((f) => !policy.paths.guardrails.includes(f));
  return extra.length === 0 ? policy : { ...policy, paths: { ...policy.paths, guardrails: [...policy.paths.guardrails, ...extra] } };
}

/** A key that can never clash with a rule name. */
const ignoreKey = (check: string, what: string): string => `${check}:${what}`;

/** Counts the entries of an "ignore" file: an eslint-style suppressions file by rule, any other file by line. */
function countIgnoreFile(check: string, raw: string): Record<string, number> {
  const eslintShape = parseEslintSuppressions(raw);
  if (Object.keys(eslintShape).length > 0) return { ...eslintShape };
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
  return lines.length === 0 ? {} : { [ignoreKey(check, "entries")]: lines.length };
}

function gitOk(root: string, args: readonly string[]): boolean {
  try {
    execFileSync("git", [...args], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Matches of an extended regular expression across the tracked and new files, at a ref or in the working tree. */
function countPattern(root: string, pattern: string, ref: string | null): number {
  try {
    const out = execFileSync(
      "git", ["grep", "-c", "-I", "-E", ...(ref === null ? ["--untracked"] : []), "-e", pattern, ...(ref === null ? [] : [ref])],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 },
    );
    let total = 0;
    for (const line of out.split("\n")) {
      const n = Number(line.slice(line.lastIndexOf(":") + 1));
      if (line !== "" && Number.isFinite(n)) total += n;
    }
    return total;
  } catch {
    // git grep exits 1 when nothing matches.
    return 0;
  }
}

/**
 * How many "ignore this" entries each declared check has: the entries of its
 * `ignores.file`, and the matches of its `ignores.pattern` across the tree.
 * With a base ref, counted as the base branch has them; without, as the
 * checkout has them now. A base that cannot be read counts as the checkout, so
 * a repo with no history never looks like it added everything.
 */
export function ignoreCounts(
  root: string,
  checks: readonly StaticCheck[],
  baseRef?: string,
  useBase = false,
): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  let ref: string | null = null;
  if (useBase && gitOk(root, ["rev-parse", "--git-dir"])) {
    ref = comparisonRefs(root, baseRef).find((r) => gitOk(root, ["rev-parse", "--verify", "--quiet", r])) ?? null;
  }
  for (const check of checks) {
    const ig = check.ignores;
    if (ig === undefined) continue;
    if (ig.file !== undefined) {
      let raw: string | null = null;
      try {
        raw = ref === null
          ? (existsSync(join(root, ig.file)) ? readFileSync(join(root, ig.file), "utf8") : null)
          : execFileSync("git", ["show", `${ref}:${ig.file}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      } catch {
        raw = null; // the file did not exist at the base: 0 entries there
      }
      if (raw !== null) {
        for (const [k, n] of Object.entries(countIgnoreFile(check.name, raw))) out[k] = (out[k] ?? 0) + n;
      }
    }
    if (ig.pattern !== undefined) {
      const n = countPattern(root, ig.pattern, ref);
      if (n > 0) out[ignoreKey(check.name, "markers")] = n;
    }
  }
  return out;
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
        nativeSuppressions: input.nativeSuppressionsBefore ?? ignoreCounts(root, input.declared?.checks ?? [], input.proseBase, true),
      },
      after: {
        baselines: input.baselineAfter,
        coverage: input.coverageAfter,
        rules: Object.keys(countsFromBaselines(input.baselineAfter)),
        nativeSuppressions: ignoreCounts(root, input.declared?.checks ?? []),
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

  // The written rules (prose guardrails), read against the files this change
  // touches. Only a change the rules cover owes a reading; with nothing
  // covered there is nothing to read, and this stays null.
  let proseRules: ProseGateResult | null = null;
  if (input.guardrailsAfter !== undefined && input.proseInVerifier !== true) {
    const owed = selectProse(input.guardrailsAfter, input.changedFiles);
    if (owed.length > 0) {
      proseRules = input.prose === undefined
        ? {
            conclusion: "failure",
            findings: [],
            unread: owed.length,
            stopped: "no model key was available",
            summary: "A written rule covers a file this change touches, and no model key was available to read the change against it. A pass cannot be reported for a rule that was not checked.",
          }
        : await runProseGate({ root, list: input.guardrailsAfter, changedFiles: input.changedFiles, ai: input.prose });
    }
  }

  // A tool that could not run is not a pass, and neither is no tool at all:
  // both are neutral, so "nothing was checked" never shows as a green tick.
  const nothingRan = results.length === 0;
  // A tool the repo or the factory configured, that could not run, fails the
  // gate: its rules were not checked, and a green tick would say they were.
  const missingConfigured = unavailable.filter((u) => u.configured);
  const conclusion: StaticGateResult["conclusion"] =
    ratchet.ok && weakening.length === 0 && guardrailProblems.length === 0 && prose.ok && missingConfigured.length === 0 && proseRules?.conclusion !== "failure"
      ? (nothingRan ? "neutral" : "success")
      : "failure";

  return {
    conclusion,
    ratchet,
    guardrailProblems,
    weakening,
    prose,
    proseRules,
    findings: results.flatMap((r) => r.findings),
    toolsRun: results.map((r) => r.tool),
    toolsUnavailable: unavailable,
    summary:
      nothingRan && unavailable.length === 0
        ? "No static check is declared for this repository, so nothing was checked. " +
          "A check is declared in the sandbox record, with the command that runs it and the report it writes.\n\n" + summarizeStatic({ ratchet, weakening, guardrailProblems, prose, proseRules, results, unavailable })
        : summarizeStatic({ ratchet, weakening, guardrailProblems, prose, proseRules, results, unavailable }),
  };
}

/**
 * Problems with the guardrail list and the checkers' rules, in plain words.
 *
 * A repo with no list and no checker rules has nothing to disagree, so it has
 * no problems; a checker rule with no list, or a list with no file, does.
 */
export function guardrailListProblems(root: string): readonly string[] {
  if (!existsSync(join(root, GUARDRAILS_PATH)) && toolRulesOf(root).own.size === 0) return [];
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
  proseRules?: ProseGateResult | null;
  results: readonly ToolRunResult[];
  unavailable: readonly { tool: string; detail: string }[];
}): string {
  const lines: string[] = [];

  if (args.proseRules !== undefined && args.proseRules !== null) {
    lines.push(args.proseRules.summary, "");
  }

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
    // No report is declared, so no number is measured, and the gate does not
    // guess where one might be. Not measured is not failed.
    return {
      conclusion: "neutral",
      diff_pct: null,
      total_pct: null,
      skips,
      failures: [],
      next: null,
      summary: "Coverage is not measured here: the sandbox record declares no coverage report.",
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
    // A gate that was planned and skipped did not fail: something before it did, and it never got to run.
    // Saying FAILED for it named a gate that was never tried, in the notes the builder and the live status read.
    const note = passed ? "" : result === "skipped" ? " — did not run, because an earlier gate failed" : " — FAILED";
    lines.push(`${gate}: ${planned ? "planned" : "not planned"}, ${result === "" ? "did not run" : result}${note}`);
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
