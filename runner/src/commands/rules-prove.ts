import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  ClippyRunner,
  EslintRunner,
  GoVetRunner,
  JavacLintRunner,
  RuffRunner,
  SemgrepRunner,
  verifyPack,
  type RulePack,
  type RulePackTool,
  type RuleVerdict,
  type ToolRunner,
} from "./rulepack.js";

/**
 * `bsf rules prove [--tool T] [--dir .factory/rules]`: show that each rule the
 * factory installed does what it says, on this machine's tools.
 *
 * Every rule in a pack carries a bad example it must reject and a good one it
 * must accept. Nothing ran those examples after setup wrote the pack, so a rule
 * whose config was wrong (a misspelt lint name, a semgrep pattern that matches
 * nothing) sat in the gate catching nothing. This runs every rule against both
 * examples with the rule's own tool and records the result in
 * `.factory/guardrails/proofs.json`, which `bsf audit` reads.
 */

export const PROOFS_PATH = ".factory/guardrails/proofs.json";

export interface RuleProof {
  readonly language: string;
  readonly tool: string;
  readonly ok: boolean;
  readonly reason?: string;
  readonly detail?: string;
}

export interface ProofsFile {
  readonly schema: "rule-proofs/1";
  readonly proved_at: string;
  readonly rules: Readonly<Record<string, RuleProof>>;
  /** Tools a rule names that have no runner here, so their rules were not proved. */
  readonly unproved_tools: readonly string[];
}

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

/** Every installed pack, by file name. */
export function readPacks(dir: string): readonly { readonly file: string; readonly pack: RulePack }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort()
    .map((file) => ({ file, pack: parseYaml(readFileSync(join(dir, file), "utf8")) as RulePack }));
}

export async function proveRules(opts: {
  readonly root: string;
  readonly dir?: string;
  readonly tool?: string;
  readonly now?: string;
  readonly runner?: (pack: RulePack, tool: RulePackTool) => ToolRunner | null;
}): Promise<ProofsFile> {
  const packs = readPacks(opts.dir ?? join(opts.root, ".factory", "rules"));
  const rules: Record<string, RuleProof> = {};
  const unproved = new Set<string>();
  for (const { pack } of packs) {
    const selected: RulePack = opts.tool === undefined ? pack : { ...pack, rules: pack.rules.filter((r) => r.tool === opts.tool) };
    if (selected.rules.length === 0) continue;
    const pick = opts.runner ?? ((p: RulePack, t: RulePackTool) => runnerFor(opts.root, p, t));
    const verdicts: readonly RuleVerdict[] = await verifyPack(selected, (t) => {
      const r = pick(pack, t);
      if (r === null) unproved.add(t.id);
      return r;
    });
    const toolOf = new Map(selected.rules.map((r) => [r.id, r.tool]));
    for (const v of verdicts) {
      rules[`${pack.language}/${v.rule}`] = {
        language: pack.language,
        tool: toolOf.get(v.rule) ?? "",
        ok: v.ok,
        ...(v.ok ? {} : { reason: v.reason, detail: v.detail.slice(0, 500) }),
      };
    }
  }
  return { schema: "rule-proofs/1", proved_at: opts.now ?? new Date().toISOString(), rules, unproved_tools: [...unproved].sort() };
}

/** Merges a run (perhaps for one tool) into what was proved before, and writes it. */
export function writeProofs(root: string, fresh: ProofsFile): ProofsFile {
  const path = join(root, PROOFS_PATH);
  let before: ProofsFile | null = null;
  try {
    before = JSON.parse(readFileSync(path, "utf8")) as ProofsFile;
  } catch {
    // first proof
  }
  const merged: ProofsFile = {
    ...fresh,
    rules: { ...(before?.rules ?? {}), ...fresh.rules },
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`);
  return merged;
}

export function formatProofs(p: ProofsFile): string[] {
  const entries = Object.entries(p.rules);
  const failed = entries.filter(([, r]) => !r.ok);
  const lines = [`${entries.length - failed.length} of ${entries.length} rule(s) proved on their own examples`];
  for (const [id, r] of failed) lines.push(`  FAILED ${id} (${r.tool}): ${r.reason ?? ""} — ${(r.detail ?? "").split("\n")[0]}`);
  if (p.unproved_tools.length > 0) lines.push(`not proved here (no runner for ${p.unproved_tools.join(", ")}); their rules still run in the gate`);
  return lines;
}
