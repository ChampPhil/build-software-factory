/**
 * Purpose:
 *   Shapes a person's dashboard request into the GitHub issue that starts the factory, enforces
 *   the one-line title cap (`TITLE_LIMIT`), tracks optimistic client-side requests before intake
 *   writes `ledger.json`, and formats the requester's opening turn in the conversation thread.
 *
 * Key terms:
 *   - Request kind (`RequestKind`): One of the four cards in the New Request form (`"feature"`, `"bug"`, `"harden"`, `"tidy"`).
 *   - Title limit (`TITLE_LIMIT`): The 80-character cap on the one-line request summary so lists, tables, and headings stay scannable while full paragraphs live in the details box and opening conversation turn.
 *   - Pending request (`PendingRequest`): A request just submitted in this browser session whose GitHub issue exists, kept visible as `"Starting"` until `factory-intake` writes the work item to `refs/factory/data`.
 *   - Opening turn (`composeOpeningText`): The structured first message (`Title`, `Kind`, `Full request`, and optional `How you'll know`) shown at the top of the Conversation tab so the requester always sees everything they typed.
 *
 * Exports:
 *   - `TITLE_LIMIT`: Maximum character length (`80`) for the one-line title field.
 *   - `RequestKind`, `REQUEST_KINDS`, `RequestInput`, `BuiltRequest`, `buildRequest`: Compose form types and GitHub issue builder.
 *   - `FirstRequest`, `readFirstRequest`: Setup's suggested first request reader.
 *   - `PendingRequest`, `pipelineForKind`, `kindLabel`, `inferKindFromTitle`: Client-side pending request model and kind helpers.
 *   - `parseRequestSubmission`, `composeOpeningText`: Extracts and formats the requester's full submission for Turn 1 of the conversation without raw Markdown syntax.
 */

import type { Pipeline } from "./types";

/** Maximum length of the one-line request summary in the dashboard compose form. */
export const TITLE_LIMIT = 80;

export type RequestKind = "feature" | "bug" | "harden" | "tidy";

export const REQUEST_KINDS: readonly { readonly kind: RequestKind; readonly label: string; readonly hint: string }[] = [
  { kind: "feature", label: "Feature", hint: "Add or change something" },
  { kind: "bug", label: "Bug", hint: "Something is broken" },
  { kind: "harden", label: "Harden", hint: "A mistake that keeps happening" },
  { kind: "tidy", label: "Tidy", hint: "Clean up without changing behaviour" },
];

const PREFIX: Record<RequestKind, string> = {
  feature: "[Feature]",
  bug: "[Bug]",
  harden: "[Harden]",
  tidy: "[Tidy]",
};

const LABEL: Partial<Record<RequestKind, string>> = {
  harden: "factory:harden",
  tidy: "factory:tidy",
};

const WHAT: Record<RequestKind, string> = {
  feature: "What do you want?",
  bug: "What goes wrong?",
  harden: "What went wrong, and where?",
  tidy: "What should be tidied?",
};

export interface RequestInput {
  readonly kind: RequestKind;
  readonly title: string;
  readonly details: string;
  readonly goal: string;
}

export interface BuiltRequest {
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
}

/**
 * Optimistic client-side record for a request just submitted from the dashboard,
 * held in session state until `factory-intake` writes the matching `#issue` into `ledger.json`.
 *
 * @property issue - GitHub issue number created by `createIssue`.
 * @property url - HTML URL of the GitHub issue.
 * @property kind - Chosen `RequestKind` (`"feature"`, `"bug"`, `"harden"`, or `"tidy"`).
 * @property pipeline - Factory pipeline mapped from `kind`.
 * @property title - Trimmed one-line summary (`<= 80` chars).
 * @property details - Full multi-line explanation entered in the details field.
 * @property goal - Optional acceptance/outcome description entered in the goal field.
 * @property created_at - ISO-8601 timestamp when the user clicked Send.
 */
export interface PendingRequest {
  readonly issue: number;
  readonly url: string;
  readonly kind: RequestKind;
  readonly pipeline: Pipeline;
  readonly title: string;
  readonly details: string;
  readonly goal: string;
  readonly created_at: string;
}

/**
 * Builds the GitHub issue `{ title, body, labels }` for a dashboard request, or `null` when the title is blank.
 * Enforces `TITLE_LIMIT` on the one-line summary while keeping the full `details` and `goal` in the issue body.
 *
 * @param input - Form fields (`kind`, `title`, `details`, `goal`).
 * @returns Shaped `BuiltRequest` or `null` when `title` trims to empty.
 */
export function buildRequest(input: RequestInput): BuiltRequest | null {
  const title = input.title.trim().slice(0, TITLE_LIMIT).trim();
  if (title === "") return null;
  const details = input.details.trim();
  const goal = input.goal.trim();
  const parts = [`### ${WHAT[input.kind]}\n\n${details === "" ? title : details}`];
  if (goal !== "") parts.push(`### Goal\n\n${goal}`);
  const label = LABEL[input.kind];
  return {
    title: `${PREFIX[input.kind]} ${title}`,
    body: parts.join("\n\n"),
    labels: label === undefined ? [] : [label],
  };
}

/** A suggestion setup left for the first run, or null when the file is not usable. */
export interface FirstRequest {
  readonly title: string;
  readonly details: string;
  readonly goal: string;
}

