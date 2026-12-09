import { execFileSync } from "node:child_process";
import { activeOf, type GuardrailList } from "../lib/guardrails.js";
import { matchesAny } from "../lib/ui-paths.js";
import { expectedRuntimeChecks } from "./walkthrough.js";

/**
 * `bsf guardrails summary`: how much work it is to make a codebase comply with
 * the guardrail list, counted from the list and the files, so the estimate that
 * setup shows is made of real numbers.
 *
 * - Static and formal: how many, and the declared time limit of each formal
 *   check. Only Actions minutes are spent on them.
 * - Prose: how many rules, how many files they cover together, and how many
 *   file-and-rule reads that is.
 * - Runtime: how many checks, on how many parts, so how many answers the boot
 *   walkthrough must give.
 */
export interface GuardrailSummary {
  readonly guardrails: { readonly static: number; readonly formal: number; readonly runtime: number; readonly prose: number };
  readonly formal: readonly { readonly id: string; readonly time_limit_s: number }[];
  readonly formal_ceiling_minutes: number;
  readonly prose: { readonly rules: number; readonly files: number; readonly reads: number };
  readonly runtime: { readonly checks: number; readonly parts: readonly string[]; readonly answers: number };
}

/**
 * Count the work of complying with a list.
 *
 * list: the guardrail list.
 * files: every file in the repository, as repository-relative paths with forward slashes.
 */
export function summarize(list: GuardrailList, files: readonly string[]): GuardrailSummary {
  const active = activeOf(list);
  const ofKind = (k: GuardrailList["guardrails"][number]["kind"]) => active.filter((g) => g.kind === k);
  const formal = ofKind("formal").map((g) => ({ id: g.id, time_limit_s: g.time_limit_s ?? 0 }));
  const readFiles = new Set<string>();
  let reads = 0;
  for (const g of ofKind("prose")) {
    const covered = files.filter((f) => matchesAny(f, g.scope ?? []));
    reads += covered.length;
    for (const f of covered) readFiles.add(f);
  }
  const answers = expectedRuntimeChecks(list);
  return {
    guardrails: { static: ofKind("static").length, formal: formal.length, runtime: ofKind("runtime").length, prose: ofKind("prose").length },
    formal,
    formal_ceiling_minutes: Math.ceil(formal.reduce((n, f) => n + f.time_limit_s, 0) / 60),
    prose: { rules: ofKind("prose").length, files: readFiles.size, reads },
    runtime: { checks: ofKind("runtime").length, parts: [...new Set(answers.map((a) => a.part))], answers: answers.length },
  };
}

/** Every file git knows in a checkout, with forward slashes. */
export function repoFiles(root: string): string[] {
  const out = execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split(/\r?\n/).filter((l) => l !== "").map((l) => l.replace(/\\/g, "/"));
}
