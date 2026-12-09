import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  GUARDRAILS_MD_PATH, checkGuardrails, loadGuardrails, renderBrief, renderGuardrailsMd,
} from "../lib/guardrails.js";
import type { Complete } from "./chief-of-staff.js";
import { formatProofs, proveGuardrails, type ProseReader } from "./guardrails-prove.js";
import { repoFiles, summarize } from "./guardrails-summary.js";

export const BRIEF_PATH = "/tmp/gh-aw/agent/bsf/guardrails.md";

const list = (v: unknown): string[] | undefined =>
  typeof v === "string" && v !== "" ? v.split(",").map((s) => s.trim()).filter((s) => s !== "") : undefined;

/** One model call that says whether a prose rule's two examples really show it. */
export function proseReader(complete: Complete): ProseReader {
  return async (g) => {
    const answer = await complete(
      "You check a written rule against its two examples. Reply with the single word YES if the first example breaks the rule and the second keeps it. Otherwise reply NO, then one plain sentence saying what is wrong.",
      `Rule: ${g.rule}\n\nExample that should break it:\n${g.bad ?? ""}\n\nExample that should keep it:\n${g.good ?? ""}`,
      { maxTokens: 200 },
    );
    if (answer === null || answer.error !== undefined) return null;
    const text = answer.text.trim();
    return /^yes\b/i.test(text) ? { shows: true, why: "" } : { shows: false, why: text.replace(/^no\b[\s:,.-]*/i, "") || "the examples do not show the rule" };
  };
}

export async function guardrailsListCommand(
  sub: "check" | "prove" | "brief" | "summary",
  args: Readonly<Record<string, string | boolean | undefined>>,
  deps: { readonly root: string; readonly complete: Complete | null },
): Promise<number> {
  const { root } = deps;
  const guardrails = loadGuardrails(root);
  if (sub === "check") {
    const problems = checkGuardrails(root, guardrails);
    if (problems.length === 0) {
      process.stdout.write(`${guardrails.guardrails.length} guardrail(s); the list and the tools agree\n`);
      return 0;
    }
    for (const p of problems) process.stdout.write(`${p}\n`);
    return 1;
  }
  if (sub === "summary") {
    process.stdout.write(`${JSON.stringify(summarize(guardrails, repoFiles(root)), null, 2)}\n`);
    return 0;
  }
  if (sub === "prove") {
    const id = typeof args["id"] === "string" ? args["id"] : undefined;
    const outcomes = await proveGuardrails({
      root, list: guardrails, ...(id === undefined ? {} : { id }),
      prose: deps.complete === null ? null : proseReader(deps.complete),
    });
    for (const l of formatProofs(outcomes)) process.stdout.write(`${l}\n`);
    return outcomes.some((o) => o.ok === false) ? 1 : 0;
  }
  // brief: the rendered copy for people and local agents, and, with --role, the briefing an agent reads.
  const md = join(root, GUARDRAILS_MD_PATH);
  mkdirSync(dirname(md), { recursive: true });
  writeFileSync(md, renderGuardrailsMd(guardrails));
  if (typeof args["role"] === "string") {
    const files = list(args["files"]);
    const surfaces = list(args["surfaces"]);
    const out = typeof args["out"] === "string" ? args["out"] : BRIEF_PATH;
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, renderBrief(guardrails, { ...(files === undefined ? {} : { files }), ...(surfaces === undefined ? {} : { surfaces }) }));
    process.stdout.write(`guardrails briefing for ${args["role"]} -> ${out}\n`);
  } else {
    process.stdout.write(`wrote ${existsSync(md) ? GUARDRAILS_MD_PATH : ""}\n`);
  }
  return 0;
}
