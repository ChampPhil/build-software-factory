import { readFileSync } from "node:fs";
import { join } from "node:path";
import { activeOf, type Guardrail, type GuardrailList } from "../lib/guardrails.js";
import { proseRulesFor, worthReading, type ProseWork } from "../lib/garden-audit.js";
import { auditProse, type ProseFinding, type ProseAuditResult } from "../lib/garden-prose.js";
import type { Complete } from "./chief-of-staff.js";

/**
 * `bsf gates prose`: the written rules, read against this change.
 *
 * A prose guardrail has no mechanical checker: it is a rule in plain words,
 * and only a reader can say whether the code keeps it. This reads every file
 * the change touches against the rules whose `scope` covers it, the same way
 * the nightly garden run reads the whole repository (`garden-prose.ts`): a
 * small model flags a place that may break a rule, and a stronger one looks
 * at each flag alone before it counts.
 *
 * The nightly run stays: it is the broad sweep that catches a rule added
 * after a file last held, or a file nobody has touched in a while. This is
 * the narrow one, run on every change, so a pull request cannot merge a
 * prose violation and wait for a night to find it.
 */

export interface ProseSelection {
  readonly path: string;
  readonly rules: readonly Guardrail[];
}

/** The changed files this change must be read against, each with the active prose rules that cover it. */
export function selectProse(list: GuardrailList, changedFiles: readonly string[]): readonly ProseSelection[] {
  const out: ProseSelection[] = [];
  for (const path of changedFiles) {
    if (!worthReading(path)) continue;
    const rules = proseRulesFor(list, path);
    if (rules.length > 0) out.push({ path, rules });
  }
  return out;
}

/** Whether the written rules have anything to say about this change. */
export function anyProseApplies(list: GuardrailList, changedFiles: readonly string[]): boolean {
  return selectProse(list, changedFiles).length > 0;
}

/** The models and the money a gate's prose reading spends. */
export interface ProseAI {
  readonly flag: Complete;
  readonly confirm: Complete;
  readonly flagModel: string;
  readonly confirmModel: string;
  /** The most this one gate run may spend, in dollars. */
  readonly allowanceUsd: number;
  /** Test seam: the text of a file. */
  readonly read?: (path: string) => string | null;
}

/**
 * The most one gate run may spend reading a change against the written
 * rules. Purely internal: a change this size would already fail the review-
 * size rule long before it could cost this much, so it only guards against a
 * model stuck in a loop.
 */
export const GATE_PROSE_ALLOWANCE_USD = 5;

export interface ProseGateResult {
  readonly conclusion: "success" | "failure" | "neutral";
  readonly findings: readonly ProseFinding[];
  /** Files the rules cover that this gate did not get to read: money ran out, or the model could not be reached. */
  readonly unread: number;
  readonly stopped: string | null;
  readonly summary: string;
}

const readOrNull = (root: string) => (path: string): string | null => {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return null;
  }
};

/** Every active prose guardrail, for the "nothing applies" message. */
const proseCount = (list: GuardrailList): number => activeOf(list).filter((g) => g.kind === "prose").length;

export async function runProseGate(input: {
  readonly root: string;
  readonly list: GuardrailList;
  readonly changedFiles: readonly string[];
  readonly ai: ProseAI;
}): Promise<ProseGateResult> {
  const picked = selectProse(input.list, input.changedFiles);
  if (picked.length === 0) {
    return { conclusion: "neutral", findings: [], unread: 0, stopped: null, summary: summarizeProse(null, proseCount(input.list)) };
  }
  const work: ProseWork[] = picked.map((p) => ({ path: p.path, hash: "", rules: p.rules, version: "", why: "changed" }));
  const result = await auditProse({
    work,
    read: input.ai.read ?? readOrNull(input.root),
    flag: input.ai.flag,
    confirm: input.ai.confirm,
    flagModel: input.ai.flagModel,
    confirmModel: input.ai.confirmModel,
    allowanceUsd: input.ai.allowanceUsd,
  });
  const conclusion: ProseGateResult["conclusion"] = result.findings.length > 0 || result.unread.length > 0 ? "failure" : "success";
  return {
    conclusion,
    findings: result.findings,
    unread: result.unread.length,
    stopped: result.stopped,
    summary: summarizeProse(result, proseCount(input.list)),
  };
}

export function summarizeProse(result: ProseAuditResult | null, proseCount: number): string {
  const lines: string[] = [];
  if (result === null) {
    lines.push(
      proseCount === 0
        ? "Not applicable: this repository has no written rules yet, so nothing was read."
        : `Not applicable: none of the ${proseCount} written rule(s) covers the files this change touches, so nothing was read.`,
    );
    return lines.join("\n");
  }
  if (result.findings.length > 0) {
    lines.push(
      "## A written rule was broken",
      "",
      "These are rules written in plain words that the code must live by, not something a tool checks on its own. A model read the changed code against them.",
      "",
    );
    for (const f of result.findings) lines.push(`- \`${f.path}:${f.line}\` — **${f.rule}**: ${f.why}`);
    lines.push("");
  }
  if (result.unread.length > 0) {
    lines.push(
      `## ${result.unread.length} file(s) could not be read against the written rules`,
      "",
      `Why: ${result.stopped ?? "they did not fit in this run"}. A pass cannot be reported for a rule that was not actually checked, so this gate fails until it can read everything the rules cover.`,
      "",
    );
  }
  if (result.findings.length === 0 && result.unread.length === 0) {
    lines.push(`Read against every written rule that covers it; ${result.clean.length} file(s) kept every rule.`);
  }
  return lines.join("\n").trimEnd();
}
