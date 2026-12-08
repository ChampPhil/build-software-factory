import { createHash } from "node:crypto";
import type { GitHub } from "../lib/github.js";
import { appendTurn } from "./brainstorm.js";
import type { Conflict } from "./spec-gate.js";
import { ifBroken } from "../lib/factory-fault.js";

/**
 * What happens when the plan finds that the repository's own rules ask for
 * something the factory cannot do here.
 *
 * The build does not start. The work item waits for the person who asked (the
 * same hold a failed step uses when only a person can clear it), and the
 * factory asks them on the issue, in plain words, what to do. When they
 * answer, the work item goes straight back to its run with the answer on it,
 * and the next plan reads that answer.
 */

/** The hold on the work item: why it waits and the one thing that ends the wait. */
export function conflictHold(conflicts: readonly Conflict[], ref: string | null, now: string) {
  const files = conflicts.map((c) => c.file);
  return {
    kind: "person" as const,
    who: "you" as const,
    reason: `the repository's own rules ask for ${files.length === 1 ? "a file" : "files"} the factory cannot write: ${files.join(", ")}`,
    action: "Answer the question on the issue",
    since: now,
    ref,
  };
}

const quote = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The question the person reads. Starts from the ground: what happened, why it matters, what to do. */
export function conflictQuestion(conflicts: readonly Conflict[]): string {
  const many = conflicts.length > 1;
  const blocks = conflicts.map((c, i) =>
    [
      `${many ? `${i + 1}. ` : ""}\`${quote(c.file)}\``,
      `   - This repository asks for it. Its own rule says so in: ${quote(c.rule)}`,
      `   - Why I cannot write it: ${quote(c.limit)}`,
      `   - If you tell me to go on, I will do this instead: ${quote(c.instead)}`,
    ].join("\n"),
  );
  return [
    "**I stopped before building anything, because I need a decision from you.**",
    "",
    `This repository's own rules ask for ${many ? "things" : "something"} that I am not able to do here. If I built anyway, part of what you agreed to would be left out, and you would only find out afterwards.`,
    "",
    ...blocks,
    "",
    "Reply in a comment with what you want. For example: \"go on with that instead\", or \"leave it out\", or tell me another way to meet the rule. I carry on as soon as you answer, and I will use your answer.",
  ].join("\n");
}

/** One marker per question: a later, different question on the same item is still asked. */
const marker = (workItem: string, question: string): string => `<!-- bsf:spec-conflicts:${workItem}:${createHash("sha256").update(question).digest("hex").slice(0, 12)} -->`;

/**
 * Ask the person, on the issue the request came from. Saying it twice is
 * impossible: the marker is how a second call finds the first. Returns whether
 * anything was posted. A request with no issue to ask on is held and shown on
 * the dashboard, which reads the hold.
 */
export async function askAboutConflicts(
  gh: GitHub,
  workItem: string,
  issue: number | null,
  conflicts: readonly Conflict[],
  now: string,
): Promise<boolean> {
  const question = conflictQuestion(conflicts);
  // The question joins the conversation, so the plan that follows the answer reads both.
  await appendTurn(gh, workItem, { at: now, who: "factory", text: question }, undefined, [question]).catch(() => undefined);
  if (issue === null) return false;
  const existing = await gh.get<readonly { readonly body?: string }[]>(`repos/${gh.repo}/issues/${issue}/comments?per_page=100`).catch(ifBroken("the comments on the issue", [], "The question may be asked twice."));
  if (existing.some((c) => (c.body ?? "").includes(marker(workItem, question)))) return false;
  await gh.send("POST", `repos/${gh.repo}/issues/${issue}/comments`, { body: `${question}\n\n${marker(workItem, question)}` });
  return true;
}