/**
 * Validates and normalizes `.factory/first-request.json` left by setup.
 *
 * @param raw - Parsed JSON value from `.factory/first-request.json`.
 * @returns Normalized `FirstRequest` or `null` when absent/invalid.
 */
export function readFirstRequest(raw: unknown): FirstRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r["title"] !== "string" || r["title"].trim() === "") return null;
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  return { title: r["title"].trim().slice(0, TITLE_LIMIT).trim(), details: str(r["details"]), goal: str(r["goal"]) };
}

/**
 * Maps a `RequestKind` from the compose form onto its factory `Pipeline`.
 *
 * @param kind - The user's chosen request kind.
 * @returns `"hardening"` for `harden`, `"gardening"` for `tidy`, or `"product_work"` for `feature`/`bug`.
 */
export function pipelineForKind(kind: RequestKind): Pipeline {
  if (kind === "harden") return "hardening";
  if (kind === "tidy") return "gardening";
  return "product_work";
}

/**
 * Returns the short human-readable kind name (`Feature`, `Bug`, `Harden`, `Tidy`) for display in
 * the conversation's opening turn, falling back to a plain pipeline name.
 *
 * @param kind - Optional `RequestKind` string from the work item or pending request.
 * @param pipeline - Optional pipeline fallback when `kind` was not recorded.
 * @returns Human label with no Markdown punctuation.
 */
export function kindLabel(kind: string | null | undefined, pipeline?: string | null): string {
  const match = REQUEST_KINDS.find((k) => k.kind === kind);
  if (match !== undefined) return match.label;
  if (pipeline === "hardening") return "Harden";
  if (pipeline === "gardening") return "Tidy";
  return "Product request";
}

/**
 * Infers a `RequestKind` from a `[Feature]` / `[Bug]` / `[Harden]` / `[Tidy]` title prefix when present.
 *
 * @param rawTitle - Raw GitHub issue or work-item title.
 * @returns Matching `RequestKind`, or `undefined` when no bracketed kind prefix is present.
 */
export function inferKindFromTitle(rawTitle: string): RequestKind | undefined {
  const m = /^\s*\[(feature|bug|harden|tidy)\]\s*/i.exec(rawTitle);
  if (m === null) return undefined;
  return m[1]!.toLowerCase() as RequestKind;
}

/**
 * Strips any leading `[Feature]` / `[Bug]` / `[Harden]` / `[Tidy]` tag and parses dashboard-shaped
 * `### What ...` and `### Goal` sections out of a GitHub issue or work-item body.
 *
 * @param rawTitle - Issue or work-item title.
 * @param rawBody - Optional markdown body stored on the issue or work item.
 * @param explicitGoal - Optional `goal` field already parsed onto a `WorkItemDoc`.
 * @returns Clean `{ title, details, goal }` strings with Markdown boilerplate stripped.
 */
export function parseRequestSubmission(
  rawTitle: string,
  rawBody: string | null | undefined,
  explicitGoal?: string | null,
): { readonly title: string; readonly details: string; readonly goal: string } {
  const title = rawTitle.trim().replace(/^\[(feature|bug|harden|tidy|hardening|gardening|settings)\]\s*/i, "").trim();
  const stripBold = (s: string): string => s.replace(/\*\*([^*]+)\*\*/g, "$1").trim();
  const cleaned = (rawBody ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\n*_Opened from the factory dashboard\._\s*$/i, "")
    .trim();

  if (cleaned.length === 0) {
    return { title: stripBold(title), details: stripBold(title), goal: stripBold(explicitGoal ?? "") };
  }

  const whatMatch = /^###\s+What[^\n]*\n+([\s\S]*?)(?:\n+###\s+Goal\b[\s\S]*|$)/i.exec(cleaned);
  const goalMatch = /(?:^|\n)###\s+Goal[^\n]*\n+([\s\S]*)$/i.exec(cleaned);

  if (whatMatch !== null) {
    const details = stripBold(whatMatch[1] ?? "") || stripBold(title);
    const goal = stripBold(goalMatch?.[1] ?? explicitGoal ?? "");
    return { title: stripBold(title), details, goal };
  }

  return {
    title: stripBold(title),
    details: stripBold(cleaned),
    goal: stripBold(explicitGoal ?? ""),
  };
}

/**
 * Composes the requester's opening turn for the conversation thread using plain, readable labels
 * (never raw `**` Markdown) so the full text of what they asked for is always preserved at Turn 1.
 *
 * @param input - Clean title, human kind label, full request details, and optional goal.
 * @returns Plain multi-line string rendered in the first `person` bubble of `Conversation`.
 */
export function composeOpeningText(input: {
  readonly title: string;
  readonly kind: string;
  readonly details?: string | null;
  readonly goal?: string | null;
}): string {
  const cleanTitle = input.title.trim().replace(/\*\*([^*]+)\*\*/g, "$1");
  const cleanDetails = (input.details ?? "").trim().replace(/\*\*([^*]+)\*\*/g, "$1");
  const cleanGoal = (input.goal ?? "").trim().replace(/\*\*([^*]+)\*\*/g, "$1");

  const lines: string[] = [
    `Title: ${cleanTitle}`,
    `Kind: ${input.kind}`,
    `Full request: ${cleanDetails.length > 0 ? cleanDetails : cleanTitle}`,
  ];
  if (cleanGoal.length > 0) {
    lines.push(`How you'll know: ${cleanGoal}`);
  }
  return lines.join("\n");
}
