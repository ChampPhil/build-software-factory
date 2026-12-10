import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  activeOf, RULES_DIR, SEMGREP_DIR, type Guardrail, type GuardrailList,
} from "../lib/guardrails.js";
import {
  ClippyRunner, EslintRunner, GoVetRunner, JavacLintRunner, RuffRunner, SemgrepRunner, verifyRule,
  type RulePack, type RulePackRule, type RulePackTool, type ToolRunner,
} from "./rulepack.js";

/** The runner for a pack's tool, or null when this runner has none for it. */
export function runnerFor(root: string, pack: RulePack, tool: RulePackTool): ToolRunner | null {
  const ext = (pack.extensions?.[0] ?? ".ts").replace(/^\./, "");
  switch (tool.id) {
    case "eslint":
      return new EslintRunner(root, ext, tool.base_config ?? {});
    case "ruff":
      return new RuffRunner();
    case "semgrep":
      return new SemgrepRunner(pack.language);
    case "clippy":
      return new ClippyRunner();
    case "go-vet":
      return new GoVetRunner();
    case "javac-lint":
      return new JavacLintRunner();
    default:
      return null;
  }
}

/**
 * `bsf guardrails prove`: show that each guardrail does what it says.
 *
 * - Static: the rule fails on its bad example and passes on its good one.
 * - Formal: the checker passes on the spec, and fails on a copy of the spec
 *   with the seeded violation laid over it, inside the time limit.
 * - Prose: a model reads the examples once and says they show the rule.
 * - Runtime: nothing to run; the verifier does these. They are checked for shape.
 */

export type ProofOutcome =
  | { readonly id: string; readonly kind: Guardrail["kind"]; readonly ok: true }
  | { readonly id: string; readonly kind: Guardrail["kind"]; readonly ok: false; readonly why: string }
  | { readonly id: string; readonly kind: Guardrail["kind"]; readonly ok: null; readonly why: string };

export type ProseReader = (g: Guardrail) => Promise<{ readonly shows: boolean; readonly why: string } | null>;

export interface RunResult { readonly code: number | null; readonly timedOut: boolean; readonly output: string }

export type Run = (command: string, cwd: string, limitS: number) => Promise<RunResult>;

/** Runs a checker command in a folder with a time limit. */
export const runCommand: Run = (command, cwd, limitS) =>
  new Promise((resolve) => {
    execFile(command, { cwd, shell: true, timeout: limitS * 1000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
      const timedOut = e !== null && e.killed === true;
      const code = e === null ? 0 : typeof e.code === "number" ? e.code : 1;
      resolve({ code, timedOut, output: `${stdout}${stderr}`.slice(-200_000) });
    });
  });

