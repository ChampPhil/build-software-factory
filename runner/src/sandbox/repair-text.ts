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

export function renderRepairPrBody(input: {
  readonly failure: FailureFacts;
  readonly report: string;
  readonly comparison: RecipeComparison;
  readonly attempts: number;
  readonly willMergeItself: boolean;
}): string {
  const c = input.comparison;
  const out = [
    "## What this is",
    "Before the factory changes anything, it starts a **test machine** from a short recipe in `.factory/sandbox/`.",
    "",
    "## What broke",
    failureSentence(input.failure),
    "",
    fence(input.failure.detail),
    "",
    "## What this change does",
    input.report.trim() || "It changes the recipe so the test machine starts.",
    "",
    "## Does the test machine start now?",
    `Yes. It started with the new recipe${input.attempts > 1 ? ` on try ${input.attempts}` : ""}.`,
    "",
    "## Does it give anything up or reach further?",
  ];
  if (!c.needsPerson) {
    out.push("No. Every service, app and check is still there. No test or wait was made easier. No new place, secret or value is reachable.");
  } else {
    if (c.removed.length > 0) out.push("**Taken out:**", list(c.removed), "");
    if (c.weakened.length > 0) out.push("**Made easier to pass (please confirm each is right):**", list(c.weakened), "");
    if (c.widened.length > 0) out.push("**Reaches further:**", list(c.widened), "");
  }
  out.push("", "## What happens next", input.willMergeItself
    ? "Nothing for you to do. This merges by itself, and the work that waited on it carries on."
    : "A person needs to look at this before it merges. Read the lists above, then merge it.");
  return out.join("\n");
}

export const CHAT_FIXING = "The test machine would not start, so I am fixing it first. Then I will carry on with this.";
export const CHAT_FIXED = "The test machine needed a fix first. Fixed it, now continuing.";
export const CHAT_BUSY = "The test machine is already being fixed by another run. Reply here to try again once that is done.";

export function chatAwaitingPerson(pr: number, reasons: readonly string[]): string {
  return [
    `The test machine needed a fix. The fix is ready as PR #${pr}, but it needs a person's OK before it can merge.`,
    reasons.length > 0 ? `Why: ${reasons.join("; ")}.` : "",
    `One thing to do: look at PR #${pr} and merge it, then reply here to carry on.`,
  ].filter(Boolean).join(" ");
}

export function chatGaveUp(input: { readonly failure: FailureFacts; readonly tried: readonly string[]; readonly ownerNote?: string | undefined }): string {
  const tried = input.tried.length === 0
    ? "I did not get as far as changing anything."
    : `I tried ${input.tried.length} fix${input.tried.length === 1 ? "" : "es"}: ${input.tried.map((t) => t.replace(/\s+/g, " ").slice(0, 200)).join("; ")}.`;
  const todo = input.ownerNote
    ? `One thing to do: ${input.ownerNote.trim().replace(/\.+$/, "")}.`
    : "One thing to do: open `.factory/sandbox/sandbox.json`, fix the step named above by hand, then reply here to try again.";
  return [`I could not get the test machine to start. ${failureSentence(input.failure)}`, tried, todo].join(" ");
}
