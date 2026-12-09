import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  GUARDRAILS_MD_PATH, checkGuardrails, loadGuardrails, renderBrief, renderGuardrailsMd,
} from "../lib/guardrails.js";
import { touchedPartNames } from "../lib/guardrails.js";
import { diskRepo, loadContext, snapshotReader } from "../lib/picture.js";
import { changedSince } from "./breakdown.js";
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

/** The files a work item's plan says it will change, from the file `bsf fetch-work-item` wrote. Empty when it says none or cannot be read. */
function planFiles(file: string): string[] {
  try {
    const spec = (JSON.parse(readFileSync(file, "utf8")) as { spec?: { files?: unknown } | null }).spec;
    return Array.isArray(spec?.files) ? spec.files.filter((f): f is string => typeof f === "string") : [];
  } catch {
    return [];
  }
}

/**
 * What an agent's briefing is about: the files its work touches and the parts
 * of the product those files belong to.
 *
 * Named files and parts win. Otherwise the files are the ones the work item's
 * plan names plus the ones already changed on this branch, and the parts come
 * from the picture's copy the agent is given. When the parts cannot be told
 * (no files known, or no picture), the briefing holds every guardrail:
 * being told too much is safe, being told too little is not.
 */
export async function briefingSelection(
  args: Readonly<Record<string, string | boolean | undefined>>,
  deps: { readonly root: string; readonly changed?: () => string[] | null; readonly snapshotDir?: string },
): Promise<{ readonly files?: readonly string[]; readonly surfaces?: readonly string[] }> {
  const named = { files: list(args["files"]), surfaces: list(args["surfaces"]) };
  if (named.files !== undefined || named.surfaces !== undefined) {
    return { ...(named.files === undefined ? {} : { files: named.files }), ...(named.surfaces === undefined ? {} : { surfaces: named.surfaces }) };
  }
  const planned = typeof args["work-item"] === "string" ? planFiles(args["work-item"]) : [];
  const files = [...new Set([...planned, ...((deps.changed ?? (() => changedSince(null)))() ?? [])])];
  const data = snapshotReader(deps.snapshotDir);
  if (files.length === 0 || data === null) return {};
  const ctx = await loadContext({ data, repo: diskRepo(deps.root) }, new Date().toISOString()).catch(() => null);
  if (ctx === null) return {};
  return { files, surfaces: touchedPartNames(loadGuardrails(deps.root), ctx.lookAt, files) };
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
  // brief with --role: the briefing an agent reads, and nothing else. It must leave the checkout
  // untouched, because it runs before the agent switches to a pull request's branch.
  if (typeof args["role"] === "string") {
    const { files, surfaces } = await briefingSelection(args, { root });
    const out = typeof args["out"] === "string" ? args["out"] : BRIEF_PATH;
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, renderBrief(guardrails, { ...(files === undefined ? {} : { files }), ...(surfaces === undefined ? {} : { surfaces }) }));
    process.stdout.write(`guardrails briefing for ${args["role"]} -> ${out}\n`);
    return 0;
  }
  // brief on its own: the copy for people and local agents, regenerated from the list.
  const md = join(root, GUARDRAILS_MD_PATH);
  mkdirSync(dirname(md), { recursive: true });
  writeFileSync(md, renderGuardrailsMd(guardrails));
  process.stdout.write(`wrote ${GUARDRAILS_MD_PATH}\n`);
  return 0;
}
