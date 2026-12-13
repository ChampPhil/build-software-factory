import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { invocation } from "./portable-spawn.js";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import type { RuleCounts } from "../commands/gates.js";
import { redactValues } from "./redact.js";

const execFileP = promisify(execFile);

/**
 * execFile that also starts a Windows launcher (`node_modules/.bin/eslint.cmd`)
 * with its arguments quoted, which execFile alone refuses; see portable-spawn.
 */
const exec = (
  cmd: string,
  args: readonly string[],
  opts: { cwd: string; encoding: "utf8"; maxBuffer: number; timeout?: number; env?: NodeJS.ProcessEnv },
): Promise<{ stdout: string; stderr: string }> => {
  const inv = invocation(cmd, args, opts.env === undefined ? {} : { env: opts.env });
  return execFileP(inv.file, [...inv.args], { ...opts, windowsVerbatimArguments: inv.verbatim });
};

/**
 * Running the repo's own tools and reading their output.
 *
 * The gates never ask an agent whether the checks passed; they run the tools
 * themselves and parse the results. Counts come out **per rule per file**,
 * because that is what the ratchet compares: a fix in one file must not pay
 * for a new violation in another.
 */

export interface ToolRunResult {
  readonly tool: string;
  readonly counts: RuleCounts;
  /** Every violation, for the check-run output a reviewer reads. */
  readonly findings: readonly Finding[];
  /** True when the tool could not run at all, as opposed to finding nothing. */
  readonly unavailable: boolean;
  readonly detail: string;
}

export interface Finding {
  readonly rule: string;
  readonly file: string;
  readonly line?: number;
  readonly message: string;
  readonly severity: "error" | "warning";
}

function addCount(counts: Record<string, Record<string, number>>, rule: string, file: string): void {
  const byFile = (counts[rule] ??= {});
  byFile[file] = (byFile[file] ?? 0) + 1;
}

/** Tool output carries absolute paths; the ratchet keys on repo-relative ones. */
function rel(root: string, file: string): string {
  const p = isAbsolute(file) ? relative(root, file) : file;
  return p.split("\\").join("/");
}

/* ------------------------------------------------------------------- eslint */

interface EslintFileResult {
  filePath: string;
  messages: {
    ruleId: string | null;
    severity: number;
    message: string;
    line?: number;
    suppressions?: { kind: string; justification?: string }[];
  }[];
  suppressedMessages?: {
    ruleId: string | null;
    message: string;
    line?: number;
    suppressions?: { kind: string; justification?: string }[];
  }[];
}

export async function runEslint(root: string, paths: readonly string[] = ["."]): Promise<ToolRunResult> {
  const bin = join(root, "node_modules", "eslint", "bin", "eslint.js");
  if (!existsSync(bin)) {
    return { tool: "eslint", counts: {}, findings: [], unavailable: true, detail: "eslint is not installed" };
  }

  let stdout: string;
  try {
    const res = await exec(
      process.execPath,
      [bin, ...paths, "--format", "json"],
      { cwd: root, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 },
    );
    stdout = String(res.stdout);
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    // eslint exits 1 when it finds problems, which is the ordinary case.
    if (typeof e.stdout === "string" && e.stdout.trim().startsWith("[")) {
      stdout = e.stdout;
    } else {
      return {
        tool: "eslint", counts: {}, findings: [], unavailable: true,
        detail: (e.stderr ?? e.message ?? "eslint failed").toString().slice(0, 4000),
      };
    }
  }

  return parseEslintReport(root, stdout);
}

/** Reads eslint's `--format json` output. */
export function parseEslintReport(root: string, text: string): ToolRunResult {
  const results = JSON.parse(text) as EslintFileResult[];
  const counts: Record<string, Record<string, number>> = {};
  const findings: Finding[] = [];

  for (const file of results) {
    const path = rel(root, file.filePath);
    for (const m of file.messages) {
      if (m.ruleId === null) continue; // a parse error, reported separately
      addCount(counts, m.ruleId, path);
      findings.push({
        rule: m.ruleId,
        file: path,
        ...(m.line === undefined ? {} : { line: m.line }),
        message: m.message,
        severity: m.severity >= 2 ? "error" : "warning",
      });
    }
  }
  return { tool: "eslint", counts, findings, unavailable: false, detail: "" };
}