export async function proveFormal(root: string, g: Guardrail, run: Run = runCommand): Promise<ProofOutcome> {
  const limit = g.time_limit_s ?? 60;
  const spec = join(root, g.spec ?? "");
  if (!existsSync(spec)) return { id: g.id, kind: "formal", ok: false, why: `the spec folder ${g.spec} does not exist` };
  const seeded = g.seeded_violation ?? "";
  if (!existsSync(join(spec, seeded))) return { id: g.id, kind: "formal", ok: false, why: `the seeded violation ${seeded} is missing` };
  const real = await run(g.command ?? "", spec, limit);
  if (real.timedOut) return { id: g.id, kind: "formal", ok: false, why: `the checker did not finish in ${limit} seconds` };
  if (real.code !== 0) return { id: g.id, kind: "formal", ok: false, why: `the checker rejected the spec itself: ${real.output.trim().split("\n").slice(-3).join(" | ")}` };
  const dir = mkdtempSync(join(tmpdir(), "bsf-formal-"));
  try {
    cpSync(spec, dir, { recursive: true, filter: (src) => basename(src) !== seeded || src === spec });
    cpSync(join(spec, seeded), dir, { recursive: true });
    const bad = await run(g.command ?? "", dir, limit);
    if (bad.timedOut) return { id: g.id, kind: "formal", ok: false, why: `the checker did not finish in ${limit} seconds on the seeded violation` };
    if (bad.code === 0) return { id: g.id, kind: "formal", ok: false, why: "the checker passed the seeded violation, so it would not catch a real one" };
    return { id: g.id, kind: "formal", ok: true };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function packRule(root: string, g: Guardrail): { readonly pack: RulePack; readonly rule: RulePackRule; readonly tool: RulePackTool } | null {
  const dir = join(root, RULES_DIR);
  if (!existsSync(dir) || g.tool === undefined) return null;
  for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    const pack = parseYaml(readFileSync(join(dir, f), "utf8")) as RulePack;
    const rule = pack.rules.find((r) => r.id === g.tool?.rule && r.tool === g.tool.id);
    const tool = pack.tools.find((t) => t.id === g.tool?.id);
    if (rule !== undefined && tool !== undefined) return { pack, rule, tool };
  }
  return null;
}

/** A repo's own semgrep rule: fires on `bad`, stays quiet on `good`. */
async function proveSemgrep(root: string, g: Guardrail, run: Run): Promise<ProofOutcome> {
  const dir = join(root, SEMGREP_DIR);
  const file = existsSync(dir)
    ? readdirSync(dir).find((f) => /\.ya?ml$/.test(f) && (parseYaml(readFileSync(join(dir, f), "utf8")) as { rules?: { id: string }[] } | null)?.rules?.some((r) => r.id === g.tool?.rule))
    : undefined;
  if (file === undefined) return { id: g.id, kind: "static", ok: false, why: `semgrep rule ${g.tool?.rule} not found under ${SEMGREP_DIR}` };
  const ext = extname(g.scope?.[0] ?? "") || ".txt";
  const work = mkdtempSync(join(tmpdir(), "bsf-semgrep-"));
  try {
    const fires = async (name: string, src: string): Promise<boolean | string> => {
      writeFileSync(join(work, `${name}${ext}`), src);
      const r = await run(`semgrep --quiet --error --config "${join(dir, file)}" "${join(work, `${name}${ext}`)}"`, work, 120);
      if (r.timedOut) return "semgrep timed out";
      if (r.code === 0) return false;
      if (r.code === 1) return true;
      return `semgrep failed: ${r.output.trim().split("\n").slice(-1)[0] ?? ""}`;
    };
    const bad = await fires("bad", g.bad ?? "");
    const good = await fires("good", g.good ?? "");
    if (typeof bad === "string") return { id: g.id, kind: "static", ok: null, why: bad };
    if (typeof good === "string") return { id: g.id, kind: "static", ok: null, why: good };
    if (!bad) return { id: g.id, kind: "static", ok: false, why: "the rule did not fire on its bad example" };
    if (good) return { id: g.id, kind: "static", ok: false, why: "the rule fired on its good example" };
    return { id: g.id, kind: "static", ok: true };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * A guardrail whose tool declares its own command: the command runs on a file
 * holding the bad example and must fail, then on a file holding the good
 * example and must pass. A command that gives the same answer on both
 * proves nothing, so it is refused.
 */
async function proveDeclared(g: Guardrail, command: string, run: Run, root: string): Promise<ProofOutcome> {
  const ext = (g.tool?.ext ?? extname(g.scope?.[0] ?? "")) || ".txt";
  const dotted = ext.startsWith(".") ? ext : `.${ext}`;
  const work = mkdtempSync(join(tmpdir(), "bsf-static-"));
  try {
    const exits = async (name: string, src: string): Promise<{ readonly code: number | null; readonly note: string } | string> => {
      const file = join(work, `${name}${dotted}`);
      writeFileSync(file, src);
      // {file} is the example; {root} is the repository, because the example sits in a scratch folder with none of the repository around it.
      const r = await run(command.split("{file}").join(`"${file}"`).split("{root}").join(`"${root}"`), work, 120);
      if (r.timedOut) return "the command did not finish in 120 seconds";
      return { code: r.code, note: r.output.trim().split("\n").slice(-2).join(" | ") };
    };
    const bad = await exits("bad", g.bad ?? "");
    if (typeof bad === "string") return { id: g.id, kind: "static", ok: false, why: bad };
    const good = await exits("good", g.good ?? "");
    if (typeof good === "string") return { id: g.id, kind: "static", ok: false, why: good };
    if (bad.code === 0 && good.code === 0) {
      return { id: g.id, kind: "static", ok: false, why: "the command passed the bad example as well as the good one, so it would not catch a real mistake" };
    }
    if (bad.code !== 0 && good.code !== 0) {
      return { id: g.id, kind: "static", ok: false, why: `the command failed the good example as well as the bad one, so it cannot tell them apart: ${good.note}` };
    }
    if (bad.code === 0) return { id: g.id, kind: "static", ok: false, why: "the command passed the bad example, so it would not catch a real mistake" };
    if (good.code !== 0) return { id: g.id, kind: "static", ok: false, why: `the command failed the good example: ${good.note}` };
    return { id: g.id, kind: "static", ok: true };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function proveStatic(root: string, g: Guardrail, run: Run = runCommand): Promise<ProofOutcome> {
  // A command the guardrail declares comes first. The built-in runners below are shortcuts for tools that need none.
  const declared = g.tool?.command;
  if (declared !== undefined && declared.trim() !== "") return proveDeclared(g, declared, run, root);
  const found = packRule(root, g);
  if (found !== null) {
    const runner = runnerFor(root, found.pack, found.tool);
    if (runner !== null) {
      const v = await verifyRule(found.rule, runner);
      return v.ok ? { id: g.id, kind: "static", ok: true } : { id: g.id, kind: "static", ok: false, why: `${v.reason}: ${v.detail.split("\n")[0] ?? ""}` };
    }
  }
  if (g.tool?.id === "semgrep") return proveSemgrep(root, g, run);
  return {
    id: g.id, kind: "static", ok: false,
    why: `${g.tool?.id ?? "its tool"} has no way to run its examples here. Give the guardrail's tool a "command" (with {file} where the file goes) and an "ext", so the factory can run it on the bad and good examples.`,
  };
}

export async function proveProse(g: Guardrail, read: ProseReader | null): Promise<ProofOutcome> {
  if (read === null) return { id: g.id, kind: "prose", ok: null, why: "no model was available to read the examples" };
  const v = await read(g);
  if (v === null) return { id: g.id, kind: "prose", ok: null, why: "the model could not be reached" };
  return v.shows ? { id: g.id, kind: "prose", ok: true } : { id: g.id, kind: "prose", ok: false, why: v.why };
}

export async function proveGuardrails(opts: {
  readonly root: string;
  readonly list: GuardrailList;
  readonly id?: string;
  readonly run?: Run;
  readonly prose?: ProseReader | null;
}): Promise<readonly ProofOutcome[]> {
  const out: ProofOutcome[] = [];
  for (const g of activeOf(opts.list)) {
    if (opts.id !== undefined && g.id !== opts.id) continue;
    if (g.kind === "static") out.push(await proveStatic(opts.root, g, opts.run));
    else if (g.kind === "formal") out.push(await proveFormal(opts.root, g, opts.run));
    else if (g.kind === "prose") out.push(await proveProse(g, opts.prose ?? null));
    else out.push({ id: g.id, kind: "runtime", ok: true });
  }
  return out;
}

export function formatProofs(outcomes: readonly ProofOutcome[]): string[] {
  const bad = outcomes.filter((o) => o.ok === false);
  const unknown = outcomes.filter((o) => o.ok === null);
  const lines = [`${outcomes.length - bad.length - unknown.length} of ${outcomes.length} guardrail(s) proved`];
  for (const o of bad) lines.push(`  FAILED ${o.id} (${o.kind}): ${o.ok === false ? o.why : ""}`);
  for (const o of unknown) lines.push(`  not proved here ${o.id} (${o.kind}): ${o.ok === null ? o.why : ""}`);
  return lines;
}
