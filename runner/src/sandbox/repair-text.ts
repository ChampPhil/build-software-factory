import type { SandboxRecipe } from "@bsf/shared";
import { describeStage, type BootStage } from "./boot.js";
import type { RecipeComparison } from "./recipe-diff.js";
import { looksTechnical } from "../work/reasons.js";

/** Every message here is read by a person: plain words, one idea per sentence, what happened, why it matters, what to do next. */

export interface FailureFacts {
  readonly stage: BootStage;
  readonly subject?: string | undefined;
  /** What the machine really said, with secrets already removed. */
  readonly detail: string;
}

const fence = (text: string): string => `\`\`\`\n${text.trim().replace(/```/g, "'''")}\n\`\`\``;

export function failureSentence(f: FailureFacts): string {
  return `The sandbox stopped ${describeStage(f.stage)}${f.subject ? ` (${f.subject})` : ""}.`;
}

/** The one plaintext input the agent gets: the failed step, the real output, and the recipe as it is. */
export function buildRepairInput(failure: FailureFacts, recipe: SandboxRecipe): string {
  return [
    "# The sandbox does not start",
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

/** The failed step in the words a person would use. */
const WHAT_FAILED: Readonly<Record<BootStage, string>> = {
  setup: "a setup step failed",
  service_download: "downloading a helper service failed",
  service_ready: "a helper service never answered",
  app_start: "the app did not start",
  app_ready: "the app never answered",
  seed: "filling it with starting data failed",
};

export function whatFailed(f: FailureFacts): string {
  // A setup step is named by its command, which is not for a sentence. A service or app is named by the recipe's own name.
  const named = f.subject && f.stage !== "setup" && f.stage !== "seed" && !looksTechnical(f.subject) ? ` (${f.subject.replace(/\s+/g, " ").slice(0, 60)})` : "";
  return `${WHAT_FAILED[f.stage]}${named}`;
}

/** What the person sees from the moment the sandbox fails until the fix is in or given up on. */
export function repairingSentence(f: FailureFacts, attempt: number, of: number): string {
  return `Your app's sandbox didn't start: ${whatFailed(f)}. The factory is fixing the sandbox now, try ${attempt} of ${of}.`;
}

export const fixedSentence = (pr: number): string => `I fixed the sandbox and merged the change (PR #${pr}). Now restarting your request.`;

export const repairPrTitle = (f: FailureFacts): string => `Fix the sandbox: ${whatFailed(f)}`;

/** The first sentence of the agent's report: the short summary of a change. */
export function shortSummary(report: string): string {
  const flat = report.replace(/\s+/g, " ").trim();
  const first = /^.*?[.!?](?=\s|$)/.exec(flat)?.[0] ?? flat;
  return first.length > 160 ? `${first.slice(0, 157)}...` : first;
}

export function namedFiles(files: readonly string[]): string {
  const shown = files.slice(0, 3).join(", ");
  return files.length > 3 ? `${shown} and ${files.length - 3} more` : shown;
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
    "Before the factory changes anything, it starts a **sandbox** (a private test computer) from a short recipe in `.factory/sandbox/`.",
    "",
    "## What broke",
    failureSentence(input.failure),
    "",
    fence(input.failure.detail),
    "",
    "## What this change does",
    input.report.trim() || "It changes what is needed so the sandbox starts.",
    "",
    "Files changed:",
    list(input.files.map((f) => `\`${f}\``)),
    "",
    "## How it was checked",
    `The sandbox started with this change${input.attempts > 1 ? ` on try ${input.attempts}` : ""}. Every service, app, check and readiness test is still there, no wait is shorter, and no new host, secret or value is reachable. This pull request was opened only after that check passed.`,
    "",
    "## What happens next",
    "This merges by itself, and the work that waited on it carries on.",
  ].join("\n");
}

export const CHAT_BUSY = "The sandbox is already being fixed by another run. Reply here to try again once that is done.";

export function chatGaveUp(input: { readonly failure: FailureFacts; readonly tried: readonly string[]; readonly ownerNote?: string | undefined }): string {
  const tried = input.tried.length === 0
    ? "I did not get as far as changing anything."
    : `I tried ${input.tried.length} fix${input.tried.length === 1 ? "" : "es"}: ${input.tried.map((t) => t.replace(/\s+/g, " ").slice(0, 200)).join("; ")}.`;
  const todo = input.ownerNote
    ? `One thing to do: ${input.ownerNote.trim().replace(/\.+$/, "")}.`
    : "One thing to do: open the sandbox recipe (the file sandbox.json in the .factory/sandbox folder), fix the step named above by hand, then reply here to try again.";
  // What the sandbox really said stays out of this sentence: it can hold commands. It is in the sandbox repair's own details.
  return [`I could not get the sandbox to start: ${whatFailed(input.failure)}.`, tried, todo].filter(Boolean).join(" ");
}