/**
 * Suppressions eslint applied, from its own baseline file or from inline
 * comments. The gates count these: a suppression added without a reason is a
 * weakening, and the total is capped.
 */
/**
 * Parse an ESLint `eslint-suppressions.json` text into rule suppression counts.
 *
 * @param raw - Raw JSON text of `eslint-suppressions.json`.
 * @returns Map from `eslint:<rule>` to total suppression count across files.
 */
export function parseEslintSuppressions(raw: string): Readonly<Record<string, number>> {
  try {
    const doc = JSON.parse(raw) as Record<string, Record<string, { count: number }>>;
    const out: Record<string, number> = {};
    for (const [path, rules] of Object.entries(doc)) {
      for (const [rule, entry] of Object.entries(rules)) {
        const key = `eslint:${rule}`;
        out[key] = (out[key] ?? 0) + (entry?.count ?? 0);
        void path;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function eslintSuppressions(root: string): Readonly<Record<string, number>> {
  const file = join(root, "eslint-suppressions.json");
  if (!existsSync(file)) return {};
  try {
    return parseEslintSuppressions(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

/* --------------------------------------------------------------------- ruff */

interface RuffFinding {
  code: string | null;
  message: string;
  filename: string;
  location?: { row?: number };
}

/**
 * A tool as the repo installed it, where it did: a project's own linter lives
 * in its virtualenv or node_modules, not on the runner's PATH, and a gate that
 * looks only on PATH reports the tool missing on every PR.
 *
 * Checks Unix (`bin/`) and Windows (`Scripts/*.exe`, `node_modules/.bin/*.cmd`)
 * locations before falling back to PATH.
 *
 * @param root - Repository or subpackage directory.
 * @param name - Bare executable name (e.g. `"ruff"`, `"eslint"`).
 * @returns Resolved executable path or `name` to resolve via PATH.
 */
export function localTool(root: string, name: string): string {
  const candidates =
    process.platform === "win32"
      ? [
          join(root, ".venv", "Scripts", `${name}.exe`),
          join(root, "venv", "Scripts", `${name}.exe`),
          join(root, "node_modules", ".bin", `${name}.cmd`),
          join(root, ".venv", "bin", name),
          join(root, "venv", "bin", name),
          join(root, "node_modules", ".bin", name),
        ]
      : [
          join(root, ".venv", "bin", name),
          join(root, "venv", "bin", name),
          join(root, "node_modules", ".bin", name),
        ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return name;
}

export async function runRuff(root: string, paths: readonly string[] = ["."]): Promise<ToolRunResult> {
  let stdout: string;
  try {
    const res = await exec(localTool(root, "ruff"), ["check", "--no-cache", "--output-format", "json", ...paths], {
      cwd: root, encoding: "utf8", maxBuffer: 128 * 1024 * 1024,
    });
    stdout = String(res.stdout);
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string; code?: string };
    if (typeof e.stdout === "string" && e.stdout.trim().startsWith("[")) {
      stdout = e.stdout;
    } else {
      return {
        tool: "ruff", counts: {}, findings: [], unavailable: true,
        detail: (e.stderr ?? e.message ?? "ruff failed").toString().slice(0, 4000),
      };
    }
  }

  return parseRuffReport(root, stdout);
}

/** Reads ruff's `--output-format json` output. */
export function parseRuffReport(root: string, text: string): ToolRunResult {
  const hits = JSON.parse(text) as RuffFinding[];
  const counts: Record<string, Record<string, number>> = {};
  const findings: Finding[] = [];
  for (const h of hits) {
    const rule = h.code ?? "ruff";
    const path = rel(root, h.filename);
    addCount(counts, rule, path);
    findings.push({
      rule, file: path,
      ...(h.location?.row === undefined ? {} : { line: h.location.row }),
      message: h.message, severity: "error",
    });
  }
  return { tool: "ruff", counts, findings, unavailable: false, detail: "" };
}

/* ------------------------------------------------- more languages' linters */

/**
 * Runs a tool and returns its stdout even when it exits non-zero, which most
 * linters do when they find something. `null` means it could not run at all.
 */
async function capture(
  cmd: string,
  args: readonly string[],
  root: string,
  looksValid: (stdout: string) => boolean,
): Promise<{ stdout: string } | { unavailable: string }> {
  try {
    const res = await exec(cmd, [...args], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    return { stdout: String(res.stdout) };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    if (typeof e.stdout === "string" && looksValid(e.stdout)) return { stdout: e.stdout };
    // `||`, not `??`: a tool that is not installed has an empty stderr.
    return { unavailable: (e.stderr || e.message || `${cmd} failed`).toString().slice(0, 4000) };
  }
}

/** clippy, for Rust: one JSON message per line from cargo. */
export async function runClippy(root: string): Promise<ToolRunResult> {
  const r = await capture("cargo", ["clippy", "--quiet", "--message-format=json", "--", "-W", "clippy::all"], root,
    (o) => o.includes('"reason"'));
  if ("unavailable" in r) return { tool: "clippy", counts: {}, findings: [], unavailable: true, detail: r.unavailable };
  return parseClippyReport(root, r.stdout);
}

/** Reads cargo's `--message-format=json` output: one JSON message per line. */
export function parseClippyReport(root: string, text: string): ToolRunResult {
  const counts: Record<string, Record<string, number>> = {};
  const findings: Finding[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let msg: { reason?: string; message?: { code?: { code?: string } | null; message?: string; level?: string; spans?: { file_name?: string; line_start?: number; is_primary?: boolean }[] } };
    try { msg = JSON.parse(line) as typeof msg; } catch { continue; }
    if (msg.reason !== "compiler-message" || msg.message?.level === "note") continue;
    const span = msg.message?.spans?.find((s) => s.is_primary === true) ?? msg.message?.spans?.[0];
    if (span?.file_name === undefined) continue;
    const rule = msg.message?.code?.code ?? "rustc";
    const file = rel(root, span.file_name);
    addCount(counts, rule, file);
    findings.push({ rule, file, ...(span.line_start === undefined ? {} : { line: span.line_start }), message: msg.message?.message ?? "", severity: "error" });
  }
  return { tool: "clippy", counts, findings, unavailable: false, detail: "" };
}

/** go vet: `file:line:col: message`, keyed by analyzer where it says one. */
export async function runGoVet(root: string): Promise<ToolRunResult> {
  let out: string;
  try {
    const res = await exec("go", ["vet", "./..."], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    out = `${String(res.stdout)}\n${String(res.stderr)}`;
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string; code?: unknown };
    const text = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
    // go vet exits 1 with findings on stderr; anything else is a failure to run.
    if (!/\.go:\d+:\d+: /.test(text)) {
      return { tool: "go-vet", counts: {}, findings: [], unavailable: true, detail: (e.stderr ?? e.message ?? "go vet failed").toString().slice(0, 4000) };
    }
    out = text;
  }
  return parseGoVetReport(root, out);
}

/** Reads go vet's text output: `file:line:col: message`. */
export function parseGoVetReport(root: string, out: string): ToolRunResult {
  const counts: Record<string, Record<string, number>> = {};
  const findings: Finding[] = [];
  for (const line of out.split("\n")) {
    const m = /^(?:vet: )?([^:\s][^:]*\.go):(\d+):\d+: (.*)$/.exec(line.trim());
    if (m?.[1] === undefined) continue;
    // go vet prints `./pkg/file.go`; the other tools print `pkg/file.go`, and
    // the baselines are keyed by path, so they must agree.
    const file = rel(root, m[1].replace(/^\.\//, ""));
    const rule = "go-vet";
    addCount(counts, rule, file);
    findings.push({ rule, file, line: Number(m[2]), message: m[3] ?? "", severity: "error" });
  }
  return { tool: "go-vet", counts, findings, unavailable: false, detail: "" };
}

/** RuboCop, for Ruby. */
export async function runRubocop(root: string): Promise<ToolRunResult> {
  // Through bundler where the repo has a Gemfile: its rubocop, at its version.
  const viaBundle = existsSync(join(root, "Gemfile"));
  const r = await capture(
    viaBundle ? "bundle" : "rubocop",
    [...(viaBundle ? ["exec", "rubocop"] : []), "--format", "json", "--force-exclusion"],
    root,
    (o) => o.trim().startsWith("{"),
  );
  if ("unavailable" in r) return { tool: "rubocop", counts: {}, findings: [], unavailable: true, detail: r.unavailable };
  return parseRubocopReport(root, r.stdout);
}

/** Reads rubocop's `--format json` output. */
export function parseRubocopReport(root: string, text: string): ToolRunResult {
  const doc = JSON.parse(text) as { files?: { path?: string; offenses?: { cop_name?: string; message?: string; location?: { line?: number } }[] }[] };
  const counts: Record<string, Record<string, number>> = {};
  const findings: Finding[] = [];
  for (const f of doc.files ?? []) {
    for (const o of f.offenses ?? []) {
      const rule = o.cop_name ?? "rubocop";
      const file = rel(root, f.path ?? "");
      addCount(counts, rule, file);
      findings.push({ rule, file, ...(o.location?.line === undefined ? {} : { line: o.location.line }), message: o.message ?? "", severity: "error" });
    }
  }
  return { tool: "rubocop", counts, findings, unavailable: false, detail: "" };
}

/**
 * semgrep, over the repo's own guardrail rules. Language-independent, which
 * is what makes it the place a declared practice becomes a checked rule for
 * any codebase, whatever linter it does or does not use.
 */
export async function runSemgrep(root: string, configDir: string): Promise<ToolRunResult> {
  const r = await capture("semgrep", ["--config", configDir, "--json", "--quiet", "--metrics=off", "."], root,
    (o) => o.trim().startsWith("{"));
  if ("unavailable" in r) return { tool: "semgrep", counts: {}, findings: [], unavailable: true, detail: r.unavailable };
  return parseSemgrepReport(root, r.stdout);
}

/** Reads semgrep's `--json` output. */
export function parseSemgrepReport(root: string, text: string): ToolRunResult {
  const doc = JSON.parse(text) as { results?: { check_id?: string; path?: string; start?: { line?: number }; extra?: { message?: string } }[] };
  const counts: Record<string, Record<string, number>> = {};
  const findings: Finding[] = [];
  for (const h of doc.results ?? []) {
    const rule = (h.check_id ?? "semgrep").split(".").pop() ?? "semgrep";
    const file = rel(root, h.path ?? "");
    addCount(counts, rule, file);
    findings.push({ rule, file, ...(h.start?.line === undefined ? {} : { line: h.start.line }), message: h.extra?.message ?? "", severity: "error" });
  }
  return { tool: "semgrep", counts, findings, unavailable: false, detail: "" };
}

/* ----------------------------------------------------------------- coverage */

export interface CoverageNumbers {
  readonly total_pct: number;
  /** Per-file line coverage, so diff coverage can be worked out for changed files. */
  readonly by_file: Readonly<Record<string, { covered: number; total: number }>>;
  /** Hits per executable line, where the format records them (lcov, Cobertura). */
  readonly lines?: Readonly<Record<string, Readonly<Record<number, number>>>>;
}

/**
 * Reads whatever coverage report the repo already produces. Preferring the
 * repo's own output over re-instrumenting means the number the gate uses is
 * the number the team sees.
 */
/**
 * The coverage report setup declared (the sandbox's coverage_report), and
 * nothing else: no place is guessed. When the declaration names a `convert`
 * command, it runs first, for a tool that writes none of the three formats.
 * With no declaration the answer is null: coverage is not measured here.
 */
export function readCoverage(
  root: string,
  declared?: { readonly path: string; readonly format: "lcov" | "cobertura" | "istanbul-summary"; readonly convert?: string },
): CoverageNumbers | null {
  if (declared === undefined) return null;
  if (declared.convert !== undefined && declared.convert.trim() !== "") {
    try {
      execFileSync("bash", ["-c", declared.convert], { cwd: root, stdio: "ignore", timeout: 10 * 60_000 });
    } catch {
      // The report is read below; a convert that failed leaves none, which the gate says plainly.
    }
  }
  const file = isAbsolute(declared.path) ? declared.path : join(root, declared.path);
  if (!existsSync(file)) return null;
  if (declared.format === "lcov") return fromLcov(root, file);
  if (declared.format === "cobertura") return fromCoberturaish(root, file);
  return fromIstanbulSummary(root, file);
}

function fromIstanbulSummary(root: string, file: string): CoverageNumbers | null {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      { lines?: { pct?: number; covered?: number; total?: number } }
    >;
    const byFile: Record<string, { covered: number; total: number }> = {};
    for (const [key, entry] of Object.entries(doc)) {
      if (key === "total") continue;
      const lines = entry.lines ?? {};
      byFile[rel(root, key)] = { covered: lines.covered ?? 0, total: lines.total ?? 0 };
    }
    const total = doc["total"]?.lines?.pct;
    return { total_pct: typeof total === "number" ? total : overall(byFile), by_file: byFile };
  } catch {
    return null;
  }
}

function fromLcov(root: string, file: string): CoverageNumbers | null {
  try {
    const text = readFileSync(file, "utf8");
    const byFile: Record<string, { covered: number; total: number }> = {};
    const lines: Record<string, Record<number, number>> = {};
    let current: string | null = null;
    let found = 0;
    let hit = 0;
    for (const line of text.split("\n")) {
      if (line.startsWith("SF:")) {
        current = rel(root, line.slice(3).trim());
        found = 0;
        hit = 0;
      } else if (line.startsWith("DA:") && current !== null) {
        const [n, h] = line.slice(3).split(",");
        const no = Number(n);
        if (Number.isInteger(no)) {
          const byLine = (lines[current] ??= {});
          byLine[no] = Math.max(byLine[no] ?? 0, Number(h) || 0);
        }
      } else if (line.startsWith("LF:")) {
        found = Number(line.slice(3));
      } else if (line.startsWith("LH:")) {
        hit = Number(line.slice(3));
      } else if (line.startsWith("end_of_record") && current !== null) {
        byFile[current] = { covered: hit, total: found };
        current = null;
      }
    }
    return { total_pct: overall(byFile), by_file: byFile, lines };
  } catch {
    return null;
  }
}

function fromCoberturaish(root: string, file: string): CoverageNumbers | null {
  try {
    const text = readFileSync(file, "utf8");
    const byFile: Record<string, { covered: number; total: number }> = {};
    // Deliberately a small regex read rather than an XML dependency: all that
    // is needed is each class's filename and its line hits.
    // A class's filename is relative to one of the report's <source> dirs
    // (coverage.py, and most tools that write Cobertura), or absolute.
    const lines: Record<string, Record<number, number>> = {};
    const sources = [...text.matchAll(/<source>([^<]+)<\/source>/g)].map((m) => (m[1] ?? "").trim());
    const resolve = (f: string): string => {
      if (isAbsolute(f)) return rel(root, f);
      for (const src of sources) {
        const abs = isAbsolute(src) ? join(src, f) : join(root, src, f);
        if (existsSync(abs)) return rel(root, abs);
      }
      return rel(root, f);
    };
    const classRe = /<class[^>]*filename="([^"]+)"[\s\S]*?<\/class>/g;
    for (const m of text.matchAll(classRe)) {
      const path = resolve(m[1] ?? "");
      const block = m[0];
      let covered = 0;
      let total = 0;
      const byLine = (lines[path] ??= {});
      for (const line of block.matchAll(/<line\b([^>]*)\/>/g)) {
        const attrs = line[1] ?? "";
        const hits = /\bhits="(\d+)"/.exec(attrs);
        if (hits === null) continue;
        total++;
        if (Number(hits[1]) > 0) covered++;
        const no = /\bnumber="(\d+)"/.exec(attrs);
        if (no !== null) byLine[Number(no[1])] = Math.max(byLine[Number(no[1])] ?? 0, Number(hits[1]));
      }
      // A file can appear as several classes (Java inner classes, C# partials).
      const prev = byFile[path];
      byFile[path] = prev === undefined ? { covered, total } : { covered: prev.covered + covered, total: prev.total + total };
    }
    if (Object.keys(byFile).length === 0) return null;
    return { total_pct: overall(byFile), by_file: byFile, lines };
  } catch {
    return null;
  }
}

function overall(byFile: Readonly<Record<string, { covered: number; total: number }>>): number {
  let covered = 0;
  let total = 0;
  for (const v of Object.values(byFile)) {
    covered += v.covered;
    total += v.total;
  }
  if (total === 0) return 0;
  return Math.round((covered / total) * 1000) / 10;
}

/**
 * Coverage of the changed files only — the main check, because a repo with a
 * low total can still require new code to be covered.
 */
export function diffCoverage(
  coverage: CoverageNumbers,
  changedFiles: readonly string[],
  changedLines?: Readonly<Record<string, ReadonlySet<number>>>,
): number | null {
  let covered = 0;
  let total = 0;
  for (const file of changedFiles) {
    // Where the report has per-line hits and the diff says which lines
    // changed, only the changed executable lines count: new uncovered lines
    // in a well-covered file must not hide behind the file's total.
    const byLine = coverage.lines?.[file];
    const changed = changedLines?.[file];
    if (byLine !== undefined && changed !== undefined) {
      for (const n of changed) {
        const h = byLine[n];
        if (h === undefined) continue;
        total++;
        if (h > 0) covered++;
      }
      continue;
    }
    const entry = coverage.by_file[file];
    if (entry === undefined) continue;
    covered += entry.covered;
    total += entry.total;
  }
  // No changed file appears in the report: there is nothing to measure, which
  // is different from measuring zero.
  if (total === 0) return null;
  return Math.round((covered / total) * 1000) / 10;
}

/**
 * Which changed lines no test runs, one entry per file, most missed first.
 * A percentage alone does not say what to test.
 */
export function uncoveredChanged(
  coverage: CoverageNumbers,
  changedFiles: readonly string[],
  changedLines?: Readonly<Record<string, ReadonlySet<number>>>,
): string[] {
  const out: { missed: number; text: string }[] = [];
  for (const file of changedFiles) {
    const byLine = coverage.lines?.[file];
    const changed = changedLines?.[file];
    if (byLine !== undefined && changed !== undefined) {
      const missed = [...changed].filter((n) => byLine[n] === 0).sort((a, b) => a - b);
      if (missed.length > 0) out.push({ missed: missed.length, text: `${file} lines ${ranges(missed)}` });
      continue;
    }
    const entry = coverage.by_file[file];
    if (entry !== undefined && entry.covered < entry.total) out.push({ missed: entry.total - entry.covered, text: `${file} (${entry.total - entry.covered} of ${entry.total} lines)` });
  }
  const sorted = out.sort((a, b) => b.missed - a.missed).map((x) => x.text);
  return sorted.length <= 12 ? sorted : [...sorted.slice(0, 12), `and ${sorted.length - 12} more files`];
}

/** 3, 4, 5, 9 as "3-5, 9". */
function ranges(sorted: readonly number[]): string {
  const out: [number, number][] = [];
  for (const n of sorted) {
    const last = out.at(-1);
    if (last !== undefined && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  const text = out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  return text.length <= 20 ? text.join(", ") : `${text.slice(0, 20).join(", ")}, and more`;
}

/** Skipped tests, counted so the cap can be enforced. */
export async function countSkips(root: string): Promise<number> {
  const patterns = [
    /\b(?:it|test|describe)\.skip\s*\(/g,
    /\b(?:it|test|describe)\.todo\s*\(/g,
    /@pytest\.mark\.skip/g,
    /\bt\.Skip\s*\(/g,
  ];
  let count = 0;
  const files = await listSourceFiles(root);
  for (const f of files) {
    let text: string;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const re of patterns) count += [...text.matchAll(re)].length;
  }
  return count;
}

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "target", "vendor", ".venv", "venv",
  "__pycache__", ".next", "coverage", ".bsf-rule-check",
]);

async function listSourceFiles(root: string): Promise<string[]> {
  const { readdirSync } = await import("node:fs");
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 8) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (/\.(ts|tsx|js|jsx|mjs|cjs|py|go)$/.test(e.name)) out.push(full);
    }
  };
  walk(root, 0);
  return out;
}

/* -------------------------------------------------------------------- SARIF */

interface SarifLog {
  runs?: {
    tool?: { driver?: { name?: string } };
    originalUriBaseIds?: Record<string, { uri?: string }>;
    results?: {
      ruleId?: string;
      rule?: { id?: string };
      level?: string;
      message?: { text?: string };
      suppressions?: unknown[];
      locations?: { physicalLocation?: { artifactLocation?: { uri?: string; uriBaseId?: string }; region?: { startLine?: number } } }[];
    }[];
  }[];
}

/** SARIF's file URIs are file://, absolute, or relative to a base; the ratchet keys on repo-relative paths. */
function sarifPath(root: string, uri: string, base: string | undefined): string {
  let p = uri.startsWith("file://") ? decodeURIComponent(new URL(uri).pathname) : decodeURIComponent(uri);
  if (!isAbsolute(p) && base !== undefined) {
    const b = base.startsWith("file://") ? decodeURIComponent(new URL(base).pathname) : base;
    p = join(b, p);
  }
  return rel(root, p);
}

/** Counts per rule per file from a SARIF log. Suppressed results do not count. */
export function countSarif(root: string, text: string, tool: string): ToolRunResult {
  let log: SarifLog;
  try {
    log = JSON.parse(text) as SarifLog;
  } catch (e) {
    return { tool, counts: {}, findings: [], unavailable: true, detail: `its SARIF did not parse: ${(e as Error).message}` };
  }
  if (!Array.isArray(log.runs)) {
    return { tool, counts: {}, findings: [], unavailable: true, detail: "its output is not SARIF: no runs" };
  }
  const counts: Record<string, Record<string, number>> = {};
  const findings: Finding[] = [];
  for (const run of log.runs) {
    for (const r of run.results ?? []) {
      if ((r.suppressions ?? []).length > 0) continue;
      const rule = r.ruleId ?? r.rule?.id ?? "unnamed";
      const loc = r.locations?.[0]?.physicalLocation;
      const uri = loc?.artifactLocation?.uri;
      if (uri === undefined) continue;
      const baseId = loc?.artifactLocation?.uriBaseId;
      const base = baseId === undefined ? undefined : run.originalUriBaseIds?.[baseId]?.uri;
      const file = sarifPath(root, uri, base);
      addCount(counts, rule, file);
      findings.push({
        rule,
        file,
        ...(loc?.region?.startLine === undefined ? {} : { line: loc.region.startLine }),
        message: r.message?.text ?? rule,
        severity: r.level === "error" ? "error" : "warning",
      });
    }
  }
  return { tool, counts, findings, unavailable: false, detail: "" };
}

/**
 * A checker setup declared: run its command (a finding is usually a non-zero
 * exit, so the exit code is not the verdict) and count the SARIF it writes.
 * No SARIF afterwards means it did not run, which is not a pass.
 */
export async function runSarifCheck(
  root: string,
  check: { readonly name: string; readonly command: string; readonly sarif: string; readonly reader?: string },
  env?: Record<string, string>,
  /** Secret values to replace in the command's own error output, when it ran with a sandbox's environment. */
  secrets: readonly string[] = [],
): Promise<ToolRunResult> {
  const out = isAbsolute(check.sarif) ? check.sarif : join(root, check.sarif);
  const reader = check.reader ?? "sarif";
  const read = READERS[reader];
  if (read === undefined) {
    return { tool: check.name, counts: {}, findings: [], unavailable: true, detail: `no reader named "${reader}" (known: sarif, ${Object.keys(READERS).filter((k) => k !== "sarif").join(", ")})` };
  }
  let detail = "";
  try {
    await exec("bash", ["-c", check.command], {
      cwd: root, encoding: "utf8", maxBuffer: 128 * 1024 * 1024, timeout: 20 * 60_000,
      ...(env === undefined ? {} : { env }),
    });
  } catch (err) {
    const e = err as { stderr?: string; code?: unknown };
    const stderr = secrets.length === 0 ? String(e.stderr ?? "") : redactValues(String(e.stderr ?? ""), secrets);
    detail = `exit ${String(e.code)}: ${stderr.slice(-400)}`;
  }
  if (!existsSync(out)) {
    return { tool: check.name, counts: {}, findings: [], unavailable: true, detail: `wrote no ${reader === "sarif" ? "SARIF" : `${reader} report`} at ${check.sarif}${detail === "" ? "" : ` (${detail})`}` };
  }
  try {
    return { ...read(root, readFileSync(out, "utf8"), check.name), tool: check.name };
  } catch (err) {
    return { tool: check.name, counts: {}, findings: [], unavailable: true, detail: `could not read the ${reader} report at ${check.sarif}: ${err instanceof Error ? err.message.split("\n")[0] ?? "" : String(err)}` };
  }
}

/**
 * Plain-text findings in the form many tools can print: `file:line:col: level: message [CODE]`
 * (the "gcc" format of compilers and of linters such as ShellCheck). Each finding is
 * counted under its bracketed code, or under the level when it has none.
 */
export function parseGccReport(root: string, out: string, tool = "gcc"): ToolRunResult {
  const counts: Record<string, Record<string, number>> = {};
  const findings: Finding[] = [];
  for (const line of out.split("\n")) {
    const m = /^(.+?):(\d+):(?:\d+:)?\s*(error|warning|note|info|style)\s*:\s*(.*?)(?:\s*\[([^\]]+)\])?\s*$/.exec(line.trim());
    if (m?.[1] === undefined) continue;
    const file = rel(root, m[1].replace(/^\.\//, ""));
    const rule = m[5] ?? m[3] ?? "finding";
    addCount(counts, rule, file);
    findings.push({ rule, file, line: Number(m[2]), message: m[4] ?? "", severity: m[3] === "error" ? "error" : "warning" });
  }
  return { tool, counts, findings, unavailable: false, detail: "" };
}

/** The named readers a declared check can use. `sarif` is the default; the others are ready-made for tools with their own output. */
export const READERS: Readonly<Record<string, (root: string, text: string, tool: string) => ToolRunResult>> = {
  sarif: (root, text, tool) => countSarif(root, text, tool),
  gcc: (root, text, tool) => parseGccReport(root, text, tool),
  eslint: parseEslintReport,
  ruff: parseRuffReport,
  clippy: parseClippyReport,
  "go-vet": parseGoVetReport,
  rubocop: parseRubocopReport,
  semgrep: parseSemgrepReport,
};
