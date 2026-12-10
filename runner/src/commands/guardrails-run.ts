import { execFileSync } from "node:child_process";
import { extname, join } from "node:path";
import { activeOf, loadGuardrails, type Guardrail } from "../lib/guardrails.js";
import { matchesAny } from "../lib/ui-paths.js";
import type { Finding, ToolRunResult } from "../lib/tools.js";
import { runCommand, type Run } from "./guardrails-prove.js";

/**
 * Running the checks that active static guardrails bring with them.
 *
 * A static guardrail whose tool is `script` is a check the factory itself must run:
 * no other tool knows of it. (A rule in a named tool such as ruff or eslint is run by
 * that tool, which the repository declares, so it is not run twice here.) It names its
 * command (`tool.command`, with `{file}` and `{root}`) and an extension. The factory already runs that command on the rule's
 * bad and good examples to prove it. This runs the same command on the repository's
 * own files, so a rule is enforced by the same command that was proven. Without
 * this, a rule whose command no other tool runs would pass every change, and its
 * recorded old cases would look like violations that had been fixed.
 *
 * Each file in the rule's scope with the rule's extension is checked once. A file
 * the command fails on is one violation, and what it printed is kept for the reviewer
 * to read. Lines are not counted: a stray warning from the runtime would change the
 * number from one machine to another, and a count that moves with the machine fails
 * changes that did nothing wrong. Setup, the hardener and the gate all measure through
 * this, so a recorded old case and a measured one are the same thing.
 */

/** Files checked at the same time. */
const AT_ONCE = 8;
/** The most lines kept from one file's output, for the reviewer. */
const MAX_LINES = 20;
/** Seconds one file may take. */
const LIMIT_S = 60;

/** The active static guardrails whose check is a script the factory runs. */
export function scriptGuardrails(root: string): readonly Guardrail[] {
  let list;
  try {
    list = loadGuardrails(root);
  } catch {
    // A list that cannot be read is reported by the guardrail list check; there is nothing to run from it.
    return [];
  }
  return activeOf(list).filter((g) => g.kind === "static" && g.tool?.id === "script");
}

function trackedFiles(root: string): readonly string[] | null {
  try {
    return execFileSync("git", ["ls-files", "-z"], { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })
      .toString("utf8")
      .split("\0")
      .filter((f) => f !== "");
  } catch {
    return null;
  }
}

const dotted = (ext: string): string => (ext.startsWith(".") ? ext : `.${ext}`);

/** The files a guardrail's command is run on: tracked, in the rule's scope, with the rule's extension. */
export function filesFor(g: Guardrail, tracked: readonly string[]): readonly string[] {
  const ext = g.tool?.ext === undefined || g.tool.ext === "" ? null : dotted(g.tool.ext).toLowerCase();
  const scope = g.scope ?? [];
  return tracked.filter((f) => (ext === null || extname(f).toLowerCase() === ext) && (scope.length === 0 || matchesAny(f, scope)));
}

async function inBatches<T, R>(items: readonly T[], size: number, each: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(each))));
  return out;
}

/**
 * Runs every declared guardrail command over its files.
 *
 * root: the checkout to judge.
 * run: runs one command in a folder with a time limit; replaced in tests.
 * returns: one result per guardrail, and the guardrails whose command could not be run at all.
 */
export async function runDeclaredGuardrails(
  root: string,
  run: Run = runCommand,
): Promise<{ readonly results: ToolRunResult[]; readonly unavailable: { readonly tool: string; readonly detail: string }[] }> {
  const results: ToolRunResult[] = [];
  const unavailable: { tool: string; detail: string }[] = [];
  const all = scriptGuardrails(root);
  // A script rule with no command is a rule nothing runs. It is said out loud, never skipped, because a skipped rule passes every change.
  for (const g of all) if ((g.tool?.command ?? "").trim() === "") unavailable.push({ tool: g.id, detail: "this rule has no command, so nothing runs it. Give its tool a \"command\" (with {file} where the file goes) and an \"ext\"." });
  const guardrails = all.filter((g) => (g.tool?.command ?? "").trim() !== "");
  if (guardrails.length === 0) return { results, unavailable };
  const tracked = trackedFiles(root);
  if (tracked === null) {
    for (const g of guardrails) unavailable.push({ tool: g.id, detail: "the files of this checkout could not be listed, so the rule's command was not run" });
    return { results, unavailable };
  }
  for (const g of guardrails) {
    const command = g.tool?.command ?? "";
    const findings: Finding[] = [];
    // The rule is present even when nothing is found, so its old cases are compared with zero and not skipped.
    const counts: Record<string, Record<string, number>> = { [g.id]: {} };
    let stuck: string | null = null;
    await inBatches(filesFor(g, tracked), AT_ONCE, async (file) => {
      const r = await run(command.split("{file}").join(`"${join(root, file)}"`).split("{root}").join(`"${root}"`), root, LIMIT_S);
      if (r.timedOut) {
        stuck ??= `the command did not finish on ${file} in ${LIMIT_S} seconds`;
        return;
      }
      if (r.code === 0) return;
      const lines = r.output.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
      counts[g.id]![file] = 1;
      for (const message of lines.length > 0 ? lines.slice(0, MAX_LINES) : [`the command failed with exit code ${r.code ?? "unknown"}`]) {
        findings.push({ rule: g.id, file, message, severity: "error" });
      }
    });
    if (stuck !== null) {
      unavailable.push({ tool: g.id, detail: stuck });
      continue;
    }
    results.push({ tool: g.id, counts, findings: findings.sort((a, b) => a.file.localeCompare(b.file)), unavailable: false, detail: "" });
  }
  return { results, unavailable };
}
