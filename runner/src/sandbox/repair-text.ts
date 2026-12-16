import type { SandboxRecipe } from "@bsf/shared";
import { describeStage, type BootStage } from "./boot.js";
import type { RecipeComparison } from "./recipe-diff.js";

/** Every message here is read by a person: plain words, one idea per sentence, what happened, why it matters, what to do next. */

export interface FailureFacts {
  readonly stage: BootStage;
  readonly subject?: string | undefined;
  /** What the machine really said, with secrets already removed. */
  readonly detail: string;
}

const fence = (text: string): string => `\`\`\`\n${text.trim().replace(/```/g, "'''")}\n\`\`\``;

export function failureSentence(f: FailureFacts): string {
  return `The test machine stopped ${describeStage(f.stage)}${f.subject ? ` (${f.subject})` : ""}.`;
}

/** The one plaintext input the agent gets: the failed step, the real output, and the recipe as it is. */
export function buildRepairInput(failure: FailureFacts, recipe: SandboxRecipe): string {
  return [
    "# The test machine does not start",
    "",
    failureSentence(failure),
    "",
    "## What the machine said",
    fence(failure.detail),
    "",
    "## The recipe (`.factory/sandbox/sandbox.json`)",
    fence(JSON.stringify(recipe, null, 2)),
  ].join("\n");
}

export function buildRetryInput(attempt: number, why: string): string {
  return `# Attempt ${attempt - 1} did not work\n\n${why.trim()}\n\nFix that and try again.`;
}

const list = (items: readonly string[]): string => items.map((i) => `- ${i}`).join("\n");

/** Why a try was refused, in words the agent can act on. Empty when nothing was given up or widened. */
export function refusalReason(c: RecipeComparison): string {
  if (!c.needsPerson) return "";
  const parts: string[] = [];
  if (c.removed.length > 0) parts.push(`These were taken out, and must stay:\n${list(c.removed)}`);
  if (c.weakened.length > 0) parts.push(`These were made easier to pass, and must not be:\n${list(c.weakened)}`);
  if (c.widened.length > 0) parts.push(`These reach further, and must not:\n${list(c.widened)}`);
  return `The change was refused.\n\n${parts.join("\n\n")}\n\nFix the cause without giving anything up. You may make a wait longer.`;
}

export function renderRepairPrBody(input: {
  readonly failure: FailureFacts;
  readonly report: string;
  readonly files: readonly string[];
  readonly attempts: number;
}): string {
  return [
    "## What this is",
    "Before the factory changes anything, it starts a **test machine** from a short recipe in `.factory/sandbox/`.",
    "",
    "## What broke",
    failureSentence(input.failure),
    "",
    fence(input.failure.detail),
    "",
    "## What this change does",
    input.report.trim() || "It changes what is needed so the test machine starts.",
    "",
    "Files changed:",
    list(input.files.map((f) => `\`${f}\``)),
    "",
    "## How it was checked",
    `The test machine started with this change${input.attempts > 1 ? ` on try ${input.attempts}` : ""}. Every service, app, check and readiness test is still there, no wait is shorter, and no new host, secret or value is reachable.`,
    "",
    "## What happens next",
    "This merges by itself, and the work that waited on it carries on.",
  ].join("\n");
}

export const CHAT_FIXING = "The test machine would not start, so I am fixing it first. Then I will carry on with this.";
export const CHAT_FIXED = "The test machine needed a fix first. Fixed it, now continuing.";
export const CHAT_BUSY = "The test machine is already being fixed by another run. Reply here to try again once that is done.";

export function chatGaveUp(input: { readonly failure: FailureFacts; readonly tried: readonly string[]; readonly ownerNote?: string | undefined }): string {
  const tried = input.tried.length === 0
    ? "I did not get as far as changing anything."
    : `I tried ${input.tried.length} fix${input.tried.length === 1 ? "" : "es"}: ${input.tried.map((t) => t.replace(/\s+/g, " ").slice(0, 200)).join("; ")}.`;
  const todo = input.ownerNote
    ? `One thing to do: ${input.ownerNote.trim().replace(/\.+$/, "")}.`
    : "One thing to do: open `.factory/sandbox/sandbox.json`, fix the step named above by hand, then reply here to try again.";
  return [`I could not get the test machine to start. ${failureSentence(input.failure)}`, tried, todo].join(" ");
}
