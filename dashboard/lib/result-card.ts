import type { GateSummary, PipelineResultCard, ProofMedia, WorkItemStatus } from "@bsf/shared";
import { guardrailsRan } from "./run-words";

/**
 * The words and the grouping behind the "finished work" card in chat. Kept apart from the page so each choice has a test.
 */

export interface ChecksLine {
  readonly tone: "pass" | "fail" | "none";
  readonly line: string;
  /** Every check that ran, for the one who opens the list. */
  readonly each: readonly { readonly label: string; readonly result: string; readonly tone: "pass" | "fail" | "skip" }[];
}

/** One sentence for all the checks, in place of a row of pills. */
export function checksLine(gates: GateSummary): ChecksLine {
  const each = [
    { label: "Check", result: gates.verifier === "pass" ? "Passed" : gates.verifier === "skip" ? "Did not run" : gates.verifier === "blocked" ? "Needs you" : "Did not pass", tone: gates.verifier === "pass" ? "pass" as const : gates.verifier === "skip" ? "skip" as const : "fail" as const },
    ...guardrailsRan(gates),
  ].filter((c) => c.tone !== "skip");
  if (each.length === 0) return { tone: "none", line: "Checks did not run yet.", each: [] };
  const failed = each.filter((c) => c.tone === "fail").length;
  if (failed === 0) return { tone: "pass", line: each.length === 1 ? "The check passed." : `All ${each.length} checks passed.`, each };
  return { tone: "fail", line: `${failed} of ${each.length} ${each.length === 1 ? "check" : "checks"} did not pass.`, each };
}

/** The opening line: what happened and what the person can do with it. */
export function resultHeadline(result: Pick<PipelineResultCard, "outcome" | "pr">, status: WorkItemStatus | undefined, paused: boolean): string {
  if (paused) return "Paused. It carries on by itself when the usage limit resets.";
  if (status === "merged") return result.pr ? `Done and merged. PR #${result.pr} is in.` : "Done and merged.";
  if (status === "dropped") return "Dropped. The work stopped.";
  switch (result.outcome) {
    case "passed": return result.pr ? `Done. PR #${result.pr} is ready to review.` : "Done. Nothing needed changing.";
    case "failed": return "It did not finish.";
    case "blocked": return "It is stuck and needs you.";
    case "escalated": return "It needs you. The factory could not finish it alone.";
  }
}

const IMAGE_KINDS: ReadonlySet<string> = new Set(["image", "svg"]);

export interface ProofGroups {
  /** What is worth seeing first: screenshots and recordings. */
  readonly seen: readonly ProofMedia[];
  /** Logs, transcripts and other files, behind one row. */
  readonly files: readonly ProofMedia[];
}

export function groupProof(media: readonly ProofMedia[] | undefined): ProofGroups {
  const seen: ProofMedia[] = [];
  const files: ProofMedia[] = [];
  for (const m of media ?? []) (IMAGE_KINDS.has(m.kind) || m.kind === "video" ? seen : files).push(m);
  return { seen, files };
}

/** "0 B" is never shown: an unknown size is left out. */
export function fileSize(n: number | undefined): string | null {
  if (n === undefined || n <= 0) return null;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The part of a summary to show first: whole lines, up to a few lines or characters, never cut inside a word.
 * `more` says there is a rest to open.
 */
export function clampSummary(text: string, maxLines = 4, maxChars = 380): { readonly short: string; readonly more: boolean } {
  const clean = text.replace(/\r\n/g, "\n").replace(/\.{2,}/g, ".").trim();
  const lines = clean.split("\n");
  let out = "";
  let used = 0;
  for (const line of lines) {
    if (used >= maxLines || out.length + line.length > maxChars) break;
    out += (out === "" ? "" : "\n") + line;
    if (line.trim() !== "") used += 1;
  }
  if (out === "") out = clean.slice(0, maxChars).replace(/\s+\S*$/, "");
  return { short: out, more: out.length < clean.length };
}
